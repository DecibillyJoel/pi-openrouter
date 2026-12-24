import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-endpoint-limits-"));
process.env.PI_CODING_AGENT_DIR = dir;
writeFileSync(
	join(dir, "settings.json"),
	JSON.stringify({
		openrouter: {
			localPresets: {
				fast: { model: "deepseek/deepseek-v4.1-flash-1214" },
			},
		},
	}),
);

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function networkContext() {
	return {
		allowNetwork: true,
		stored: { models: [] },
		publish: async (publication: { update?: () => void }) => {
			publication.update?.();
			return true;
		},
		credential: { type: "api_key", key: "test-key" },
		force: true,
		signal: new AbortController().signal,
		baseUrl: undefined,
	} as never;
}

function userModelRow() {
	return {
		id: "deepseek/deepseek-v4.1-flash-1214",
		name: "DeepSeek V4.1 Flash 1214",
		context_length: 1048576,
		architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
		pricing: { prompt: "0.000000012", completion: "0.00000012", input_cache_read: "0.00000001" },
		top_provider: { context_length: 1048576, max_completion_tokens: 4096 },
		supported_parameters: ["reasoning", "tools"],
		reasoning: { mandatory: false, default_enabled: true },
	};
}

function endpointRow(tag: string, maxCompletionTokens: number) {
	return {
		provider_name: tag,
		tag,
		status: 0,
		context_length: 1048576,
		max_completion_tokens: maxCompletionTokens,
		pricing: { prompt: "0.000000012", completion: "0.00000012" },
		supported_parameters: ["tools", "reasoning"],
	};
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

test("a configured model takes its output limit from the endpoints list", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return jsonResponse({ data: [userModelRow()] });
			if (url.endsWith("/models/deepseek/deepseek-v4.1-flash-1214/endpoints")) {
				return jsonResponse({
					data: {
						endpoints: [
							endpointRow("ornn/fp8", 4096),
							endpointRow("fireworks/ultrafast", 943718),
						],
					},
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
	const models = provider.getModels() as unknown as Array<Record<string, any>>;
	const source = models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-1214");
	assert.ok(source, "the configured source model is in the catalog");
	assert.equal(source.maxTokens, 943718);
	const preset = models.find((model) => model.id === "@pi-preset/fast");
	assert.ok(preset, "the hidden preset target is in the catalog");
	assert.equal(preset.maxTokens, 943718);
});

test("a failed endpoints request keeps the catalog output limit", async () => {
	const provider = createOpenRouterProvider();
	await withFetch(
		(url) => {
			if (url.endsWith("/models/user")) return jsonResponse({ data: [userModelRow()] });
			if (url.endsWith("/models/deepseek/deepseek-v4.1-flash-1214/endpoints")) {
				return new Response("boom", { status: 500 });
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
	const models = provider.getModels() as unknown as Array<Record<string, any>>;
	const source = models.find((model) => model.id === "deepseek/deepseek-v4.1-flash-1214");
	assert.ok(source, "the configured source model is in the catalog");
	assert.equal(source.maxTokens, 4096);
});
