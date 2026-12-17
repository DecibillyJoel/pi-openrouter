import assert from "node:assert/strict";
import { test } from "node:test";
import {
	anchorEnabledModels,
	applyModelSettings,
	DEFAULT_CONFIG,
	formatRoutingFieldValue,
	normalizeConfig,
	normalizeModelRouting,
	normalizeRouting,
	normalizeSuffix,
	parseRoutingFieldValue,
	providerPinFor,
	resolveSuffix,
	serviceTierFor,
	stripRoutingSuffixes,
	suffixFor,
} from "../extensions/openrouter-tools/config.ts";

test("normalizeConfig keeps valid values and drops invalid values", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		modelSuffixes: { "vendor/model": ":floor", bad: 1 },
		serviceTier: "priority",
		modelServiceTiers: { "vendor/model": "flex", other: "bogus" },
		modelProviderPins: { "vendor/model": "fireworks/us" },
		allowFallbacks: false,
	});
	assert.equal(config.defaultSuffix, ":nitro");
	assert.deepEqual(config.modelSuffixes, { "vendor/model": ":floor" });
	assert.equal(config.serviceTier, "priority");
	assert.deepEqual(config.modelServiceTiers, { "vendor/model": "flex" });
	assert.deepEqual(config.modelProviderPins, { "vendor/model": "fireworks/us" });
	assert.equal(config.allowFallbacks, false);
	assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
});

test("normalizeSuffix adds one colon and rejects unknown values", () => {
	assert.equal(normalizeSuffix("nitro"), ":nitro");
	assert.equal(normalizeSuffix(" :floor "), ":floor");
	assert.equal(normalizeSuffix(""), "");
	assert.equal(normalizeSuffix(":unknown"), "");
});

test("per-model values win and accept a provider prefix", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		modelSuffixes: { "openrouter/vendor/model": ":exacto" },
		serviceTier: "priority",
		modelServiceTiers: { "vendor/model": "flex" },
		modelProviderPins: { "openrouter/vendor/model": "fireworks/us" },
	});
	assert.equal(suffixFor(config, "vendor/model"), ":exacto");
	assert.equal(serviceTierFor(config, "vendor/model"), "flex");
	assert.equal(providerPinFor(config, "vendor/model"), "fireworks/us");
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

test("applyModelSettings sets model id, provider routing, and service tier", () => {
	const config = normalizeConfig({
		defaultSuffix: ":nitro",
		serviceTier: "priority",
		modelProviderPins: { "vendor/model": "fireworks/us" },
		allowFallbacks: false,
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
	assert.equal(next.id, "vendor/model:nitro");
	assert.deepEqual((next as any).compat.openRouterRouting, {
		order: ["fireworks/us"],
		allow_fallbacks: false,
	});
	assert.equal((next as any).compat.thinkingFormat, "openrouter");
	assert.deepEqual((next as any).samplingParams, { service_tier: "priority", top_p: 0.9 });
});

test("applyModelSettings clears an old pin and service tier", () => {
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
