import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import {
	anchorEnabledModels,
	applyModelSettings,
	BASE_URL,
	DEFAULT_CONFIG,
	formatRoutingFieldValue,
	isValidPresetName,
	loadConfigSync,
	LOCAL_PRESET_PROVIDER,
	localPresetTargets,
	localPresetVirtualModels,
	localPresetRouting,
	localPresetTier,
	mergeStoredChatModels,
	normalizeConfig,
	normalizeLocalPresets,
	normalizeModelRouting,
	normalizeRouting,
	normalizeSuffix,
	offlineModels,
	parseRoutingFieldValue,
	reapplyStoredModels,
	saveConfig,
	settingsPath,
	resolveSuffix,
	serviceTierFor,
	requestModelId,
	routingFor,
	stripRoutingSuffixes,
	strictToolsFor,
	suffixFor,
	syncLocalPresetPatterns,
	synthesizeModels,
} from "../extensions/openrouter-tools/config.ts";

test("normalizeConfig keeps valid values and drops invalid values", () => {
	const config = normalizeConfig({
		defaultSuffix: ":NITRO",
		modelSuffixes: { "vendor/model": ":floor", "vendor/bad": ":nope" },
		serviceTier: "priority",
		modelServiceTiers: { "vendor/model": "flex", "vendor/bad": "turbo" },
		routing: { sort: "throughput" },
		modelRouting: { "vendor/model": { zdr: true } },
	});
	assert.equal(config.defaultSuffix, ":nitro");
	assert.deepEqual(config.modelSuffixes, { "vendor/model": ":floor" });
	assert.equal(config.serviceTier, "priority");
	assert.deepEqual(config.modelServiceTiers, { "vendor/model": "flex" });
	assert.deepEqual(config.routing, { sort: "throughput" });
	assert.deepEqual(config.modelRouting, { "vendor/model": { zdr: true } });
	assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
});

test("balanced sort is stored in config and omitted from request routing", () => {
	assert.deepEqual(normalizeRouting({ sort: "balanced" }), { sort: "balanced" });
	const config = normalizeConfig({ routing: { sort: "balanced" } });
	assert.equal(config.routing.sort, "balanced");
	assert.equal(routingFor(config, "vendor/model").sort, "balanced");
	const source = {
		id: "vendor/model",
		name: "Model",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
	};
	const applied = applyModelSettings(source as never, config, new Set(["vendor/model"])) as Record<string, any>;
	assert.equal(applied.compat?.openRouterRouting, undefined);
	const presetConfig = normalizeConfig({
		localPresets: { fast: { model: "vendor/model", routing: { sort: "balanced" } } },
	});
	const preset = localPresetVirtualModels([source as never], presetConfig).find((entry) => entry.id === "@pi-preset/fast")!;
	assert.equal((preset.target as Record<string, any>).compat?.openRouterRouting, undefined);
});

test("token-based sorts store tokens in the sort value and stay off request routing", () => {
	assert.deepEqual(normalizeRouting({ sort: "speed:700" }), { sort: "speed:700" });
	assert.deepEqual(normalizeRouting({ sort: "efficiency:1200" }), { sort: "efficiency:1200" });
	assert.deepEqual(normalizeRouting({ sort: "speedy-efficiency:900" }), { sort: "speedy-efficiency:900:0.5" });
	assert.deepEqual(normalizeRouting({ sort: "speedy-efficiency:900:0.75" }), { sort: "speedy-efficiency:900:0.75" });
	assert.deepEqual(normalizeRouting({ sort: "speed" }), { sort: "speed:700" });
	assert.deepEqual(normalizeRouting({ sort: "speedy-efficiency" }), { sort: "speedy-efficiency:700:0.5" });
	assert.deepEqual(normalizeRouting({ sort: "speed:0" }), {});
	assert.deepEqual(normalizeRouting({ sort: "speed:abc" }), {});
	assert.deepEqual(normalizeRouting({ sort: "speedy-efficiency:700:1.5" }), {});
	assert.deepEqual(normalizeRouting({ sort: "speed:700:0.5" }), {});
	assert.equal(parseRoutingFieldValue("sort", "efficiency:500"), "efficiency:500");
	assert.equal(parseRoutingFieldValue("sort", "speedy-efficiency:900"), "speedy-efficiency:900:0.5");
	assert.equal(parseRoutingFieldValue("sort", "speedy-efficiency:900:0"), "speedy-efficiency:900:0");
	assert.equal(parseRoutingFieldValue("sort", "speedy-efficiency:900:1"), "speedy-efficiency:900:1");
	assert.equal(formatRoutingFieldValue("sort", "speed:700"), "speed:700");
	const config = normalizeConfig({ routing: { sort: "speed:700" } });
	const source = {
		id: "vendor/model",
		name: "Model",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
	};
	const applied = applyModelSettings(source as never, config, new Set(["vendor/model"])) as Record<string, any>;
	assert.equal(applied.compat?.openRouterRouting, undefined);
});

test("metric_percentile supports global, per-model, and per-preset values and stays off request routing", () => {
	assert.deepEqual(normalizeRouting({ metric_percentile: "p90" }), { metric_percentile: "p90" });
	assert.deepEqual(normalizeRouting({ metric_percentile: "p95" }), {});
	assert.equal(parseRoutingFieldValue("metric_percentile", "P75"), "p75");
	assert.equal(formatRoutingFieldValue("metric_percentile", "p75"), "p75");
	const config = normalizeConfig({
		routing: { zdr: true, metric_percentile: "p90" },
		modelRouting: {
			"vendor/model": { metric_percentile: "p50" },
			"vendor/removed": { metric_percentile: null },
		},
		localPresets: {
			fast: { model: "vendor/model", routing: { metric_percentile: "p99" } },
			removed: { model: "vendor/removed", routing: { metric_percentile: null } },
		},
	});
	assert.equal(routingFor(config, "vendor/third").metric_percentile, "p90");
	assert.equal(routingFor(config, "vendor/model").metric_percentile, "p50");
	assert.equal(routingFor(config, "vendor/removed").metric_percentile, undefined);
	assert.equal(localPresetRouting(config, config.localPresets.fast).metric_percentile, "p99");
	assert.equal(localPresetRouting(config, config.localPresets.removed).metric_percentile, undefined);
	const source = {
		id: "vendor/model",
		name: "Model",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
	};
	const applied = applyModelSettings(source as never, config, new Set(["vendor/model"])) as Record<string, any>;
	assert.deepEqual(applied.compat?.openRouterRouting, { zdr: true });
});

test("normalizeSuffix adds one colon and rejects unknown values", () => {
	assert.equal(normalizeSuffix("nitro"), ":nitro");
	assert.equal(normalizeSuffix(" :floor "), ":floor");
	assert.equal(normalizeSuffix(""), "");
	assert.equal(normalizeSuffix(":unknown"), "");
});

test("per-model routing values win and accept a provider prefix", () => {
	const config = normalizeConfig({
		modelRouting: { "openrouter/vendor/model": { sort: "latency" } },
	});
	assert.equal(routingFor(config, "vendor/model").sort, "latency");
	assert.equal(routingFor(config, "openrouter/vendor/model").sort, "latency");
	assert.equal(routingFor(config, "vendor/other").sort, undefined);
});

test("normalizeConfig migrates allowFallbacks and modelProviderPins", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		allowFallbacks: false,
		modelProviderPins: { "vendor/model": " fireworks/us " },
		modelRouting: { "openrouter/vendor/model": { max_price: { prompt: 0.3 } } },
	});
	assert.deepEqual(config.routing, { sort: "throughput", allow_fallbacks: false });
	assert.deepEqual(config.modelRouting, {
		"openrouter/vendor/model": { max_price: { prompt: 0.3 }, order: ["fireworks/us"] },
	});
	assert.deepEqual(Object.keys(config).sort(), [
		"autoReroute",
		"defaultSuffix",
		"localPresets",
		"modelRouting",
		"modelServiceTiers",
		"modelStrictTools",
		"modelSuffixes",
		"routing",
		"serviceTier",
	]);
});

test("normalizeConfig defaults autoReroute to true and keeps a boolean value", () => {
	assert.equal(normalizeConfig(undefined).autoReroute, true);
	assert.equal(normalizeConfig({}).autoReroute, true);
	assert.equal(normalizeConfig({ autoReroute: false }).autoReroute, false);
	assert.equal(normalizeConfig({ autoReroute: true }).autoReroute, true);
	assert.equal(normalizeConfig({ autoReroute: "no" }).autoReroute, true);
});

test("normalizeConfig migration keeps explicit routing fields", () => {
	const config = normalizeConfig({
		routing: { allow_fallbacks: true },
		allowFallbacks: false,
		modelProviderPins: { "vendor/model": "pin" },
		modelRouting: { "vendor/model": { order: ["other"] } },
	});
	assert.equal(config.routing.allow_fallbacks, true);
	assert.deepEqual(config.modelRouting["vendor/model"], { order: ["other"] });
});

test("routingFor merges global and model fields", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput", max_price: { prompt: 0.3, completion: 1.5 }, allow_fallbacks: true },
		modelRouting: { "openrouter/vendor/model": { max_price: { prompt: 0.5 }, allow_fallbacks: null } },
	});
	assert.deepEqual(routingFor(config, "vendor/model"), {
		sort: "throughput",
		max_price: { prompt: 0.5 },
	});
	assert.deepEqual(routingFor(config, "vendor/model:nitro"), {
		sort: "throughput",
		max_price: { prompt: 0.5 },
	});
	assert.deepEqual(routingFor(config, "vendor/other"), {
		sort: "throughput",
		max_price: { prompt: 0.3, completion: 1.5 },
		allow_fallbacks: true,
	});
});

test("routingFor can end empty after null removals", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		modelRouting: { "vendor/model": { sort: null } },
	});
	assert.deepEqual(routingFor(config, "vendor/model"), {});
});

test("stripRoutingSuffixes removes routing suffixes and keeps catalog variants", () => {
	assert.equal(stripRoutingSuffixes("vendor/model:nitro"), "vendor/model");
	assert.equal(stripRoutingSuffixes("vendor/model:free:nitro"), "vendor/model:free");
	assert.equal(stripRoutingSuffixes("vendor/model:exacto:floor"), "vendor/model");
	assert.equal(stripRoutingSuffixes("vendor/model:free"), "vendor/model:free");
});

test("resolveSuffix allows :free only when the catalog entry exists", () => {
	const config = normalizeConfig({ modelSuffixes: { "vendor/model": ":free" } });
	assert.equal(resolveSuffix(config, "vendor/model", new Set(["vendor/model"])), "");
	assert.equal(resolveSuffix(config, "vendor/model", new Set(["vendor/model:free"])), ":free");
});

test("prefixed :free overrides win over the unsuffixed fallback", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		modelRouting: {
			"vendor/model": { sort: "latency" },
			"openrouter/vendor/model:free": { sort: "price" },
		},
		modelServiceTiers: {
			"vendor/model": "flex",
			"openrouter/vendor/model:free": "priority",
		},
		modelStrictTools: {
			"vendor/model": false,
			"openrouter/vendor/model:free": true,
		},
	});
	assert.equal(routingFor(config, "vendor/model:free").sort, "price");
	assert.equal(serviceTierFor(config, "vendor/model:free"), "priority");
	assert.equal(strictToolsFor(config, "vendor/model:free"), true);
	const source = {
		id: "vendor/model:free",
		name: "Free",
		compat: { supportsStrictMode: false },
		samplingParams: { service_tier: "flex" },
	};
	const next = applyModelSettings(source as any, config, new Set(["vendor/model:free"]));
	assert.equal((next as any).compat.openRouterRouting.sort, "price");
	assert.equal((next as any).compat.supportsStrictMode, true);
	assert.equal((next as any).samplingParams.service_tier, "priority");
});

test("applyModelSettings sets model id, provider routing, and service tier", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		serviceTier: "priority",
		routing: { order: ["fireworks/us"], allow_fallbacks: false },
	});
	const source = {
		id: "vendor/model:floor",
		name: "Model",
		reasoning: true,
		input: ["text"],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
		compat: { openRouterRouting: { order: ["old"] }, thinkingFormat: "openrouter" },
		samplingParams: { service_tier: "flex", top_p: 0.9 },
	};
	const next = applyModelSettings(source as any, config, new Set(["vendor/model"]));
	assert.equal(next.id, "vendor/model");
	assert.deepEqual((next as any).compat.openRouterRouting, {
		order: ["fireworks/us"],
		allow_fallbacks: false,
	});
	assert.equal((next as any).compat.thinkingFormat, "openrouter");
	assert.deepEqual((next as any).samplingParams, { service_tier: "priority", top_p: 0.9 });
});

test("applyModelSettings clears old routing and service tier", () => {
	const config = normalizeConfig({});
	const source = {
		id: "vendor/model:nitro",
		name: "Model",
		reasoning: false,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
		maxTokens: 100,
		compat: { openRouterRouting: { order: ["old"] } },
		samplingParams: { service_tier: "priority" },
	};
	const next = applyModelSettings(source as any, config);
	assert.equal(next.id, "vendor/model");
	assert.equal((next as any).compat.openRouterRouting, undefined);
	assert.equal((next as any).samplingParams, undefined);
});

test("anchorEnabledModels anchors exact OpenRouter patterns only", () => {
	const config = normalizeConfig({ defaultSuffix: ":nitro" });
	const [patterns, changed] = anchorEnabledModels(
		[
			"openrouter/vendor/model:nitro",
			"openrouter/vendor/model{,:*}",
			"openrouter/@preset/deepseek-v41-flash-1214-nitro",
			"openrouter/vendor/model:free",
			"other/provider/model",
		],
		config,
	);
	assert.equal(changed, 2);
	assert.deepEqual(patterns, [
		"openrouter/vendor/model{,:*}",
		"openrouter/vendor/model{,:*}",
		"openrouter/@preset/deepseek-v41-flash-1214-nitro",
		"openrouter/vendor/model:free{,:*}",
		"other/provider/model",
	]);
});

test("normalizeRouting keeps valid fields and drops unknown or invalid values", () => {
	const routed = normalizeRouting({
		data_collection: "deny",
		sort: "throughput",
		order: ["modal", "fireworks/us"],
		only: "reka, fireworks",
		max_price: { prompt: "0.38", completion: 1.5, bogus: 1 },
		preferred_min_throughput: { p50: 100, p90: "50", nope: 1 },
		preferred_max_latency: 2,
		zdr: true,
		unknown_field: true,
		require_parameters: "yes",
	});
	assert.deepEqual(routed, {
		data_collection: "deny",
		sort: "throughput",
		order: ["modal", "fireworks/us"],
		only: ["reka", "fireworks"],
		max_price: { prompt: 0.38, completion: 1.5 },
		preferred_min_throughput: { p50: 100, p90: 50 },
		preferred_max_latency: 2,
		zdr: true,
	});
	assert.deepEqual(normalizeRouting(null), {});
});

test("normalizeModelRouting keeps null removals and drops empty entries", () => {
	const modelRouting = normalizeModelRouting({
		"vendor/model": { sort: null, max_price: { prompt: 0.3 }, bogus: 1 },
		"vendor/empty": { sort: "sideways" },
	});
	assert.deepEqual(modelRouting, {
		"vendor/model": { sort: null, max_price: { prompt: 0.3 } },
	});
	assert.deepEqual(normalizeModelRouting(null), {});
});

test("parseRoutingFieldValue parses text forms", () => {
	assert.equal(parseRoutingFieldValue("zdr", "true"), true);
	assert.equal(parseRoutingFieldValue("zdr", "yes"), undefined);
	assert.equal(parseRoutingFieldValue("zdr", ""), undefined);
	assert.equal(parseRoutingFieldValue("data_collection", "deny"), "deny");
	assert.equal(parseRoutingFieldValue("data_collection", "maybe"), undefined);
	assert.equal(parseRoutingFieldValue("sort", "throughput"), "throughput");
	assert.deepEqual(parseRoutingFieldValue("order", "modal, fireworks/us "), ["modal", "fireworks/us"]);
	assert.equal(parseRoutingFieldValue("order", "  "), undefined);
	assert.deepEqual(parseRoutingFieldValue("max_price", "prompt=0.38,completion=1.5"), { prompt: 0.38, completion: 1.5 });
	assert.equal(parseRoutingFieldValue("max_price", "prompt=abc"), undefined);
	assert.equal(parseRoutingFieldValue("max_price", "bogus=1"), undefined);
	assert.equal(parseRoutingFieldValue("preferred_min_throughput", "120"), 120);
	assert.deepEqual(parseRoutingFieldValue("preferred_min_throughput", "p50=100, p90=50"), { p50: 100, p90: 50 });
	assert.equal(parseRoutingFieldValue("preferred_min_throughput", "p95=10"), undefined);
	assert.equal(parseRoutingFieldValue("preferred_max_latency", "0.5"), 0.5);
});

test("formatRoutingFieldValue renders text forms", () => {
	assert.equal(formatRoutingFieldValue("zdr", true), "true");
	assert.equal(formatRoutingFieldValue("sort", "throughput"), "throughput");
	assert.equal(formatRoutingFieldValue("order", ["modal", "fireworks/us"]), "modal,fireworks/us");
	assert.equal(formatRoutingFieldValue("max_price", { prompt: 0.38, completion: 1.5 }), "prompt=0.38,completion=1.5");
	assert.equal(formatRoutingFieldValue("preferred_min_throughput", 120), "120");
	assert.equal(formatRoutingFieldValue("preferred_min_throughput", { p50: 100, p90: 50 }), "p50=100,p90=50");
});

test("synthesizeModels applies routing to preset models", () => {
	const catalog = [
		{
			id: "vendor/model",
			name: "Vendor Model",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 8192,
		},
	];
	const presets = [{ slug: "fast", name: "Fast", modelId: "vendor/model" }];
	const config = normalizeConfig({
		routing: { sort: "throughput", max_price: { prompt: 0.38, completion: 1.5 } },
	});
	const preset = synthesizeModels(catalog as never, presets, config).find((model) => model.id === "@preset/fast");
	assert.deepEqual((preset as never as { compat: { openRouterRouting: unknown } }).compat.openRouterRouting, {
		sort: "throughput",
		max_price: { prompt: 0.38, completion: 1.5 },
	});
	const bare = synthesizeModels(catalog as never, presets, normalizeConfig({})).find((model) => model.id === "@preset/fast");
	assert.equal((bare as never as { compat?: { openRouterRouting?: unknown } }).compat?.openRouterRouting, undefined);
});

test("reapplyStoredModels applies routing to preset models", () => {
	const stored = [
		{
			id: "@preset/fast",
			name: "Fast",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 8192,
		},
	];
	const models = reapplyStoredModels(stored as never, normalizeConfig({ routing: { sort: "throughput" } }));
	assert.deepEqual((models[0] as never as { compat: { openRouterRouting: unknown } }).compat.openRouterRouting, {
		sort: "throughput",
	});
});

test("offlineModels applies routing to stored preset models", () => {
	const config = normalizeConfig({ routing: { sort: "throughput" } });
	const stored = [
		{ id: "vendor/model", name: "Model", compat: {}, samplingParams: { service_tier: "priority" } },
		{
			id: "@preset/fast",
			name: "Fast",
			compat: { openRouterRouting: { order: ["old"] } },
			samplingParams: { service_tier: "priority" },
		},
		{ id: "@preset/old", name: "Old" },
	] as any;
	const models = offlineModels(stored, [{ slug: "fast", name: "Fast", modelId: "vendor/model" }], config);
	const fast = models.find((model) => model.id === "@preset/fast") as any;
	assert.deepEqual(fast.compat.openRouterRouting, { sort: "throughput" });
	assert.equal(fast.samplingParams, undefined);
	const old = models.find((model) => model.id === "@preset/old") as any;
	assert.deepEqual(old.compat.openRouterRouting, { sort: "throughput" });
});

test("normalizeLocalPresets drops bad names and keeps valid overrides", () => {
	const presets = normalizeLocalPresets({
		fast: {
			model: " vendor/model:nitro ",
			suffix: ":free",
			serviceTier: "priority",
			routing: { sort: "throughput", zdr: null },
		},
		"bad name": { model: "vendor/other" },
		"bad/name": { model: "vendor/other" },
		empty: {},
		invalid: { model: "vendor/model", suffix: ":bogus", serviceTier: "turbo", routing: { sort: "nope" } },
	});
	assert.deepEqual(Object.keys(presets), ["fast", "invalid"]);
	assert.deepEqual(presets.fast, {
		model: "vendor/model",
		suffix: ":free",
		serviceTier: "priority",
		routing: { sort: "throughput", zdr: null },
	});
	assert.deepEqual(presets.invalid, { model: "vendor/model" });
	assert.equal(isValidPresetName("fast"), true);
	assert.equal(isValidPresetName(""), false);
	assert.equal(isValidPresetName("bad name"), false);
	assert.equal(isValidPresetName("bad/name"), false);
});

test("local resolution ignores target per-model overrides", () => {
	const config = normalizeConfig({
		defaultSuffix: ":floor",
		serviceTier: "flex",
		routing: { sort: "price", zdr: true },
		modelSuffixes: { "vendor/model": ":nitro" },
		modelServiceTiers: { "vendor/model": "priority" },
		modelRouting: { "vendor/model": { sort: "latency" } },
		localPresets: {
			fast: {
				model: "vendor/model",
				suffix: ":nitro",
				serviceTier: "priority",
				routing: { sort: "throughput", zdr: null },
			},
			plain: { model: "vendor/model" },
			free: { model: "vendor/model", suffix: ":free" },
		},
	});
	const fast = config.localPresets.fast;
	const plain = config.localPresets.plain;
	const free = config.localPresets.free;
	assert.equal(localPresetTier(config, fast), "priority");
	assert.deepEqual(localPresetRouting(config, fast), { sort: "throughput" });
	assert.equal(localPresetTier(config, plain), "flex");
	assert.deepEqual(localPresetRouting(config, plain), { sort: "price", zdr: true });
	assert.equal(requestModelId("@pi-preset/fast", config), "vendor/model:nitro");
	assert.equal(requestModelId("@pi-preset/plain", config), "vendor/model:floor");
	assert.equal(requestModelId("@pi-preset/free", config), "vendor/model");
	assert.equal(requestModelId("@pi-preset/free", config, new Set(["vendor/model:free"])), "vendor/model:free");
});

test("localPresetVirtualModels maps each preset to a virtual model and a target", () => {
	const catalog = [
		{
			id: "vendor/model",
			name: "Vendor Model",
			reasoning: true,
			input: ["text", "image"],
			cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1000,
			maxTokens: 100,
			compat: { thinkingFormat: "openrouter", openRouterRouting: { order: ["old"] } },
			samplingParams: { service_tier: "flex", top_p: 0.9 },
		},
	];
	const config = normalizeConfig({
		routing: { sort: "price", zdr: true },
		modelSuffixes: { "vendor/model": ":floor" },
		localPresets: {
			fast: {
				model: "vendor/model",
				suffix: ":nitro",
				serviceTier: "priority",
				routing: { sort: "throughput", zdr: null },
			},
			plain: { model: "vendor/model" },
			missing: { model: "vendor/absent" },
		},
	});
	const virtuals = localPresetVirtualModels(catalog as never, config);
	const fast = virtuals.find((entry) => entry.id === "@pi-preset/fast")!;
	assert.equal(fast.provider, LOCAL_PRESET_PROVIDER);
	assert.equal(fast.name, "@pi-preset/fast");
	assert.equal(fast.target.id, "@pi-preset/fast");
	assert.equal(fast.contextWindow, 1000);
	assert.equal(fast.thinkingLevels.includes("high"), true);
	const fastTarget = fast.target as Record<string, any>;
	assert.deepEqual(fastTarget.compat.openRouterRouting, { sort: "throughput" });
	assert.equal(fastTarget.compat.thinkingFormat, "openrouter");
	assert.deepEqual(fastTarget.samplingParams, { top_p: 0.9, service_tier: "priority" });
	const plain = virtuals.find((entry) => entry.id === "@pi-preset/plain")!;
	assert.equal(plain.target.id, "@pi-preset/plain");
	assert.deepEqual((plain.target as Record<string, any>).compat.openRouterRouting, { sort: "price", zdr: true });
	const missing = virtuals.find((entry) => entry.id === "@pi-preset/missing")!;
	assert.equal(missing.target.id, "@pi-preset/missing");
	assert.equal((missing.target as Record<string, any>).provider, "openrouter");
	assert.equal((missing.target as Record<string, any>).api, "openai-completions");
	assert.equal((missing.target as Record<string, any>).baseUrl, BASE_URL);
	assert.equal(missing.thinkingLevels.includes("high"), true);
	assert.equal(missing.contextWindow, 128000);
	const targets = localPresetTargets(catalog as never, config);
	assert.equal(targets.get("@pi-preset/fast")?.id, "@pi-preset/fast");
	assert.equal(synthesizeModels(catalog as never, [], config).some((model) => model.id.startsWith("@pi-preset/")), false);
});

test("offlineModels drops local preset entries from the chat catalog", () => {
	const config = normalizeConfig({
		localPresets: { fast: { model: "vendor/model", suffix: ":nitro" } },
	});
	const stored = [
		{ id: "vendor/model", name: "Model", compat: {}, samplingParams: { service_tier: "priority" } },
		{ id: "@pi-preset/fast", name: "@pi-preset/fast" },
		{ id: "@pi-preset/gone", name: "@pi-preset/gone" },
	] as never;
	const models = offlineModels(stored, [], config);
	assert.equal(models.some((model) => model.id.startsWith("@pi-preset/")), false);
	assert.equal(models.some((model) => model.id === "vendor/model"), true);
});

test("stored merges skip local presets and reapply leaves them unchanged", () => {
	const preset = {
		id: "@pi-preset/fast",
		name: "@pi-preset/fast",
	} as never;
	assert.deepEqual(mergeStoredChatModels([], [preset]), []);
	assert.deepEqual(reapplyStoredModels([preset], normalizeConfig({ defaultSuffix: ":nitro" })), [preset]);
});

test("anchorEnabledModels leaves local preset patterns unchanged", () => {
	const [patterns, changed] = anchorEnabledModels(
		[
			"openrouter/@pi-preset/fast",
			"openrouter/@pi-preset/fast{,:*}",
			"openrouter/@pi-preset/*",
			"openrouter/vendor/model:nitro",
		],
		normalizeConfig({}),
	);
	assert.equal(changed, 1);
	assert.deepEqual(patterns, [
		"openrouter/@pi-preset/fast",
		"openrouter/@pi-preset/fast{,:*}",
		"openrouter/@pi-preset/*",
		"openrouter/vendor/model{,:*}",
	]);
});

test("syncLocalPresetPatterns rewrites legacy local preset patterns", () => {
	const patterns = [
		"openrouter/@pi-preset/keep",
		"openrouter/@pi-preset/keep{,:*}",
		"openrouter/@pi-preset/drop",
		"openrouter/@pi-preset/drop{,:*}",
		"openrouter/@pi-preset/*",
		"openrouter/other/model{,:*}",
	];
	const [next, changed] = syncLocalPresetPatterns(patterns, ["keep", "new"]);
	assert.equal(changed, 6);
	assert.deepEqual(next, [
		"openrouter-presets/@pi-preset/keep",
		"openrouter-presets/@pi-preset/keep{,:*}",
		"openrouter-presets/@pi-preset/*",
		"openrouter/other/model{,:*}",
		"openrouter-presets/@pi-preset/new{,:*}",
	]);
	const [same, none] = syncLocalPresetPatterns(next, ["keep", "new"]);
	assert.equal(none, 0);
	assert.deepEqual(same, next);
	const [passthrough, count] = syncLocalPresetPatterns(undefined, ["keep"]);
	assert.equal(passthrough, undefined);
	assert.equal(count, 0);
});

test("normalizeLocalPresets keeps explicit auto tier and drops empty or invalid tiers", () => {
	const presets = normalizeLocalPresets({
		forced: { model: "vendor/model", serviceTier: "auto" },
		empty: { model: "vendor/model", serviceTier: "" },
		invalid: { model: "vendor/model", serviceTier: "turbo" },
	});
	assert.deepEqual(presets, {
		forced: { model: "vendor/model", serviceTier: "auto" },
		empty: { model: "vendor/model" },
		invalid: { model: "vendor/model" },
	});
	const config = normalizeConfig({
		serviceTier: "priority",
		localPresets: { forced: { model: "vendor/model", serviceTier: "auto" } },
	});
	assert.equal(localPresetTier(config, config.localPresets.forced), "auto");
	const catalog = [
		{
			id: "vendor/model",
			name: "Vendor Model",
			compat: { openRouterRouting: { order: ["old"] } },
			samplingParams: { service_tier: "flex" },
		},
	];
	const forced = localPresetVirtualModels(catalog as never, config).find((entry) => entry.id === "@pi-preset/forced")!;
	const forcedTarget = forced.target as Record<string, any>;
	assert.equal(forcedTarget.samplingParams?.service_tier, undefined);
});

test("synthesizeModels leaves the source catalog unchanged", () => {
	const catalog = [
		{
			id: "vendor/model",
			name: "Vendor Model",
			compat: { thinkingFormat: "openrouter", openRouterRouting: { order: ["old"] } },
			samplingParams: { service_tier: "flex", top_p: 0.9 },
		},
	];
	const config = normalizeConfig({
		routing: { sort: "price" },
		serviceTier: "priority",
		localPresets: {
			fast: {
				model: "vendor/model",
				suffix: ":nitro",
				serviceTier: "auto",
				routing: { sort: "throughput" },
			},
		},
	});
	synthesizeModels(catalog as never, [], config);
	assert.deepEqual(catalog[0].compat, {
		thinkingFormat: "openrouter",
		openRouterRouting: { order: ["old"] },
	});
	assert.deepEqual(catalog[0].samplingParams, { service_tier: "flex", top_p: 0.9 });
});

test("syncLocalPresetPatterns handles names with glob characters", () => {
	const [added, addCount] = syncLocalPresetPatterns([], ["a*b"]);
	assert.equal(addCount, 1);
	assert.deepEqual(added, ["openrouter-presets/@pi-preset/a*b{,:*}"]);
	const [kept, keepCount] = syncLocalPresetPatterns(
		["openrouter-presets/@pi-preset/a*b", "openrouter-presets/@pi-preset/a*b{,:*}"],
		[],
	);
	assert.equal(keepCount, 0);
	assert.deepEqual(kept, [
		"openrouter-presets/@pi-preset/a*b",
		"openrouter-presets/@pi-preset/a*b{,:*}",
	]);
});

test("syncLocalPresetPatterns preserves wildcard patterns for unknown presets", () => {
	const patterns = [
		"openrouter-presets/@pi-preset/foo*",
		"openrouter-presets/@pi-preset/bar?",
		"openrouter-presets/@pi-preset/[ab]",
		"openrouter-presets/@pi-preset/gone",
		"openrouter-presets/@pi-preset/gone{,:*}",
	];
	const [next, changed] = syncLocalPresetPatterns(patterns, ["keep"]);
	assert.equal(changed, 3);
	assert.deepEqual(next, [
		"openrouter-presets/@pi-preset/foo*",
		"openrouter-presets/@pi-preset/bar?",
		"openrouter-presets/@pi-preset/[ab]",
		"openrouter-presets/@pi-preset/keep{,:*}",
	]);
});

test("requestModelId appends the default suffix", () => {
	const config = normalizeConfig({ defaultSuffix: ":nitro" });
	assert.equal(requestModelId("vendor/model", config), "vendor/model:nitro");
});

test("requestModelId prefers a per-model suffix", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		modelSuffixes: { "vendor/model": ":floor" },
	});
	assert.equal(requestModelId("vendor/model", config), "vendor/model:floor");
});

test("requestModelId applies :free only when the catalog lists the free variant", () => {
	const config = normalizeConfig({
		defaultSuffix: ":free",
		localPresets: { auto: { model: "vendor/model" } },
	});
	assert.equal(requestModelId("vendor/model", config), "vendor/model");
	assert.equal(requestModelId("vendor/model", config, new Set(["vendor/model:free"])), "vendor/model:free");
	assert.equal(requestModelId("@pi-preset/auto", config), "vendor/model");
	assert.equal(
		requestModelId("@pi-preset/auto", config, new Set(["vendor/model:free"])),
		"vendor/model:free",
	);
});

test("requestModelId uses the preset suffix before the global suffix", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		modelSuffixes: { "vendor/model": ":floor" },
		localPresets: {
			fast: { model: "vendor/model", suffix: ":exacto" },
			plain: { model: "vendor/model" },
		},
	});
	assert.equal(requestModelId("@pi-preset/fast", config), "vendor/model:exacto");
	assert.equal(requestModelId("@pi-preset/plain", config), "vendor/model:nitro");
});

test("requestModelId leaves a remote preset unchanged", () => {
	const config = normalizeConfig({ defaultSuffix: ":nitro" });
	assert.equal(requestModelId("@preset/remote", config), "@preset/remote");
});

test("requestModelId replaces a routing suffix with the current suffix", () => {
	const config = normalizeConfig({ defaultSuffix: ":nitro" });
	assert.equal(requestModelId("vendor/model:floor", config), "vendor/model:nitro");
});

test("normalizeConfig keeps strict tool values at all three levels", () => {
	const config = normalizeConfig({
		strictTools: false,
		modelStrictTools: { "vendor/model": true, bad: "no" },
		localPresets: { fast: { model: "vendor/model", strictTools: false } },
	});
	assert.equal(config.strictTools, false);
	assert.deepEqual(config.modelStrictTools, { "vendor/model": true });
	assert.equal(config.localPresets.fast.strictTools, false);
});

test("normalizeConfig ignores a non-boolean global strict tool value", () => {
	const config = normalizeConfig({ strictTools: "no" });
	assert.equal(config.strictTools, undefined);
	assert.deepEqual(config.modelStrictTools, {});
});

test("strictToolsFor resolves preset, model, and global values", () => {
	const config = { ...DEFAULT_CONFIG, strictTools: true, modelStrictTools: { "vendor/model": false } };
	assert.equal(strictToolsFor(config, "vendor/model"), false);
	assert.equal(strictToolsFor(config, "vendor/model", true), true);
	assert.equal(strictToolsFor(config, "vendor/other"), true);
	assert.equal(strictToolsFor(DEFAULT_CONFIG, "vendor/model"), undefined);
});

test("applyModelSettings writes strict mode from the global value", () => {
	const model = { id: "vendor/model", compat: { supportsStrictMode: true } } as never;
	const off = applyModelSettings(model, { ...DEFAULT_CONFIG, strictTools: false });
	assert.equal((off.compat as { supportsStrictMode?: boolean }).supportsStrictMode, false);
});

test("applyModelSettings keeps the catalog strict mode when strictTools is unset", () => {
	const model = { id: "vendor/model", compat: { supportsStrictMode: true } } as never;
	const dflt = applyModelSettings(model, DEFAULT_CONFIG);
	assert.equal((dflt.compat as { supportsStrictMode?: boolean }).supportsStrictMode, true);
});

test("reapplyStoredModels restores the catalog strict mode after the global value resets", () => {
	const catalogModel = {
		id: "vendor/model",
		compat: { supportsStrictMode: true, thinkingFormat: "openrouter" },
	} as never;
	const applied = applyModelSettings(catalogModel, { ...DEFAULT_CONFIG, strictTools: false });
	const stored = JSON.parse(JSON.stringify(applied));
	assert.equal((stored.compat as Record<string, unknown>).supportsStrictMode, false);
	const models = reapplyStoredModels([stored], DEFAULT_CONFIG);
	const compat = (models[0] as { compat?: Record<string, unknown> }).compat;
	assert.equal(compat?.supportsStrictMode, true);
	assert.equal(compat?.thinkingFormat, "openrouter");
	assert.equal(compat?.openRouterCatalogStrictMode, undefined);
});

test("applyModelSettings keeps the catalog strict mode on the offline path when unset", () => {
	const catalogModel = {
		id: "vendor/model",
		compat: { supportsStrictMode: true },
	} as never;
	const applied = applyModelSettings(catalogModel, { ...DEFAULT_CONFIG, strictTools: false });
	const stored = JSON.parse(JSON.stringify(applied));
	const models = offlineModels([stored], [], DEFAULT_CONFIG);
	const compat = (models[0] as { compat?: Record<string, unknown> }).compat;
	assert.equal(compat?.supportsStrictMode, true);
});

test("applyModelSettings keeps catalog strict mode for a local preset without a strict value", () => {
	const config = {
		...DEFAULT_CONFIG,
		localPresets: { p: { model: "vendor/model" } },
	};
	const virtuals = localPresetVirtualModels([{ id: "vendor/model", compat: { supportsStrictMode: true } } as never], config);
	const preset = virtuals.find((entry) => entry.id === "@pi-preset/p");
	assert.equal(((preset?.target as Record<string, any>).compat as { supportsStrictMode?: boolean }).supportsStrictMode, true);
});

test("applyModelSettings converts a routed anthropic model to openai-completions", () => {
	const model = {
		id: "~anthropic/claude-fable-latest",
		api: "anthropic-messages",
		baseUrl: "https://openrouter.ai/api",
		compat: { forceAdaptiveThinking: true },
	} as never;
	const unchanged = applyModelSettings(model, DEFAULT_CONFIG) as Record<string, any>;
	assert.equal(unchanged.api, "anthropic-messages");
	assert.equal(unchanged.baseUrl, "https://openrouter.ai/api");
	const routed = applyModelSettings(model, normalizeConfig({ routing: { sort: "throughput" } })) as Record<string, any>;
	assert.equal(routed.api, "openai-completions");
	assert.equal(routed.baseUrl, "https://openrouter.ai/api/v1");
	const tiered = applyModelSettings(model, normalizeConfig({ serviceTier: "priority" })) as Record<string, any>;
	assert.equal(tiered.api, "openai-completions");
	assert.equal(tiered.baseUrl, "https://openrouter.ai/api/v1");
	const strict = applyModelSettings(model, normalizeConfig({ strictTools: false })) as Record<string, any>;
	assert.equal(strict.api, "openai-completions");
	assert.equal(strict.baseUrl, "https://openrouter.ai/api/v1");
});

test("a Claude entry in the pi-ai catalog switches api and base url together", () => {
	const provider = builtinProviders().find((entry) => entry.id === "openrouter");
	const claude = (provider?.getModels() ?? []).find((model) => model.api === "anthropic-messages") as any;
	assert.ok(claude, "the static OpenRouter catalog has an anthropic-messages entry");
	assert.equal(claude.baseUrl, "https://openrouter.ai/api");
	const routed = synthesizeModels([claude], [], normalizeConfig({ routing: { sort: "throughput" } }))[0] as any;
	assert.equal(routed.api, "openai-completions");
	assert.equal(routed.baseUrl, "https://openrouter.ai/api/v1");
	const unchanged = synthesizeModels([claude], [], normalizeConfig({}))[0] as any;
	assert.equal(unchanged.api, "anthropic-messages");
	assert.equal(unchanged.baseUrl, "https://openrouter.ai/api");
});

test("a local preset converts an anthropic target and fixes its base url", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		localPresets: { fast: { model: "~anthropic/claude-fable-latest" } },
	});
	const virtuals = localPresetVirtualModels(
		[
			{
				id: "~anthropic/claude-fable-latest",
				api: "anthropic-messages",
				baseUrl: "https://openrouter.ai/api",
				compat: { forceAdaptiveThinking: true },
			} as never,
		],
		config,
	);
	const preset = virtuals.find((entry) => entry.id === "@pi-preset/fast");
	assert.equal((preset?.target as Record<string, any>).api, "openai-completions");
	assert.equal((preset?.target as Record<string, any>).baseUrl, "https://openrouter.ai/api/v1");
});

test("settingsPath resolves PI_CODING_AGENT_DIR on each call", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-config-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	try {
		process.env.PI_CODING_AGENT_DIR = dir;
		assert.equal(settingsPath(), join(dir, "settings.json"));
		await saveConfig(normalizeConfig({ serviceTier: "priority" }));
		const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
		assert.equal(saved.openrouter.serviceTier, "priority");
		assert.equal(loadConfigSync().serviceTier, "priority");
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a local preset strict value beats the model and global values", () => {
	const config = {
		...DEFAULT_CONFIG,
		strictTools: true,
		modelStrictTools: { "vendor/model": true },
		localPresets: { p: { model: "vendor/model", strictTools: false } },
	};
	const virtuals = localPresetVirtualModels([{ id: "vendor/model", compat: { supportsStrictMode: true } } as never], config);
	const preset = virtuals.find((entry) => entry.id === "@pi-preset/p");
	assert.equal(((preset?.target as Record<string, any>).compat as { supportsStrictMode?: boolean }).supportsStrictMode, false);
});

test("a local preset ignores the target model strict value", () => {
	const config = {
		...DEFAULT_CONFIG,
		strictTools: false,
		modelStrictTools: { "vendor/model": true },
		localPresets: { p: { model: "vendor/model" } },
	};
	const virtuals = localPresetVirtualModels([{ id: "vendor/model", compat: { supportsStrictMode: true } } as never], config);
	const preset = virtuals.find((entry) => entry.id === "@pi-preset/p");
	assert.equal(((preset?.target as Record<string, any>).compat as { supportsStrictMode?: boolean }).supportsStrictMode, false);
});
