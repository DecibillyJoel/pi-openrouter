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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-reroute-"));
process.env.PI_CODING_AGENT_DIR = dir;

function writeSettings(openrouter: unknown): void {
	writeFileSync(join(dir, "settings.json"), JSON.stringify({ openrouter }));
}

writeSettings({
	localPresets: {
		fast: {
			model: "deepseek/deepseek-v4.1-flash-1214",
			suffix: ":nitro",
			serviceTier: "ultrafast",
			routing: { allow_fallbacks: true, sort: "throughput", max_price: { prompt: 0.3, completion: 1.5 } },
		},
	},
});

const originalFetch = globalThis.fetch;
after(() => {
	globalThis.fetch = originalFetch;
	rmSync(dir, { recursive: true, force: true });
});

const { parseEndpoints, resolveRouteTarget, eligibleEndpoints, sortEndpoints, rerouteOptions, tierAllows, describeEndpoint, formatPrice } = await import(
	"../extensions/openrouter-tools/reroute.ts"
);
const { loadConfigSync, normalizeConfig } = await import("../extensions/openrouter-tools/config.ts");
const { StickyEntryType, readStickyState, routeSlugForPayload } = await import(
	"../extensions/openrouter-tools/unstick.ts"
);

function endpoint(overrides: Record<string, unknown> = {}) {
	const result: Record<string, unknown> = {
		provider_name: "Modal",
		tag: "modal/fast",
		service_tier: "priority",
		status: 0,
		uptime_last_30m: 100,
		latency_last_30m: { p50: 433, p90: 1077 },
		throughput_last_30m: { p50: 357, p90: 357 },
		context_length: 1048576,
		max_completion_tokens: 943718,
		quantization: "unknown",
		supported_parameters: ["tools", "reasoning_effort", "max_tokens"],
		pricing: { prompt: "0.00000025", completion: "0.000001", input_cache_read: "0.000000005", request: "0" },
		...overrides,
	};
	for (const key of ["latency_last_30m", "throughput_last_30m"]) {
		const value = result[key];
		if (!value || typeof value !== "object" || Array.isArray(value)) continue;
		const record = value as Record<string, unknown>;
		if (record.p75 === undefined && record.p90 !== undefined) result[key] = { ...record, p75: record.p90 };
	}
	return result;
}

const PAYLOAD = {
	data: {
		id: "deepseek/deepseek-v4.1-flash-1214",
		endpoints: [
			endpoint(),
			endpoint({
				provider_name: "Fireworks",
				tag: "fireworks/ultrafast",
				service_tier: "ultrafast",
				latency_last_30m: { p50: 337, p90: 337 },
				throughput_last_30m: { p50: 624, p90: 624 },
				pricing: { prompt: "0.000000375", completion: "0.0000015", input_cache_read: "0.0000000075", request: "0" },
			}),
			endpoint({
				provider_name: "Relace",
				tag: "relace/prime",
				service_tier: "priority",
				status: -2,
				uptime_last_30m: 86.7,
				latency_last_30m: { p50: 393, p90: 393 },
				throughput_last_30m: { p50: 158, p90: 158 },
				pricing: { prompt: "0.00000002", completion: "0.0000001", input_cache_read: "0.000000014", request: "0" },
			}),
			endpoint({
				provider_name: "DigitalOcean",
				tag: "digitalocean",
				service_tier: null,
				latency_last_30m: { p50: 519, p90: 519 },
				throughput_last_30m: { p50: 331, p90: 331 },
				context_length: 1048576,
				pricing: { prompt: "0.0000003", completion: "0.0000012", input_cache_read: "0.000000006", request: "0" },
			}),
			endpoint({
				provider_name: "Fireworks",
				tag: "fireworks/flex",
				service_tier: "flex",
				pricing: { prompt: "0.000000075", completion: "0.0000006", input_cache_read: "0", request: "0" },
			}),
			endpoint({
				provider_name: "Slow",
				tag: "slow/endpoint",
				service_tier: null,
				latency_last_30m: null,
				throughput_last_30m: null,
				uptime_last_30m: null,
				context_length: 100000,
				quantization: "fp4",
				supported_parameters: ["max_tokens"],
				pricing: { prompt: "0.0000001", completion: "0.0000002", input_cache_read: "0", request: "0" },
			}),
		],
	},
};

test("parseEndpoints keeps the per-request price in dollars and converts token prices per million", () => {
	const parsed = parseEndpoints({
		data: {
			endpoints: [
				endpoint({
					tag: "fee/provider",
					pricing: { prompt: "0.00000002", completion: "0.0000001", input_cache_read: "0.000000014", request: "0.0001", image: "0.04" },
				}),
			],
		},
	});
	assert.deepEqual(parsed[0].pricing, { prompt: 0.02, completion: 0.1, cacheRead: 0.014, request: 0.0001, image: 0.04 });
	const target = {
		model: "vendor/model",
		tier: "auto" as const,
		reasoning: false,
		routing: { max_price: { request: 0.001 } },
	};
	assert.equal(eligibleEndpoints(parsed, target).length, 1);
	const blocked = { ...target, routing: { max_price: { request: 0.00005 } } };
	assert.equal(eligibleEndpoints(parsed, blocked).length, 0);
});

test("parseEndpoints converts prices to per-million and reads percentile metrics", () => {
	const endpoints = parseEndpoints(PAYLOAD);
	assert.equal(endpoints.length, 6);
	const modal = endpoints.find((item: any) => item.tag === "modal/fast");
	assert.ok(modal);
	assert.deepEqual(modal.pricing, { prompt: 0.25, completion: 1, cacheRead: 0.005, request: 0, image: 0 });
	assert.equal(modal.latencyP50, 433);
	assert.equal(modal.latencyP90, 1077);
	assert.equal(modal.throughputP50, 357);
	assert.equal(modal.throughputP90, 357);
	assert.equal(modal.uptimeLast30m, 100);
	assert.equal(modal.serviceTier, "priority");
	assert.equal(modal.status, 0);
	assert.equal(modal.requestCount, null);
	const slow = endpoints.find((item: any) => item.tag === "slow/endpoint");
	assert.equal(slow.latencyP50, null);
	assert.equal(slow.latencyP90, null);
	assert.equal(slow.throughputP50, null);
	assert.equal(slow.throughputP90, null);
});

test("parseEndpoints reads the text generation request count and workload metrics", () => {
	const endpoints = parseEndpoints({
		data: {
			endpoints: [
				endpoint({
					tag: "stats/request",
					latency_last_30m: null,
					throughput_last_30m: null,
					perf_last_30m_by_workload: {
						text_generation: {
							latency: { p50: 320, p75: 360, p90: 400 },
							throughput: { p50: 210, p75: 230, p90: 260 },
							request_count: 12345,
						},
					},
				}),
				endpoint({ tag: "stats/none" }),
			],
		},
	});
	const stats = endpoints.find((item: any) => item.tag === "stats/request");
	assert.equal(stats.requestCount, 12345);
	assert.equal(stats.latencyP50, 320);
	assert.equal(stats.latencyPercentiles.p75, 360);
	assert.equal(stats.latencyP90, 400);
	assert.equal(stats.throughputP50, 210);
	assert.equal(stats.throughputPercentiles.p75, 230);
	assert.equal(stats.throughputP90, 260);
	const none = endpoints.find((item: any) => item.tag === "stats/none");
	assert.equal(none.requestCount, null);
});

test("resolveRouteTarget infers sort from the effective suffix when sort is unset", () => {
	const base = { routing: {}, localPresets: {} };
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter", id: "vendor/model" },
			normalizeConfig({ ...base, defaultSuffix: ":nitro" }),
		)?.routing.sort,
		"throughput",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter", id: "vendor/model" },
			normalizeConfig({ ...base, defaultSuffix: ":floor" }),
		)?.routing.sort,
		"price",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter", id: "vendor/model" },
			normalizeConfig({ ...base, modelSuffixes: { "vendor/model": ":free" } }),
		)?.routing.sort,
		"throughput",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter", id: "vendor/model" },
			normalizeConfig({ routing: { sort: "latency" }, defaultSuffix: ":nitro" }),
		)?.routing.sort,
		"latency",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter-presets", id: "@pi-preset/fast" },
			normalizeConfig({ localPresets: { fast: { model: "vendor/model", suffix: ":floor" } } }),
		)?.routing.sort,
		"price",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter-presets", id: "@pi-preset/free" },
			normalizeConfig({ localPresets: { free: { model: "vendor/model:free" } } }),
		)?.routing.sort,
		"throughput",
	);
	assert.equal(
		resolveRouteTarget(
			{ provider: "openrouter-presets", id: "@pi-preset/fast" },
			normalizeConfig({ localPresets: { fast: { model: "vendor/model", suffix: ":nitro", routing: { sort: "balanced" } } } }),
		)?.routing.sort,
		"balanced",
	);
});

test("resolveRouteTarget reads the local preset model, routing and tier", () => {
	const config = loadConfigSync();
	const target = resolveRouteTarget({ provider: "openrouter-presets", id: "@pi-preset/fast" }, config);
	assert.ok(target);
	assert.equal(target.model, "deepseek/deepseek-v4.1-flash-1214");
	assert.equal(target.tier, "ultrafast");
	assert.deepEqual(target.routing, {
		allow_fallbacks: true,
		sort: "throughput",
		max_price: { prompt: 0.3, completion: 1.5 },
	});
	assert.equal(resolveRouteTarget({ provider: "openrouter-presets", id: "@pi-preset/missing" }, config), undefined);
	assert.equal(resolveRouteTarget({ provider: "openrouter", id: "@preset/remote" }, config), undefined);
	assert.equal(resolveRouteTarget({ provider: "anthropic", id: "vendor/model" }, config), undefined);
	assert.equal(resolveRouteTarget({ provider: "openrouter", id: "vendor/model", reasoning: true }, config)?.reasoning, true);
	const regular = resolveRouteTarget({ provider: "openrouter", id: "vendor/model:nitro" }, config);
	assert.equal(regular?.model, "vendor/model");
});

test("tierAllows follows the OpenRouter tier pools", () => {
	const ultra = { serviceTier: "ultrafast" };
	for (const tier of ["ultrafast", "priority", "default", "flex"] as const) {
		const ep = parseEndpoints({ data: { endpoints: [endpoint({ service_tier: tier === "default" ? null : tier })] } })[0];
		assert.equal(tierAllows("ultrafast", ep), tier !== "flex", `ultrafast + ${tier}`);
		assert.equal(tierAllows("priority", ep), tier === "default" || tier === "priority", `priority + ${tier}`);
		assert.equal(tierAllows("auto", ep), tier === "default" || tier === "priority", `auto + ${tier}`);
		assert.equal(tierAllows("default", ep), tier === "default", `default + ${tier}`);
		assert.equal(tierAllows("flex", ep), tier === "flex", `flex + ${tier}`);
	}
	void ultra;
});

test("eligibleEndpoints applies max_price, tier, status, context and routing fields", () => {
	const config = loadConfigSync();
	const target = resolveRouteTarget({ provider: "openrouter-presets", id: "@pi-preset/fast" }, config)!;
	const endpoints = parseEndpoints(PAYLOAD);
	const eligible = eligibleEndpoints(endpoints, target, { promptTokens: 300000 });
	const tags = eligible.map((item: any) => item.tag).sort();
	assert.deepEqual(tags, ["digitalocean", "modal/fast"]);
	assert.equal(eligible.some((item: any) => item.tag === "relace/prime"), false, "degraded status is excluded");
	assert.equal(eligible.some((item: any) => item.tag === "fireworks/ultrafast"), false, "price cap excludes ultrafast");
	assert.equal(eligible.some((item: any) => item.tag === "fireworks/flex"), false, "tier excludes flex");
	assert.equal(eligible.some((item: any) => item.tag === "slow/endpoint"), false, "small context is excluded");

	const only = eligibleEndpoints(endpoints, { ...target, routing: { ...target.routing, only: ["modal"] } });
	assert.deepEqual(only.map((item: any) => item.tag), ["modal/fast"]);
	const ignored = eligibleEndpoints(endpoints, { ...target, routing: { ...target.routing, ignore: ["modal"] } });
	assert.equal(ignored.some((item: any) => item.tag === "modal/fast"), false);
	const quantized = eligibleEndpoints(endpoints, { ...target, routing: { ...target.routing, quantizations: ["fp4"] } }, { promptTokens: 0 });
	assert.deepEqual(quantized.map((item: any) => item.tag), ["slow/endpoint"]);
	const strict = eligibleEndpoints(endpoints, { ...target, routing: { ...target.routing, require_parameters: true } });
	assert.equal(strict.some((item: any) => item.tag === "slow/endpoint"), false);
	const toolsOnly = parseEndpoints({
		data: { endpoints: [endpoint({ tag: "tools/only", supported_parameters: ["tools"] })] },
	});
	assert.equal(
		eligibleEndpoints(toolsOnly, { ...target, reasoning: true, routing: { require_parameters: true } }).length,
		0,
	);
	assert.equal(
		eligibleEndpoints(toolsOnly, { ...target, reasoning: false, routing: { require_parameters: true } }).length,
		1,
	);
});

test("sortEndpoints orders by throughput, latency and price", () => {
	const endpoints = parseEndpoints(PAYLOAD).filter((item: any) => item.status >= 0);
	const byThroughput = sortEndpoints(endpoints, "throughput").map((item: any) => item.tag);
	assert.equal(byThroughput[0], "fireworks/ultrafast");
	assert.equal(byThroughput.at(-1), "slow/endpoint");
	const byLatency = sortEndpoints(endpoints, "latency").map((item: any) => item.tag);
	assert.equal(byLatency[0], "fireworks/ultrafast");
	assert.equal(byLatency.at(-1), "slow/endpoint");
	const byPrice = sortEndpoints(endpoints, "price").map((item: any) => item.tag);
	assert.equal(byPrice[0], "fireworks/flex");
	assert.equal(byPrice.at(-1), "fireworks/ultrafast");
});

test("sortEndpoints speed ranks by time to emit the token count", () => {
	const lowLatency = endpoint({
		tag: "low-latency/slow",
		latency_last_30m: { p50: 100, p90: 100 },
		throughput_last_30m: { p50: 50, p90: 50 },
	});
	const highThroughput = endpoint({
		tag: "high-throughput/slow-start",
		latency_last_30m: { p50: 1000, p90: 1000 },
		throughput_last_30m: { p50: 500, p90: 500 },
	});
	const missing = endpoint({ tag: "missing/metrics", latency_last_30m: null, throughput_last_30m: null });
	const endpoints = parseEndpoints({ data: { endpoints: [missing, highThroughput, lowLatency] } });
	assert.deepEqual(
		sortEndpoints(endpoints, "speed:10").map((item: any) => item.tag),
		["low-latency/slow", "high-throughput/slow-start", "missing/metrics"],
	);
	assert.deepEqual(
		sortEndpoints(endpoints, "speed:700").map((item: any) => item.tag),
		["high-throughput/slow-start", "low-latency/slow", "missing/metrics"],
	);
	assert.deepEqual(
		sortEndpoints(endpoints, "speed").map((item: any) => item.tag),
		["high-throughput/slow-start", "low-latency/slow", "missing/metrics"],
	);
});

test("sortEndpoints efficiency ranks by speed per unit of balanced price", () => {
	const cheapSlow = endpoint({
		tag: "cheap/slow",
		latency_last_30m: { p50: 1000, p90: 1000 },
		throughput_last_30m: { p50: 10, p90: 10 },
		pricing: { prompt: "0.00000001", completion: "0.00000002", input_cache_read: "0.000000001", request: "0" },
	});
	const expensiveFast = endpoint({
		tag: "fast/expensive",
		latency_last_30m: { p50: 100, p90: 100 },
		throughput_last_30m: { p50: 1000, p90: 1000 },
		pricing: { prompt: "0.000001", completion: "0.000002", input_cache_read: "0.0000001", request: "0" },
	});
	const free = endpoint({
		tag: "free/endpoint",
		latency_last_30m: { p50: 2000, p90: 2000 },
		throughput_last_30m: { p50: 10, p90: 10 },
		pricing: { prompt: "0", completion: "0", input_cache_read: "0", request: "0" },
	});
	const missing = endpoint({ tag: "missing/metrics", latency_last_30m: null, throughput_last_30m: null });
	const endpoints = parseEndpoints({ data: { endpoints: [missing, expensiveFast, cheapSlow, free] } });
	assert.deepEqual(
		sortEndpoints(endpoints, "efficiency:700").map((item: any) => item.tag),
		["free/endpoint", "cheap/slow", "fast/expensive", "missing/metrics"],
	);
	assert.equal(sortEndpoints(endpoints, "speed:700")[0].tag, "fast/expensive");
});

test("sortEndpoints uses P75 by default and honors metric_percentile", () => {
	const p75Fast = endpoint({
		tag: "p75-fast",
		latency_last_30m: { p50: 100, p75: 100, p90: 2000 },
		throughput_last_30m: { p50: 1000, p75: 1000, p90: 10 },
	});
	const p90Fast = endpoint({
		tag: "p90-fast",
		latency_last_30m: { p50: 500, p75: 500, p90: 200 },
		throughput_last_30m: { p50: 100, p75: 100, p90: 1000 },
	});
	const endpoints = parseEndpoints({ data: { endpoints: [p75Fast, p90Fast] } });
	assert.equal(sortEndpoints(endpoints, "latency")[0].tag, "p75-fast");
	assert.equal(sortEndpoints(endpoints, "throughput")[0].tag, "p75-fast");
	assert.equal(sortEndpoints(endpoints, "speed:700")[0].tag, "p75-fast");
	assert.equal(sortEndpoints(endpoints, "efficiency:700")[0].tag, "p75-fast");
	assert.equal(sortEndpoints(endpoints, "balanced")[0].tag, "p75-fast");
	assert.equal(sortEndpoints(endpoints, { sort: "latency", metric_percentile: "p90" })[0].tag, "p90-fast");
	assert.equal(sortEndpoints(endpoints, { sort: "throughput", metric_percentile: "p90" })[0].tag, "p90-fast");
	assert.equal(sortEndpoints(endpoints, { sort: "speed:700", metric_percentile: "p90" })[0].tag, "p90-fast");
	assert.equal(sortEndpoints(endpoints, { sort: "efficiency:700", metric_percentile: "p90" })[0].tag, "p90-fast");
	assert.equal(sortEndpoints(endpoints, { sort: "balanced", metric_percentile: "p90" })[0].tag, "p90-fast");
});

test("sortEndpoints speedy-efficiency blends speed and efficiency", () => {
	const fastExpensive = endpoint({
		tag: "fast/expensive",
		latency_last_30m: { p50: 100, p90: 100 },
		throughput_last_30m: { p50: 1000, p90: 1000 },
		pricing: { prompt: "0", completion: "0.00001", input_cache_read: "0", request: "0" },
	});
	const cheapSlow = endpoint({
		tag: "cheap/slow",
		latency_last_30m: { p50: 2000, p90: 2000 },
		throughput_last_30m: { p50: 10, p90: 10 },
		pricing: { prompt: "0", completion: "0.00000001", input_cache_read: "0", request: "0" },
	});
	const balanced = endpoint({
		tag: "balanced/endpoint",
		latency_last_30m: { p50: 300, p90: 300 },
		throughput_last_30m: { p50: 200, p90: 200 },
		pricing: { prompt: "0", completion: "0.000001", input_cache_read: "0", request: "0" },
	});
	const missing = endpoint({ tag: "missing/metrics", latency_last_30m: null, throughput_last_30m: null });
	const endpoints = parseEndpoints({ data: { endpoints: [missing, cheapSlow, fastExpensive, balanced] } });
	assert.deepEqual(
		sortEndpoints(endpoints, "speedy-efficiency:700").map((item: any) => item.tag),
		["balanced/endpoint", "fast/expensive", "cheap/slow", "missing/metrics"],
	);
	assert.deepEqual(
		sortEndpoints(endpoints, "speedy-efficiency:700:0.5").map((item: any) => item.tag),
		sortEndpoints(endpoints, "speedy-efficiency:700").map((item: any) => item.tag),
	);
	assert.deepEqual(
		sortEndpoints(endpoints, "speedy-efficiency:700:1").map((item: any) => item.tag),
		sortEndpoints(endpoints, "speed:700").map((item: any) => item.tag),
	);
	assert.deepEqual(
		sortEndpoints(endpoints, "speedy-efficiency:700:0").map((item: any) => item.tag),
		sortEndpoints(endpoints, "efficiency:700").map((item: any) => item.tag),
	);
	assert.equal(sortEndpoints(endpoints, "speed:700")[0].tag, "fast/expensive");
	assert.equal(sortEndpoints(endpoints, "efficiency:700")[0].tag, "cheap/slow");
});

test("sortEndpoints balanced ranks endpoints by the arithmetic routing score", () => {
	const cheapSlow = endpoint({
		tag: "cheap/slow",
		pricing: { prompt: "0.00000001", completion: "0.00000002", input_cache_read: "0.000000001", request: "0" },
		latency_last_30m: { p50: 1000, p90: 1000 },
		throughput_last_30m: { p50: 10, p90: 10 },
	});
	const fastExpensive = endpoint({
		tag: "fast/expensive",
		pricing: { prompt: "0.0000005", completion: "0.000001", input_cache_read: "0.0000001", request: "0" },
		latency_last_30m: { p50: 100, p90: 100 },
		throughput_last_30m: { p50: 1000, p90: 1000 },
	});
	const missingMetrics = endpoint({ tag: "missing/metrics", latency_last_30m: null, throughput_last_30m: null });
	const sorted = sortEndpoints(
		parseEndpoints({ data: { endpoints: [cheapSlow, fastExpensive, missingMetrics] } }),
		"balanced",
	).map((item: any) => item.tag);
	assert.deepEqual(sorted, ["fast/expensive", "cheap/slow", "missing/metrics"]);
});

test("sortEndpoints balanced prefers endpoints with more requests and penalizes missing requests", () => {
	const base = {
		service_tier: null,
		latency_last_30m: { p50: 400, p90: 400 },
		throughput_last_30m: { p50: 200, p90: 200 },
		pricing: { prompt: "0.0000001", completion: "0.0000004", input_cache_read: "0.00000002", request: "0" },
	};
	const busy = endpoint({ ...base, tag: "busy/endpoint", perf_last_30m_by_workload: { text_generation: { request_count: 1000 } } });
	const quiet = endpoint({ ...base, tag: "quiet/endpoint", perf_last_30m_by_workload: { text_generation: { request_count: 10 } } });
	const missing = endpoint({ ...base, tag: "missing/endpoint" });
	const sorted = sortEndpoints(
		parseEndpoints({ data: { endpoints: [missing, quiet, busy] } }),
		"balanced",
	).map((item: any) => item.tag);
	assert.equal(sorted[0], "busy/endpoint");
	assert.equal(sorted.at(-1), "quiet/endpoint");
});

test("sortEndpoints balanced ignores the priority service tier", () => {
	const base = {
		latency_last_30m: { p50: 400, p90: 400 },
		throughput_last_30m: { p50: 200, p90: 200 },
		pricing: { prompt: "0.0000001", completion: "0.0000004", input_cache_read: "0.00000002", request: "0" },
	};
	const priority = endpoint({ ...base, tag: "a/priority", service_tier: "priority" });
	const standard = endpoint({ ...base, tag: "b/default", service_tier: null });
	const sorted = sortEndpoints(
		parseEndpoints({ data: { endpoints: [standard, priority] } }),
		"balanced",
	).map((item: any) => item.tag);
	assert.deepEqual(sorted, ["a/priority", "b/default"]);
});

test("sortEndpoints keeps the endpoint order when sort is unset", () => {
	const endpoints = parseEndpoints(PAYLOAD);
	assert.deepEqual(
		sortEndpoints(endpoints, {}).map((item: any) => item.tag),
		endpoints.map((item: any) => item.tag),
	);
	const ordered = sortEndpoints(endpoints, { order: ["slow/endpoint", "digitalocean"] }).map(
		(item: any) => item.tag,
	);
	assert.equal(ordered[0], "slow/endpoint");
	assert.equal(ordered[1], "digitalocean");
	assert.equal(ordered[2], "modal/fast");
});

test("sortEndpoints honors configured order, performance thresholds and slow endpoints move last", () => {
	const endpoints = parseEndpoints(PAYLOAD).filter((item: any) => item.status >= 0);
	const ordered = sortEndpoints(endpoints, { sort: "throughput", order: ["fireworks/flex", "digitalocean"] }).map(
		(item: any) => item.tag,
	);
	assert.equal(ordered[0], "fireworks/flex");
	assert.equal(ordered[1], "digitalocean");
	assert.equal(ordered.at(-1), "slow/endpoint");
	const preferred = sortEndpoints(endpoints, {
		sort: "throughput",
		preferred_min_throughput: { p50: 320 },
		preferred_max_latency: { p50: 0.45 },
	}).map((item: any) => item.tag);
	assert.equal(preferred[0], "fireworks/ultrafast");
	assert.ok(preferred.indexOf("fireworks/ultrafast") < preferred.indexOf("digitalocean"));
	assert.equal(preferred.at(-1), "slow/endpoint");
	const preferredLatency = sortEndpoints(endpoints, {
		sort: "throughput",
		preferred_max_latency: { p50: 0.433 },
	}).map((item: any) => item.tag);
	assert.equal(preferredLatency[0], "fireworks/ultrafast");
	const noEndpointMeets = sortEndpoints(endpoints, {
		sort: "throughput",
		preferred_min_throughput: 100000,
	}).map((item: any) => item.tag);
	assert.equal(noEndpointMeets[0], "fireworks/ultrafast");
	assert.equal(noEndpointMeets.length, endpoints.length);
});

test("session model change clears a pin for another model and keeps a pin for the same target", async () => {
	stubFetch(PAYLOAD);
	const branch = [
		{
			type: "custom",
			customType: StickyEntryType,
			data: {
				generation: 1,
				route: {
					slug: "modal/fast",
					model: "deepseek/deepseek-v4.1-flash-1214",
					preset: "fast",
					tier: "ultrafast",
				},
			},
		},
	];
	const harness = await loadExtension(branch);
	const hook = harness.handlers.get("model_select")?.[0];
	assert.ok(hook);
	await hook({ model: { provider: "openrouter", id: "vendor/other" } }, harness.ctx);
	assert.deepEqual(harness.appended.at(-1), { customType: StickyEntryType, data: { generation: 2 } });
	assert.equal(readStickyState(branch).route, undefined);
	assert.ok(harness.notifications.some((entry) => /was cleared/.test(entry.text)));

	const keepBranch = [
		{
			type: "custom",
			customType: StickyEntryType,
			data: {
				generation: 1,
				route: {
					slug: "modal/fast",
					model: "deepseek/deepseek-v4.1-flash-1214",
					preset: "fast",
					tier: "ultrafast",
				},
			},
		},
	];
	const keepHarness = await loadExtension(keepBranch);
	const keepHook = keepHarness.handlers.get("model_select")?.[0];
	assert.ok(keepHook);
	assert.equal(
		(await keepHook({ model: { provider: "openrouter-presets", id: "@pi-preset/fast" } }, keepHarness.ctx)) ?? undefined,
		undefined,
	);
	assert.equal(keepHarness.appended.length, 0);
});

test("session model change reroutes a pin when the preset or effective tier changes", async () => {
	stubFetch(PAYLOAD);
	const branch = [
		{
			type: "custom",
			customType: StickyEntryType,
			data: {
				generation: 1,
				route: {
					slug: "modal/fast",
					model: "deepseek/deepseek-v4.1-flash-1214",
					preset: "ultrafast",
					tier: "ultrafast",
				},
			},
		},
	];
	const harness = await loadExtension(branch, {
		localPresets: {
			ultrafast: { model: "deepseek/deepseek-v4.1-flash-1214", serviceTier: "ultrafast", routing: { sort: "throughput" } },
			fast: { model: "deepseek/deepseek-v4.1-flash-1214", serviceTier: "auto", routing: { sort: "throughput" } },
		},
	});
	const hook = harness.handlers.get("model_select")?.[0];
	assert.ok(hook);
	await hook({ model: { provider: "openrouter-presets", id: "@pi-preset/fast" } }, harness.ctx);
	const sticky = harness.appended.filter((entry) => entry.customType === StickyEntryType);
	assert.equal(sticky.length, 1);
	assert.equal((sticky[0].data as any).route.preset, "fast");
	assert.equal((sticky[0].data as any).route.tier, "auto");
	assert.ok(harness.notifications.some((entry) => /preset changed/.test(entry.text)));
	assert.ok(harness.notifications.some((entry) => /rerouted to/.test(entry.text)));
	writeSettings({
		localPresets: {
			fast: {
				model: "deepseek/deepseek-v4.1-flash-1214",
				suffix: ":nitro",
				serviceTier: "ultrafast",
				routing: { allow_fallbacks: true, sort: "throughput", max_price: { prompt: 0.3, completion: 1.5 } },
			},
		},
	});
});

test("rerouteOptions uses balanced only when the manual fallback is requested", () => {
	const config = normalizeConfig({});
	const target = resolveRouteTarget({ provider: "openrouter", id: "deepseek/deepseek-v4.1-flash-1214" }, config)!;
	const endpoints = parseEndpoints({ data: { endpoints: [...PAYLOAD.data.endpoints].reverse() } });
	const plain = rerouteOptions(endpoints, target, { promptTokens: 300000 });
	assert.equal(plain[0].value, "digitalocean");
	const balanced = rerouteOptions(endpoints, target, { promptTokens: 300000, balancedFallback: true });
	assert.equal(balanced[0].value, "modal/fast");
});

test("rerouteOptions returns at most 10 rows with metrics in the detail", () => {
	const config = loadConfigSync();
	const target = resolveRouteTarget({ provider: "openrouter-presets", id: "@pi-preset/fast" }, config)!;
	const many = Array.from({ length: 14 }, (_, index) =>
		endpoint({
			provider_name: `Provider ${index}`,
			tag: `p${index}/fast`,
			throughput_last_30m: { p50: 300 + index, p90: 300 + index },
		}),
	);
	const options = rerouteOptions(parseEndpoints({ data: { endpoints: many } }), target);
	assert.equal(options.length, 10);
	assert.equal(options[0].value, "p13/fast");
	assert.match(options[0].label, /Provider 13/);
	assert.match(options[0].detail, /in \$0\.25\/M · out \$1\/M · cache \$0\.005\/M · 1077ms · 313 t\/s · up 100%/);
	assert.equal(formatPrice(0), "$0");
	assert.match(describeEndpoint(parseEndpoints(PAYLOAD)[5]), /n\/a/);
	assert.match(describeEndpoint(parseEndpoints(PAYLOAD)[0], "p50"), /433ms · 357 t\/s/);
});

async function loadExtension(branch: any[], settings?: unknown) {
	if (settings !== undefined) writeSettings(settings);
	const handlers = new Map<string, ((event: any, ctx: any) => Promise<any> | any)[]>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> | void }>();
	const appended: { customType: string; data: unknown }[] = [];
	const notifications: { text: string; level: string }[] = [];
	const sessionManager = {
		getSessionId: () => "session-abc",
		getBranch: () => branch,
	};
	const selections: string[] = [];
	const ctx: any = {
		mode: "rpc",
		hasUI: true,
		sessionManager,
		model: { provider: "openrouter-presets", id: "@pi-preset/fast" },
		modelRegistry: {
			getApiKeyForProvider: async () => "test-key",
			refresh: async () => ({ errors: new Map() }),
			find: () => undefined,
		},
		getContextUsage: () => ({ tokens: 300000, contextWindow: 1048576, percent: 28.6 }),
		ui: {
			notify: (text: string, level: string) => {
				notifications.push({ text, level });
			},
			select: async (_title: string, options: string[]) => {
				const next = selections.shift();
				return next !== undefined ? next : options[0];
			},
		},
	};
	const pi = {
		registerTool: () => {},
		registerProvider: () => {},
		registerVirtualModel: () => {},
		unregisterVirtualModel: () => {},
		on: (event: string, handler: (event: any, ctx: any) => Promise<any> | any) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> | void }) => {
			commands.set(name, options);
		},
		appendEntry: (customType: string, data: unknown) => {
			branch.push({ type: "custom", customType, data, id: `entry-${branch.length}` });
			appended.push({ customType, data });
		},
		setModel: async () => true,
	};
	const { default: extension } = await import("../extensions/openrouter-tools/index.ts");
	extension(pi as never);
	return { handlers, commands, ctx, appended, notifications, selections };
}

function stubFetch(payload: unknown) {
	globalThis.fetch = (async () =>
		new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
}

test("/reroute lists eligible endpoints and pins the selection with a new key", async () => {
	stubFetch(PAYLOAD);
	const branch: any[] = [];
	const harness = await loadExtension(branch);
	const command = harness.commands.get("reroute");
	assert.ok(command, "the extension registers a reroute command");
	await command.handler("", harness.ctx);
	assert.equal(harness.appended.length, 1);
	const entry = harness.appended[0];
	assert.equal(entry.customType, StickyEntryType);
	assert.deepEqual(entry.data, {
		generation: 1,
		route: {
			slug: "modal/fast",
			model: "deepseek/deepseek-v4.1-flash-1214",
			provider: "Modal",
			preset: "fast",
			tier: "ultrafast",
		},
	});
	assert.match(harness.notifications.at(-1)?.text ?? "", /Modal/);
});

test("before_provider_request pins the routed provider order for the matching model", async () => {
	stubFetch(PAYLOAD);
	const harness = await loadExtension([
		{
			type: "custom",
			customType: StickyEntryType,
			data: { generation: 1, route: { slug: "modal/fast", model: "deepseek/deepseek-v4.1-flash-1214" } },
		},
	]);
	const hook = harness.handlers.get("before_provider_request")?.[0];
	assert.ok(hook);
	const result = await hook(
		{ type: "before_provider_request", payload: { model: "@pi-preset/fast", provider: { allow_fallbacks: true, sort: "throughput" } } },
		harness.ctx,
	);
	assert.equal(result.model, "deepseek/deepseek-v4.1-flash-1214:nitro");
	assert.deepEqual(result.provider, { allow_fallbacks: true, sort: "throughput", only: ["modal/fast"] });
	const other = await hook(
		{ type: "before_provider_request", payload: { model: "@pi-preset/other" } },
		{ ...harness.ctx, model: { provider: "openrouter-presets", id: "@pi-preset/other" } },
	);
	assert.equal(other?.provider?.only, undefined);
});

test("route state matches model suffixes and ignores another model", () => {
	const route = { slug: "modal/fast", model: "deepseek/deepseek-v4.1-flash-1214" };
	assert.equal(routeSlugForPayload(route, "deepseek/deepseek-v4.1-flash-1214:nitro"), "modal/fast");
	assert.equal(routeSlugForPayload(route, "vendor/other:nitro"), undefined);
	assert.equal(
		routeSlugForPayload({ slug: "x", model: "vendor/model:free" }, "vendor/model:free:nitro"),
		"x",
	);
	assert.equal(routeSlugForPayload({ slug: "x", model: "vendor/model:free" }, "vendor/model"), undefined);
	assert.equal(routeSlugForPayload({ slug: "x", model: "vendor/model" }, "vendor/model:free"), "x");
	assert.deepEqual(readStickyState([{ type: "custom", customType: StickyEntryType, data: { generation: 2 } }]), { generation: 2 });
});

test("/unstick reroutes to the top option when autoReroute is true", async () => {
	stubFetch(PAYLOAD);
	const branch: any[] = [];
	const harness = await loadExtension(branch);
	const command = harness.commands.get("unstick");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended[0], {
		customType: StickyEntryType,
		data: {
			generation: 1,
			route: {
				slug: "modal/fast",
				model: "deepseek/deepseek-v4.1-flash-1214",
				provider: "Modal",
				preset: "fast",
				tier: "ultrafast",
			},
		},
	});
	assert.match(harness.notifications.at(-1)?.text ?? "", /rerouted to Modal/);
});

test("/unstick rotates only the key and clears the route when autoReroute is false", async () => {
	writeSettings({ autoReroute: false });
	stubFetch(PAYLOAD);
	const harness = await loadExtension([
		{
			type: "custom",
			customType: StickyEntryType,
			data: { generation: 1, route: { slug: "modal/fast", model: "deepseek/deepseek-v4.1-flash-1214" } },
		},
	]);
	const command = harness.commands.get("unstick");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 2 } }]);
	assert.equal(readStickyState(harness.ctx.sessionManager.getBranch()).route, undefined);
});

test("session_start auto reroute pins only when a sort is configured or implied", async () => {
	stubFetch(PAYLOAD);
	const noSort = await loadExtension([], {
		localPresets: { fast: { model: "deepseek/deepseek-v4.1-flash-1214" } },
	});
	await noSort.handlers.get("session_start")?.[0]({}, noSort.ctx);
	assert.equal(noSort.appended.filter((entry) => entry.customType === StickyEntryType).length, 0);

	const oldPinBranch: any[] = [
		{
			type: "custom",
			id: "sticky-old",
			customType: StickyEntryType,
			data: { generation: 2, route: { slug: "modal/fast", model: "deepseek/deepseek-v4.1-flash-1214" } },
		},
	];
	const cleared = await loadExtension(oldPinBranch, {
		localPresets: { fast: { model: "deepseek/deepseek-v4.1-flash-1214" } },
	});
	await cleared.handlers.get("session_start")?.[0]({}, cleared.ctx);
	assert.deepEqual(cleared.appended.filter((entry) => entry.customType === StickyEntryType), [
		{ customType: StickyEntryType, data: { generation: 3 } },
	]);

	const impliedSuffix = await loadExtension([], {
		localPresets: { fast: { model: "deepseek/deepseek-v4.1-flash-1214", suffix: ":floor" } },
	});
	await impliedSuffix.handlers.get("session_start")?.[0]({}, impliedSuffix.ctx);
	const impliedSticky = impliedSuffix.appended.filter((entry) => entry.customType === StickyEntryType);
	assert.equal(impliedSticky.length, 1);
	assert.equal((impliedSticky[0].data as any).route.slug, "modal/fast");

	const explicitBalanced = await loadExtension([], {
		localPresets: {
			fast: { model: "deepseek/deepseek-v4.1-flash-1214", routing: { sort: "balanced" } },
		},
	});
	await explicitBalanced.handlers.get("session_start")?.[0]({}, explicitBalanced.ctx);
	const balancedSticky = explicitBalanced.appended.filter((entry) => entry.customType === StickyEntryType);
	assert.equal(balancedSticky.length, 1);
	assert.equal((balancedSticky[0].data as any).route.slug, "modal/fast");

	const disabled = await loadExtension([], {
		autoReroute: false,
		localPresets: { fast: { model: "deepseek/deepseek-v4.1-flash-1214", suffix: ":nitro" } },
	});
	await disabled.handlers.get("session_start")?.[0]({}, disabled.ctx);
	assert.equal(disabled.appended.filter((entry) => entry.customType === StickyEntryType).length, 0);
	writeSettings({
		localPresets: {
			fast: {
				model: "deepseek/deepseek-v4.1-flash-1214",
				suffix: ":nitro",
				serviceTier: "ultrafast",
				routing: { allow_fallbacks: true, sort: "throughput", max_price: { prompt: 0.3, completion: 1.5 } },
			},
		},
	});
});

test("/reroute falls back to balanced when no sort is configured or implied", async () => {
	stubFetch({ data: { endpoints: [...PAYLOAD.data.endpoints].reverse() } });
	const harness = await loadExtension([], {});
	useDirectModel(harness.ctx);
	const command = harness.commands.get("reroute");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended[0], {
		customType: StickyEntryType,
		data: {
			generation: 1,
			route: { slug: "modal/fast", model: MODEL, provider: "Modal", tier: "auto" },
		},
	});
});

test("/unstick rotates only when no sort can be inferred", async () => {
	stubFetch(PAYLOAD);
	const harness = await loadExtension([], {
		localPresets: { fast: { model: "deepseek/deepseek-v4.1-flash-1214" } },
	});
	const command = harness.commands.get("unstick");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 1 } }]);
	assert.ok(harness.notifications.some((entry) => /sticky key rotated to -u1/.test(entry.text)));
});

test("/unstick pins with an explicit balanced sort", async () => {
	stubFetch(PAYLOAD);
	const harness = await loadExtension([], {
		localPresets: {
			fast: { model: "deepseek/deepseek-v4.1-flash-1214", routing: { sort: "balanced" } },
		},
	});
	const command = harness.commands.get("unstick");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended[0], {
		customType: StickyEntryType,
		data: {
			generation: 1,
			route: { slug: "modal/fast", model: MODEL, provider: "Modal", preset: "fast", tier: "auto" },
		},
	});
});

const MODEL = "deepseek/deepseek-v4.1-flash-1214";
const NO_ALLOWED_ERROR =
	'[not-enough-retry] provider returned error: 404: {"message":"No allowed providers are available for the selected model. Providers serving deepseek/deepseek-v4.1-flash-20261214: modal, but your request\'s provider.only preference permits only: crusoe/fp8.","code":404}';

function useDirectModel(ctx: any): void {
	ctx.model = { provider: "openrouter", id: MODEL };
}

function pinBranch(): any[] {
	return [
		{
			type: "custom",
			id: "sticky-1",
			customType: StickyEntryType,
			data: { generation: 1, route: { slug: "modal/fast", model: MODEL, provider: "Modal" } },
		},
	];
}

test("saving /openrouter settings reroutes an ineligible route pin", async () => {
	stubFetch(PAYLOAD);
	const branch = pinBranch();
	const harness = await loadExtension(branch, { serviceTier: "auto", routing: { sort: "throughput" } });
	useDirectModel(harness.ctx);
	harness.selections.push("Service tier: auto", "flex", "Done");
	const command = harness.commands.get("openrouter");
	assert.ok(command);
	await command.handler("", harness.ctx);
	const sticky = harness.appended.filter((entry) => entry.customType === StickyEntryType);
	assert.equal(sticky.length, 1);
	assert.deepEqual(sticky[0].data, {
		generation: 2,
		route: { slug: "fireworks/flex", model: MODEL, provider: "Fireworks", tier: "flex" },
	});
	assert.ok(harness.notifications.some((entry) => /modal\/fast is not eligible/.test(entry.text)));
});

test("saving /openrouter settings clears an ineligible pin when no sort is inferred", async () => {
	stubFetch(PAYLOAD);
	const branch = pinBranch();
	const harness = await loadExtension(branch, { serviceTier: "auto" });
	useDirectModel(harness.ctx);
	harness.selections.push("Service tier: auto", "flex", "Done");
	const command = harness.commands.get("openrouter");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended.filter((entry) => entry.customType === StickyEntryType), [
		{ customType: StickyEntryType, data: { generation: 2 } },
	]);
});

test("saving /openrouter settings keeps a still-eligible route pin", async () => {
	stubFetch(PAYLOAD);
	const branch = pinBranch();
	const harness = await loadExtension(branch, { serviceTier: "auto" });
	useDirectModel(harness.ctx);
	harness.selections.push("Service tier: auto", "ultrafast", "Done");
	const command = harness.commands.get("openrouter");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.equal(harness.appended.filter((entry) => entry.customType === StickyEntryType).length, 0);
	assert.equal(harness.notifications.some((entry) => /not eligible/.test(entry.text)), false);
});

test("turn_end auto-unsticks on a no-allowed-providers error and before_settle continues", async () => {
	stubFetch(PAYLOAD);
	const errorMessage = { role: "assistant", content: [], stopReason: "error", errorMessage: NO_ALLOWED_ERROR };
	const branch = [
		...pinBranch(),
		{ type: "message", id: "user-1", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
		{ type: "message", id: "err-1", message: errorMessage },
	];
	const harness = await loadExtension(branch, { serviceTier: "flex", routing: { sort: "balanced" } });
	useDirectModel(harness.ctx);
	const turnEnd = harness.handlers.get("turn_end")?.[0];
	assert.ok(turnEnd);
	await turnEnd({ type: "turn_end", message: errorMessage, messageEntryId: "err-1", toolResults: [] }, harness.ctx);
	const sticky = harness.appended.filter((entry) => entry.customType === StickyEntryType);
	assert.equal(sticky.length, 1);
	assert.deepEqual(sticky[0].data, {
		generation: 2,
		route: { slug: "fireworks/flex", model: MODEL, provider: "Fireworks", tier: "flex" },
	});
	assert.ok(harness.notifications.some((entry) => /automatic \/unstick/.test(entry.text)));
	const beforeSettle = harness.handlers.get("agent_before_settle")?.[0];
	assert.ok(beforeSettle);
	const result = await beforeSettle(
		{ type: "agent_before_settle", outcome: "error", entries: [], continue: false },
		harness.ctx,
	);
	assert.deepEqual(result, {
		entries: [{ type: "context_edit", targetId: "err-1", replacement: null }],
		continue: true,
	});
});

test("turn_end auto-unstick rotates only when no sort can be inferred", async () => {
	const errorMessage = { role: "assistant", content: [], stopReason: "error", errorMessage: NO_ALLOWED_ERROR };
	const branch = [
		...pinBranch(),
		{ type: "message", id: "user-1", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
		{ type: "message", id: "err-1", message: errorMessage },
	];
	const harness = await loadExtension(branch, { serviceTier: "flex" });
	useDirectModel(harness.ctx);
	const turnEnd = harness.handlers.get("turn_end")?.[0];
	assert.ok(turnEnd);
	await turnEnd({ type: "turn_end", message: errorMessage, messageEntryId: "err-1", toolResults: [] }, harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 2 } }]);
});

test("turn_end auto-unstick rotates only when autoReroute is off", async () => {
	const errorMessage = { role: "assistant", content: [], stopReason: "error", errorMessage: NO_ALLOWED_ERROR };
	const branch = [
		...pinBranch(),
		{ type: "message", id: "user-1", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
		{ type: "message", id: "err-1", message: errorMessage },
	];
	const harness = await loadExtension(branch, { autoReroute: false });
	useDirectModel(harness.ctx);
	const turnEnd = harness.handlers.get("turn_end")?.[0];
	assert.ok(turnEnd);
	await turnEnd({ type: "turn_end", message: errorMessage, messageEntryId: "err-1", toolResults: [] }, harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 2 } }]);
	assert.ok(harness.notifications.some((entry) => /sticky key rotated to -u2/.test(entry.text)));
});

test("turn_end ignores other provider errors", async () => {
	const errorMessage = {
		role: "assistant",
		content: [],
		stopReason: "error",
		errorMessage: "404: model not found",
	};
	const branch = [
		...pinBranch(),
		{ type: "message", id: "err-1", message: errorMessage },
	];
	const harness = await loadExtension(branch, { autoReroute: false });
	useDirectModel(harness.ctx);
	const turnEnd = harness.handlers.get("turn_end")?.[0];
	assert.ok(turnEnd);
	await turnEnd({ type: "turn_end", message: errorMessage, messageEntryId: "err-1", toolResults: [] }, harness.ctx);
	assert.equal(harness.appended.length, 0);
	const beforeSettle = harness.handlers.get("agent_before_settle")?.[0];
	assert.ok(beforeSettle);
	const result = await beforeSettle(
		{ type: "agent_before_settle", outcome: "error", entries: [], continue: false },
		harness.ctx,
	);
	assert.equal(result, undefined);
});

test("turn_end limits automatic unsticks to three per turn", async () => {
	const branch = pinBranch();
	const harness = await loadExtension(branch, { autoReroute: false });
	useDirectModel(harness.ctx);
	const turnEnd = harness.handlers.get("turn_end")?.[0];
	assert.ok(turnEnd);
	for (let attempt = 1; attempt <= 4; attempt++) {
		const errorMessage = {
			role: "assistant",
			content: [],
			stopReason: "error",
			errorMessage: NO_ALLOWED_ERROR,
		};
		const id = `err-${attempt}`;
		branch.push({ type: "message", id, message: errorMessage });
		await turnEnd({ type: "turn_end", message: errorMessage, messageEntryId: id, toolResults: [] }, harness.ctx);
	}
	assert.equal(harness.appended.filter((entry) => entry.customType === StickyEntryType).length, 3);
});
