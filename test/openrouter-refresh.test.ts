import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith(".") && specifier.endsWith(".js")) {
			try {
				return nextResolve(specifier, context);
			} catch {
				return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
			}
		}
		return nextResolve(specifier, context);
	},
});

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-refresh-"));
process.env.PI_CODING_AGENT_DIR = dir;

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

const { fetchPresets, createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
const { builtinProviders } = await import("@earendil-works/pi-ai/providers/all");

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

async function withFetch(
	handler: (url: string) => Response | Promise<Response>,
	run: () => Promise<void>,
): Promise<void> {
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: unknown) => handler(String(input))) as typeof fetch;
	try {
		await run();
	} finally {
		globalThis.fetch = original;
	}
}

function networkContext(
	publish?: (publication: { update?: () => void }) => Promise<boolean>,
	stored: unknown[] = [],
) {
	return {
		allowNetwork: true,
		stored: { models: stored },
		publish:
			publish ??
			(async (publication: { update?: () => void }) => {
				publication.update?.();
				return true;
			}),
		credential: { type: "api_key", key: "test-key" },
		force: true,
		signal: new AbortController().signal,
		baseUrl: undefined,
	} as never;
}

function decisionRow(id: string) {
	return {
		id,
		name: id,
		architecture: { input_modalities: ["text"] },
		context_length: 128000,
		pricing: { prompt: "0.0000001", completion: "0" },
	};
}

function chatRow(id: string) {
	return {
		id,
		name: `Live ${id}`,
		context_length: 1048576,
		architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
		pricing: { prompt: "0.000000028", completion: "0.000000304", input_cache_read: "0.000000002" },
		top_provider: { context_length: 1048576, max_completion_tokens: 943718 },
		supported_parameters: ["reasoning", "tools"],
		reasoning: { mandatory: false, default_enabled: true },
	};
}

test("a live-only chat model appears in the catalog after a network refresh", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return jsonResponse({ data: [chatRow("deepseek/deepseek-v4.1-flash-1214")] });
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/images/models")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	const live = (provider.getModels() as unknown as Array<Record<string, any>>).find(
		(model) => model.id === "deepseek/deepseek-v4.1-flash-1214",
	);
	assert.ok(live, "the live-only chat model is in the catalog");
	assert.equal(live.provider, "openrouter");
	assert.equal(live.api, "openai-completions");
	assert.equal(live.reasoning, true);
	assert.deepEqual(live.input, ["text", "image"]);
	assert.equal(live.contextWindow, 1048576);
	assert.equal(live.maxTokens, 943718);
	assert.deepEqual(live.cost, { input: 0.028, output: 0.304, cacheRead: 0.002, cacheWrite: 0 });
});

test("a static chat model keeps its static metadata and takes live context and cost", async () => {
	const builtin = builtinProviders().find((entry) => entry.id === "openrouter");
	const staticModels = (builtin?.getModels() ?? []) as unknown as Array<Record<string, any>>;
	const staticModel = staticModels.find((model) => typeof model.reasoning === "boolean") ?? staticModels[0];
	assert.ok(staticModel, "the built-in OpenRouter catalog has a static chat model");
	const row = {
		...chatRow(staticModel.id),
		pricing: { prompt: "0.000001", completion: "0.000002" },
		top_provider: { context_length: 123456, max_completion_tokens: 4321 },
	};
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return jsonResponse({ data: [row] });
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/images/models")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	const updated = (provider.getModels() as unknown as Array<Record<string, any>>).find(
		(model) => model.id === staticModel.id,
	);
	assert.ok(updated, "the static chat model remains in the catalog");
	assert.equal(updated.name, staticModel.name);
	assert.equal(updated.reasoning, staticModel.reasoning);
	assert.deepEqual(updated.compat, staticModel.compat);
	assert.equal(updated.contextWindow, 123456);
	assert.equal(updated.maxTokens, 4321);
	assert.equal(updated.cost.input, 1);
	assert.equal(updated.cost.output, 2);
});

test("a live row without text output is not a chat model", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) {
				return jsonResponse({
					data: [
						{
							id: "vendor/image-only",
							name: "Image Only",
							architecture: { input_modalities: ["text"], output_modalities: ["image"] },
						},
					],
				});
			}
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/images/models")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	const ids = (provider.getModels() as unknown as Array<{ id: string }>).map((model) => model.id);
	assert.equal(ids.includes("vendor/image-only"), false);
});

test("a stored chat-only model remains when the account list is unavailable", async () => {
	const storedChat = {
		id: "vendor/stored-chat",
		name: "Stored Chat",
		type: "chat",
		provider: "openrouter",
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		reasoning: true,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
		contextWindow: 640000,
		maxTokens: 32000,
	};
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/images/models")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext(undefined, [storedChat]));
		},
	);
	const kept = (provider.getModels() as unknown as Array<Record<string, any>>).find(
		(model) => model.id === "vendor/stored-chat",
	);
	assert.ok(kept, "the stored chat model remains in the catalog");
	assert.equal(kept.contextWindow, storedChat.contextWindow);
	assert.equal(kept.maxTokens, storedChat.maxTokens);
	assert.deepEqual(kept.cost, storedChat.cost);
});

test("a successful account list does not resurrect stored or static chat models", async () => {
	const storedHidden = {
		id: "vendor/stored-hidden",
		name: "Stored Hidden",
		type: "chat",
		provider: "openrouter",
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		reasoning: false,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128000,
		maxTokens: 8192,
	};
	const builtin = builtinProviders().find((entry) => entry.id === "openrouter");
	const staticId = ((builtin?.getModels() ?? []) as Array<{ id: string }>)[0]?.id;
	assert.ok(staticId);
	let persisted: Array<{ id: string }> = [];
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return jsonResponse({ data: [chatRow("vendor/allowed-only")] });
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/images/models")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(
				networkContext(async (publication: { persist?: { models?: unknown[] }; update?: () => void }) => {
					persisted = (publication.persist?.models ?? []) as Array<{ id: string }>;
					publication.update?.();
					return true;
				}, [storedHidden]),
			);
		},
	);
	const ids = (provider.getModels() as unknown as Array<{ id: string }>).map((model) => model.id);
	const persistedIds = persisted.map((model) => model.id);
	assert.ok(ids.includes("vendor/allowed-only"));
	assert.equal(ids.includes("vendor/stored-hidden"), false);
	assert.equal(ids.includes(staticId), false);
	assert.equal(persistedIds.includes("vendor/stored-hidden"), false);
	assert.equal(persistedIds.includes(staticId), false);
});

test("fetchPresets keeps a summary when its detail request fails", async () => {
	let result;
	await withFetch(
		(url) => {
			if (url.endsWith("/presets")) {
				return jsonResponse({
					data: [
						{ slug: "one", name: "One" },
						{ slug: "two", name: "Two", description: "Second" },
					],
				});
			}
			if (url.endsWith("/presets/one")) return new Response("boom", { status: 500 });
			if (url.endsWith("/presets/two")) {
				return jsonResponse({
					data: {
						slug: "two",
						name: "Two",
						description: "Second",
						designated_version: { config: { model: "vendor/model" } },
					},
				});
			}
			return new Response("not found", { status: 404 });
		},
		async () => {
			result = await fetchPresets({
				credential: { type: "api_key", key: "k" },
				signal: new AbortController().signal,
			} as never);
		},
	);
	assert.deepEqual(result, [
		{ slug: "one", name: "One" },
		{ slug: "two", name: "Two", description: "Second", modelId: "vendor/model" },
	]);
});

test("fetchPresets rejects an unparseable list response", async () => {
	await withFetch(
		() => jsonResponse({ unexpected: true }),
		async () => {
			await assert.rejects(
				fetchPresets({
					credential: { type: "api_key", key: "k" },
					signal: new AbortController().signal,
				} as never),
				/Invalid OpenRouter presets list response/,
			);
		},
	);
});

test("getAllModels keeps image models and omitted static classifiers with a live list", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) {
				return jsonResponse({ data: [decisionRow("cloudflare/clef")] });
			}
			if (url.endsWith("/presets")) return jsonResponse({ data: [] });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	const ids = ((provider.getAllModels?.() ?? provider.getModels()) as unknown as Record<string, any>[]).map(
		(model) => model.id,
	);
	assert.ok(ids.includes("cloudflare/clef"));
	assert.ok(ids.includes("~typesafe/jev-latest"));
	assert.ok(ids.includes("google/gemini-2.5-flash-image"));
});

test("a superseded refresh does not overwrite live classifiers or presets", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) {
				return jsonResponse({ data: [decisionRow("classifier/first")] });
			}
			if (url.endsWith("/presets")) return jsonResponse({ data: [{ slug: "first", name: "First" }] });
			if (url.endsWith("/presets/first")) {
				return jsonResponse({
					data: {
						slug: "first",
						name: "First",
						designated_version: { config: { model: "vendor/model" } },
					},
				});
			}
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	const firstChat = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.ok(firstChat.includes("@preset/first"));

	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) {
				return jsonResponse({ data: [decisionRow("classifier/second")] });
			}
			if (url.endsWith("/presets")) return jsonResponse({ data: [{ slug: "second", name: "Second" }] });
			if (url.endsWith("/presets/second")) {
				return jsonResponse({
					data: {
						slug: "second",
						name: "Second",
						designated_version: { config: { model: "vendor/model" } },
					},
				});
			}
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(
				networkContext(async () => false),
			);
		},
	);
	const afterSupersededAll = ((provider.getAllModels?.() ?? provider.getModels()) as unknown as Record<string, any>[]).map(
		(model) => model.id,
	);
	const afterSupersededChat = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.ok(afterSupersededAll.includes("classifier/first"));
	assert.equal(afterSupersededAll.includes("classifier/second"), false);
	assert.ok(afterSupersededChat.includes("@preset/first"));
	assert.equal(afterSupersededChat.includes("@preset/second"), false);

	await provider.refreshModels!({
		allowNetwork: false,
		stored: { models: [] },
		publish: async (publication: { update?: () => void }) => {
			publication.update?.();
			return true;
		},
		credential: undefined,
		force: undefined,
		signal: undefined,
		baseUrl: undefined,
	} as never);
	const offlineChat = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	const offlineAll = ((provider.getAllModels?.() ?? provider.getModels()) as unknown as Record<string, any>[]).map(
		(model) => model.id,
	);
	assert.ok(offlineChat.includes("@preset/first"), "the last accepted preset list remains");
	assert.equal(offlineChat.includes("@preset/second"), false);
	assert.ok(offlineAll.includes("classifier/first"), "the last accepted classifier list remains");
	assert.equal(offlineAll.includes("classifier/second"), false);
});

test("a failed presets list keeps the previous preset models", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) {
				return jsonResponse({ data: [decisionRow("classifier/old")] });
			}
			if (url.endsWith("/presets")) return jsonResponse({ data: [{ slug: "old", name: "Old" }] });
			if (url.endsWith("/presets/old")) {
				return jsonResponse({
					data: {
						slug: "old",
						name: "Old",
						designated_version: { config: { model: "vendor/model" } },
					},
				});
			}
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	let chatIds = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.ok(chatIds.includes("@preset/old"));

	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) {
				return jsonResponse({ data: [decisionRow("classifier/old")] });
			}
			if (url.endsWith("/presets")) return jsonResponse({ unexpected: true });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext());
		},
	);
	chatIds = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.ok(chatIds.includes("@preset/old"));
});

test("a failed preset detail request keeps stored preset metadata", async () => {
	const storedPreset = {
		id: "@preset/kept",
		name: "Kept",
		type: "chat",
		provider: "openrouter",
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		reasoning: true,
		input: ["text", "image"],
		cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
		contextWindow: 640000,
		maxTokens: 32000,
	};
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return new Response("", { status: 404 });
			if (url.includes("/models?output_modalities=decisions")) return jsonResponse({ data: [] });
			if (url.endsWith("/presets")) return jsonResponse({ data: [{ slug: "kept", name: "Kept" }] });
			if (url.endsWith("/presets/kept")) return new Response("boom", { status: 500 });
			return new Response("not found", { status: 404 });
		},
		async () => {
			await provider.refreshModels!(networkContext(undefined, [storedPreset]));
		},
	);
	const kept = (provider.getModels() as unknown as Array<Record<string, any>>).find(
		(model) => model.id === "@preset/kept",
	);
	assert.ok(kept, "the stored preset remains in the catalog");
	assert.equal(kept.contextWindow, storedPreset.contextWindow);
	assert.equal(kept.maxTokens, storedPreset.maxTokens);
	assert.deepEqual(kept.input, storedPreset.input);
	assert.equal(kept.reasoning, true);
	assert.deepEqual(kept.cost, storedPreset.cost);
});
