import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const agentDir = mkdtempSync(join(tmpdir(), "pi-openrouter-catalog-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

after(() => {
	rmSync(agentDir, { recursive: true, force: true });
});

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
import {
	chatEntryFromUserModel,
	classifierEntryFromDecision,
	mergeClassifierModels,
	mergeStoredChatModels,
	normalizeConfig,
	parsePresetDetail,
	parsePresetList,
	parsePresetModelId,
	reapplyStoredModels,
	synthesizeModels,
} from "../extensions/openrouter-tools/config.ts";

const base = {
	id: "deepseek/deepseek-v4.1-flash-1214",
	name: "DeepSeek V4.1 Flash 1214",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 0.034, output: 0.46, cacheRead: 0.009, cacheWrite: 0 },
	contextWindow: 1048576,
	maxTokens: 393216,
	compat: { thinkingFormat: "openrouter" },
} as any;

test("parsePresetModelId accepts strings, arrays, and model objects", () => {
	assert.equal(parsePresetModelId("a/b:nitro"), "a/b:nitro");
	assert.equal(parsePresetModelId(["a/b", "c/d"]), "a/b");
	assert.equal(parsePresetModelId([{ model: "a/b" }, { model: "c/d" }]), "a/b");
	assert.equal(parsePresetModelId({ model: "a/b" }), "a/b");
	assert.equal(parsePresetModelId(undefined), undefined);
});

test("parsePresetList skips entries without a slug", () => {
	const list = parsePresetList({
		data: [
			{ slug: "one", name: "One", description: "First" },
			{ name: "No slug" },
			null,
		],
	});
	assert.deepEqual(list, [{ slug: "one", name: "One", description: "First" }]);
});

test("parsePresetDetail reads the designated version model", () => {
	const preset = parsePresetDetail({
		data: {
			slug: "one",
			name: "One",
			description: "First",
			designated_version: { config: { model: ["a/b:nitro"] } },
		},
	});
	assert.deepEqual(preset, {
		slug: "one",
		name: "One",
		description: "First",
		modelId: "a/b:nitro",
	});
});

test("synthesizeModels applies suffix, pin, tier, and adds presets", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		serviceTier: "priority",
		modelProviderPins: { "deepseek/deepseek-v4.1-flash-1214": "fireworks/us" },
	});
	const preview = {
		...base,
		id: "deepseek/deepseek-v4.1-flash-1214:free",
		name: "DeepSeek V4.1 Flash 1214 Free",
	};
	const models = synthesizeModels(
		[base, preview],
		[{ slug: "my-preset", name: "My Preset", modelId: "deepseek/deepseek-v4.1-flash-1214:nitro" }],
		config,
	);
	const main = models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214") as any;
	assert.ok(main);
	assert.deepEqual(main.compat.openRouterRouting, {
		order: ["fireworks/us"],
	});
	assert.equal(main.samplingParams.service_tier, "priority");
	const free = models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214:free") as any;
	assert.ok(free);
	assert.equal(models.some((m) => m.id.endsWith(":nitro")), false);
	const preset = models.find((m) => m.id === "@preset/my-preset") as any;
	assert.ok(preset);
	assert.equal(preset.name, "My Preset");
	assert.equal(preset.contextWindow, 1048576);
	assert.equal(preset.compat.openRouterRouting, undefined);
	assert.equal(preset.samplingParams.service_tier, "priority");
});

test("a preset without a catalog match still appears", () => {
	const models = synthesizeModels(
		[base],
		[{ slug: "orphan", name: "Orphan", modelId: "missing/model" }],
		normalizeConfig({}),
	);
	const preset = models.find((m) => m.id === "@preset/orphan") as any;
	assert.ok(preset);
	assert.equal(preset.reasoning, false);
	assert.deepEqual(preset.input, ["text"]);
	assert.equal(preset.contextWindow, 128000);
});

test("reapplyStoredModels strips an old suffix and keeps presets unchanged", () => {
	const old = {
		...base,
		id: "deepseek/deepseek-v4.1-flash-1214:nitro",
		compat: { openRouterRouting: { order: ["old"] } },
		samplingParams: { service_tier: "priority" },
	};
	const preset = { ...base, id: "@preset/one", name: "One" };
	const models = reapplyStoredModels([old as any, preset as any], normalizeConfig({ defaultSuffix: ":floor" }));
	assert.equal(models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214") !== undefined, true);
	assert.equal(models.some((m) => m.id.endsWith(":floor")), false);
	assert.equal(models.find((m) => m.id === "@preset/one") !== undefined, true);
	assert.equal((models[0] as any).compat.openRouterRouting, undefined);
});

test("mergeStoredChatModels appends stored chat models the catalog lacks", () => {
	const storedOnly = { ...base, id: "new/model-1214", name: "New 1214" };
	const duplicate = { ...base, name: "Stale Duplicate" };
	const storedPreset = { ...base, id: "@preset/old", name: "Old Preset" };
	const storedImage = { ...base, id: "img/model", type: "image" };
	const merged = mergeStoredChatModels(
		[base] as any,
		[duplicate, storedOnly, storedPreset, storedImage] as any,
	);
	assert.equal(merged.length, 2);
	assert.equal(merged[0].name, base.name);
	assert.equal(merged[1].id, "new/model-1214");
});

test("mergeStoredChatModels dedupes a suffixed live id against its stored base id", () => {
	const liveSuffixed = { ...base, id: "vendor/model:nitro", name: "Live Suffixed" };
	const storedBase = { ...base, id: "vendor/model", name: "Stored Base" };
	const liveBase = { ...base, id: "vendor/other", name: "Live Base" };
	const storedSuffix = { ...base, id: "vendor/other:floor", name: "Stored Suffix" };
	const merged = mergeStoredChatModels([liveSuffixed, liveBase] as any, [storedBase, storedSuffix] as any);
	assert.deepEqual(
		merged.map((model) => model.id),
		["vendor/model:nitro", "vendor/other"],
	);
});

const chatRow = {
	id: "deepseek/deepseek-v4.1-flash-1214",
	name: "DeepSeek: DeepSeek V4.1 Flash 1214",
	context_length: 1048576,
	architecture: { input_modalities: ["text", "image", "audio"], output_modalities: ["text"] },
	pricing: { prompt: "0.000000028", completion: "0.000000304", input_cache_read: "0.000000002" },
	top_provider: { context_length: 524288, max_completion_tokens: 943718 },
	supported_parameters: ["tools"],
	reasoning: false,
};

test("chatEntryFromUserModel maps a live chat row", () => {
	const entry = chatEntryFromUserModel(chatRow) as any;
	assert.equal(entry.id, "deepseek/deepseek-v4.1-flash-1214");
	assert.equal(entry.name, "DeepSeek: DeepSeek V4.1 Flash 1214");
	assert.equal(entry.type, "chat");
	assert.equal(entry.provider, "openrouter");
	assert.equal(entry.api, "openai-completions");
	assert.equal(entry.baseUrl, "https://openrouter.ai/api/v1");
	assert.deepEqual(entry.input, ["text", "image"]);
	assert.equal(entry.reasoning, false);
	assert.equal(entry.contextWindow, 524288);
	assert.equal(entry.maxTokens, 943718);
	assert.deepEqual(entry.cost, { input: 0.028, output: 0.304, cacheRead: 0.002, cacheWrite: 0 });
});

test("chatEntryFromUserModel detects reasoning from the row or the parameters", () => {
	assert.equal((chatEntryFromUserModel({ ...chatRow, reasoning: true }) as any).reasoning, true);
	assert.equal(
		(chatEntryFromUserModel({ ...chatRow, supported_parameters: ["reasoning"] }) as any).reasoning,
		true,
	);
	assert.equal(
		(chatEntryFromUserModel({ ...chatRow, supported_parameters: ["include_reasoning"] }) as any).reasoning,
		true,
	);
	assert.equal(
		(chatEntryFromUserModel({ ...chatRow, supported_parameters: [] }) as any).reasoning,
		false,
	);
});

test("chatEntryFromUserModel falls back to the row context and a default max tokens", () => {
	const entry = chatEntryFromUserModel({
		...chatRow,
		top_provider: {},
		architecture: { input_modalities: [], output_modalities: ["text"] },
	}) as any;
	assert.deepEqual(entry.input, ["text"]);
	assert.equal(entry.contextWindow, 1048576);
	assert.equal(entry.maxTokens, 8192);
});

test("chatEntryFromUserModel skips rows without text output or without an id", () => {
	assert.equal(
		chatEntryFromUserModel({ ...chatRow, architecture: { output_modalities: ["image"] } }),
		undefined,
	);
	assert.equal(
		chatEntryFromUserModel({ ...chatRow, architecture: { output_modalities: ["audio", "video"] } }),
		undefined,
	);
	assert.equal(chatEntryFromUserModel({ ...chatRow, architecture: {} }), undefined);
	assert.equal(chatEntryFromUserModel({ ...chatRow, id: undefined }), undefined);
});

const decisionRow = {
	id: "google/gemini-decision-2",
	name: "Google: Gemini Decision 2",
	architecture: { input_modalities: ["text", "image", "audio", "file"] },
	context_length: 262144,
	pricing: { prompt: "0.0000001", completion: "0" },
};

test("classifierEntryFromDecision maps an API decisions row to a pi classifier", () => {
	const entry = classifierEntryFromDecision(decisionRow) as any;
	assert.equal(entry.id, "google/gemini-decision-2");
	assert.equal(entry.type, "classifier");
	assert.equal(entry.provider, "openrouter");
	assert.equal(entry.api, "typesafe-system-one");
	assert.equal(entry.baseUrl, "https://openrouter.ai/api/v1");
	assert.equal(entry.contextWindow, 262144);
	assert.deepEqual(entry.input, ["text", "image"]);
	assert.deepEqual(entry.cost, { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 });
	assert.deepEqual(entry.compat, { imageInput: "state-image-urls", sendImageOptInHeader: false });
});

test("classifierEntryFromDecision rejects a row without an id", () => {
	assert.equal(classifierEntryFromDecision({ ...decisionRow, id: undefined }), undefined);
	assert.equal(classifierEntryFromDecision(null), undefined);
});

test("mergeClassifierModels returns the live list plus missing static entries", () => {
	const staticEntry = { type: "classifier", id: "~typesafe/jev-latest", name: "Static Jev" } as any;
	const updated = { type: "classifier", id: "google/gemini-decision-2", name: "API Gemini Decision 2" } as any;
	const sameId = { type: "classifier", id: "~typesafe/jev-latest", name: "API Jev" } as any;
	const merged = mergeClassifierModels([staticEntry], [updated, sameId]);
	assert.equal(merged.length, 2);
	const jev = merged.find((m) => m.id === "~typesafe/jev-latest") as any;
	const gemini = merged.find((m) => m.id === "google/gemini-decision-2") as any;
	assert.equal(jev.name, "API Jev");
	assert.equal(gemini.name, "API Gemini Decision 2");
	assert.equal(merged[merged.length - 1].id, "~typesafe/jev-latest");
});

test("a stored classifier survives the offline refresh", async () => {
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const provider = createOpenRouterProvider();
	const stored = [
		{
			id: "google/gemini-decision-2",
			name: "Gemini Decision 2",
			type: "classifier",
			provider: "openrouter",
			api: "typesafe-system-one",
			baseUrl: "https://openrouter.ai/api/v1",
			input: ["text"],
			contextWindow: 262144,
			cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
		},
	] as any;
	await provider.refreshModels!({
		allowNetwork: false,
		stored: { models: stored },
		publish: async (publication: { update?: () => void }) => {
			publication.update?.();
			return true;
		},
		credential: undefined,
		force: undefined,
		signal: undefined,
		baseUrl: undefined,
	} as never);
	const ids = ((provider.getAllModels?.() ?? provider.getModels()) as any[]).map((model) => model.id);
	assert.ok(ids.includes("google/gemini-decision-2"), "stored classifier is in getAllModels after an offline refresh");
});

test("an offline refresh with no stored models keeps the seeded chat catalog", async () => {
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const builtin = builtinProviders().find((entry) => entry.id === "openrouter");
	const expectedId = ((builtin?.getModels() ?? []) as Array<{ id: string }>)[0]?.id;
	assert.ok(expectedId, "the built-in OpenRouter catalog has a chat model");
	const provider = createOpenRouterProvider();
	let persistedModels: Array<{ id: string }> = [];
	await provider.refreshModels!({
		allowNetwork: false,
		publish: async (publication: { persist?: { models?: unknown[] }; update?: () => void }) => {
			persistedModels = (publication.persist?.models ?? []) as Array<{ id: string }>;
			publication.update?.();
			return true;
		},
		credential: undefined,
		force: undefined,
		signal: undefined,
		baseUrl: undefined,
	} as never);
	const ids = (provider.getModels() as unknown as Array<{ id: string }>).map((model) => model.id);
	assert.ok(ids.includes(expectedId), "the seeded chat model remains in the catalog");
	assert.ok(
		persistedModels.some((model) => model.id === expectedId),
		"the published store keeps the seeded chat models",
	);
});
