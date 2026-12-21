/**
 * Reroute candidates: read the OpenRouter endpoints list for one model,
 * filter it with the active routing settings, and sort it for the picker.
 */
import {
	DEFAULT_METRIC_PERCENTILE,
	LOCAL_PRESET_PREFIX,
	LOCAL_PRESET_PROVIDER,
	PROVIDER,
	localPresetRouting,
	localPresetTier,
	normalizeSuffix,
	parseLocalSort,
	routingFor,
	serviceTierFor,
	stripRoutingSuffixes,
	suffixFor,
	type LatencyPercentiles,
	type MetricPercentile,
	type RoutingConfig,
	type ServiceTier,
} from "./config.js";

export interface Percentiles {
	p50: number | null;
	p75: number | null;
	p90: number | null;
	p99: number | null;
}

export interface EndpointPricing {
	prompt: number;
	completion: number;
	cacheRead: number;
	request: number;
	image: number;
}

export interface EndpointInfo {
	providerName: string;
	tag: string;
	serviceTier: string | null;
	status: number;
	uptimeLast30m: number | null;
	latencyP50: number | null;
	latencyP90: number | null;
	throughputP50: number | null;
	throughputP90: number | null;
	requestCount: number | null;
	latencyPercentiles: Percentiles;
	throughputPercentiles: Percentiles;
	contextLength: number;
	maxCompletionTokens: number | null;
	quantization: string | null;
	supportedParameters: string[];
	pricing: EndpointPricing;
}

export interface RouteTarget {
	model: string;
	routing: RoutingConfig;
	tier: ServiceTier;
	reasoning: boolean;
	preset?: string;
}

export interface RerouteOption {
	value: string;
	label: string;
	detail: string;
	endpoint: EndpointInfo;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
	if (typeof value === "string" && value.trim() !== "") {
		const parsed = Number(value);
		return Number.isFinite(parsed) ? parsed : undefined;
	}
	return undefined;
}

function nullableNumber(value: unknown): number | null {
	const parsed = toNumber(value);
	return parsed === undefined ? null : parsed;
}

/** Dollars per token as a string (or number) to dollars per million tokens. */
function perMillion(value: unknown): number {
	const amount = toNumber(value);
	if (amount === undefined || amount < 0) return 0;
	return Number((amount * 1_000_000).toFixed(6));
}

function parsePercentiles(value: unknown): Percentiles {
	const raw = isRecord(value) ? value : {};
	return {
		p50: nullableNumber(raw.p50),
		p75: nullableNumber(raw.p75),
		p90: nullableNumber(raw.p90),
		p99: nullableNumber(raw.p99),
	};
}

/** Parse the `GET /models/{id}/endpoints` payload into endpoint rows. */
export function parseEndpoints(payload: unknown): EndpointInfo[] {
	if (!isRecord(payload) || !isRecord(payload.data) || !Array.isArray(payload.data.endpoints)) return [];
	const result: EndpointInfo[] = [];
	for (const raw of payload.data.endpoints) {
		if (!isRecord(raw)) continue;
		const tag = typeof raw.tag === "string" ? raw.tag.trim() : "";
		if (!tag) continue;
		const pricing = isRecord(raw.pricing) ? raw.pricing : {};
		const parameters = Array.isArray(raw.supported_parameters)
			? raw.supported_parameters.filter((item): item is string => typeof item === "string")
			: [];
		const workload = isRecord(raw.perf_last_30m_by_workload) && isRecord(raw.perf_last_30m_by_workload.text_generation)
			? raw.perf_last_30m_by_workload.text_generation
			: {};
		const latency = parsePercentiles(raw.latency_last_30m ?? workload.latency);
		const throughput = parsePercentiles(raw.throughput_last_30m ?? workload.throughput);
		result.push({
			providerName: typeof raw.provider_name === "string" && raw.provider_name.trim() ? raw.provider_name : tag,
			tag,
			serviceTier: typeof raw.service_tier === "string" ? raw.service_tier.trim().toLowerCase() : null,
			status: nullableNumber(raw.status) ?? 0,
			uptimeLast30m: nullableNumber(raw.uptime_last_30m),
			latencyP50: latency.p50,
			latencyP90: latency.p90,
			throughputP50: throughput.p50,
			throughputP90: throughput.p90,
			requestCount: nullableNumber(workload.request_count),
			latencyPercentiles: latency,
			throughputPercentiles: throughput,
			contextLength: nullableNumber(raw.context_length) ?? 0,
			maxCompletionTokens: nullableNumber(raw.max_completion_tokens),
			quantization: typeof raw.quantization === "string" ? raw.quantization.trim().toLowerCase() : null,
			supportedParameters: parameters,
			pricing: {
				prompt: perMillion(pricing.prompt),
				completion: perMillion(pricing.completion),
				cacheRead: perMillion(pricing.input_cache_read),
				request: Math.max(0, toNumber(pricing.request) ?? 0),
				image: Math.max(0, toNumber(pricing.image) ?? 0),
			},
		});
	}
	return result;
}

function configuredSuffix(
	config: { defaultSuffix?: string; modelSuffixes?: Record<string, string> },
	canonical: string,
): string {
	const normalizedConfig = {
		...(config as Record<string, unknown>),
		defaultSuffix: config.defaultSuffix ?? "",
		modelSuffixes: config.modelSuffixes ?? {},
	};
	return suffixFor(normalizedConfig as never, canonical);
}

function literalSuffix(id: string): string {
	const match = id.replace(/^openrouter\//, "").match(/:(nitro|floor|exacto|free|online)$/i);
	return match ? `:${match[1].toLowerCase()}` : "";
}

function sortFromSuffix(suffix: string | undefined): RoutingConfig["sort"] | undefined {
	const normalized = suffix ? normalizeSuffix(suffix) : "";
	if (normalized === ":nitro" || normalized === ":free") return "throughput";
	if (normalized === ":floor") return "price";
	return undefined;
}

function withSuffixSort(routing: RoutingConfig, suffix: string | undefined): RoutingConfig {
	if (routing.sort !== undefined) return routing;
	const sort = sortFromSuffix(suffix);
	return sort ? { ...routing, sort } : routing;
}

/** Resolve the session model and its routing settings into a routing target. */
export function resolveRouteTarget(
	model: { provider?: string; id?: string; reasoning?: boolean } | undefined,
	config: {
		defaultSuffix?: string;
		modelSuffixes?: Record<string, string>;
		routing: RoutingConfig;
		serviceTier: ServiceTier;
		localPresets: Record<
			string,
			{ model: string; suffix?: string; serviceTier?: ServiceTier; routing?: Record<string, unknown> }
		>;
	},
): RouteTarget | undefined {
	const id = model?.id;
	if (!id) return undefined;
	if (model?.provider && model.provider !== PROVIDER && model.provider !== LOCAL_PRESET_PROVIDER) return undefined;
	const reasoning = model.reasoning === true;
	if (id.startsWith("@preset/")) return undefined;
	if (id.startsWith(LOCAL_PRESET_PREFIX)) {
		const preset = config.localPresets[id.slice(LOCAL_PRESET_PREFIX.length)];
		if (!preset) return undefined;
		let suffix = preset.suffix ?? config.defaultSuffix ?? "";
		if (!suffix && stripRoutingSuffixes(preset.model).endsWith(":free")) suffix = ":free";
		const routing = withSuffixSort(localPresetRouting(config as never, preset as never), suffix);
		return {
			model: stripRoutingSuffixes(preset.model),
			routing,
			tier: localPresetTier(config as never, preset as never),
			reasoning,
			preset: id.slice(LOCAL_PRESET_PREFIX.length),
		};
	}
	const canonical = stripRoutingSuffixes(id.replace(/^openrouter\//, ""));
	let suffix = configuredSuffix(config, canonical);
	if (!suffix) suffix = literalSuffix(id);
	if (!suffix && canonical.endsWith(":free")) suffix = ":free";
	return {
		model: canonical,
		routing: withSuffixSort(routingFor(config as never, canonical), suffix),
		tier: serviceTierFor(config as never, canonical),
		reasoning,
	};
}

/** Base slug matching: an exact tag or a base slug that covers variant tags. */
export function slugMatches(entry: string, tag: string): boolean {
	const slug = entry.trim().toLowerCase();
	const endpoint = tag.trim().toLowerCase();
	if (!slug) return false;
	return endpoint === slug || endpoint.startsWith(`${slug}/`);
}

function endpointTier(endpoint: EndpointInfo): "default" | "priority" | "ultrafast" | "flex" {
	const tier = endpoint.serviceTier;
	if (tier === "priority" || tier === "fast") return "priority";
	if (tier === "ultrafast") return "ultrafast";
	if (tier === "flex") return "flex";
	return "default";
}

/** Map the requested service tier to the endpoint tiers it can route to. */
export function tierAllows(requested: ServiceTier, endpoint: EndpointInfo): boolean {
	const tier = endpointTier(endpoint);
	switch (requested) {
		case "default":
			return tier === "default";
		case "flex":
			return tier === "flex";
		case "priority":
			return tier === "default" || tier === "priority";
		case "ultrafast":
			return tier === "default" || tier === "priority" || tier === "ultrafast";
		case "auto":
		default:
			return tier === "default" || tier === "priority";
	}
}

function withinMaxPrice(endpoint: EndpointInfo, routing: RoutingConfig): boolean {
	const max = routing.max_price;
	if (!max) return true;
	if (typeof max.prompt === "number" && endpoint.pricing.prompt > max.prompt) return false;
	if (typeof max.completion === "number" && endpoint.pricing.completion > max.completion) return false;
	if (typeof max.request === "number" && endpoint.pricing.request > max.request) return false;
	if (typeof max.image === "number" && endpoint.pricing.image > max.image) return false;
	return true;
}

/** Filter endpoints with the routing fields and the current context size. */
export function eligibleEndpoints(
	endpoints: readonly EndpointInfo[],
	target: RouteTarget,
	options?: { promptTokens?: number },
): EndpointInfo[] {
	const routing = target.routing;
	const only = routing.only ?? [];
	const ignore = routing.ignore ?? [];
	const quantizations = (routing.quantizations ?? []).map((item) => item.trim().toLowerCase()).filter(Boolean);
	const promptTokens = options?.promptTokens ?? 0;
	return endpoints.filter((endpoint) => {
		if (endpoint.status < 0) return false;
		if (only.length > 0 && !only.some((slug) => slugMatches(slug, endpoint.tag))) return false;
		if (ignore.some((slug) => slugMatches(slug, endpoint.tag))) return false;
		if (quantizations.length > 0) {
			if (!endpoint.quantization || !quantizations.includes(endpoint.quantization)) return false;
		}
		if (!withinMaxPrice(endpoint, routing)) return false;
		if (!tierAllows(target.tier, endpoint)) return false;
		if (promptTokens > 0 && endpoint.contextLength < promptTokens) return false;
		if (routing.require_parameters === true) {
			const parameters = new Set(endpoint.supportedParameters);
			if (!parameters.has("tools")) return false;
			if (target.reasoning && !parameters.has("reasoning_effort")) return false;
		}
		return true;
	});
}

function cutoffValue(
	value: number | LatencyPercentiles | undefined,
): Partial<Record<"p50" | "p75" | "p90" | "p99", number>> | undefined {
	if (value === undefined) return undefined;
	if (typeof value === "number") return { p50: value };
	return value;
}

function meetsMinThroughput(endpoint: EndpointInfo, value: number | LatencyPercentiles | undefined): boolean {
	const cutoffs = cutoffValue(value);
	if (!cutoffs) return true;
	for (const key of ["p50", "p75", "p90", "p99"] as const) {
		const cutoff = cutoffs[key];
		if (typeof cutoff !== "number") continue;
		const actual = endpoint.throughputPercentiles[key];
		if (actual === null || actual < cutoff) return false;
	}
	return true;
}

function meetsMaxLatency(endpoint: EndpointInfo, value: number | LatencyPercentiles | undefined): boolean {
	const cutoffs = cutoffValue(value);
	if (!cutoffs) return true;
	for (const key of ["p50", "p75", "p90", "p99"] as const) {
		const cutoff = cutoffs[key];
		if (typeof cutoff !== "number") continue;
		const actual = endpoint.latencyPercentiles[key];
		if (actual === null || actual / 1000 > cutoff) return false;
	}
	return true;
}

function orderRank(endpoint: EndpointInfo, routing: RoutingConfig): number {
	const order = routing.order ?? [];
	if (order.length === 0) return 0;
	const index = order.findIndex((slug) => slugMatches(slug, endpoint.tag));
	return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

function preferredRank(endpoint: EndpointInfo, routing: RoutingConfig): number {
	return meetsMinThroughput(endpoint, routing.preferred_min_throughput) &&
		meetsMaxLatency(endpoint, routing.preferred_max_latency)
		? 0
		: 1;
}

const BALANCED_CACHE_WEIGHT = 1.898547;
const BALANCED_PROMPT_WEIGHT = 0.12448;
const BALANCED_COMPLETION_WEIGHT = 0.282764;
const BALANCED_PRICE_POWER = 1.036763;
const BALANCED_RELATIVE_LATENCY_WEIGHT = 0.106254;
const BALANCED_SPEED_WEIGHT = 0.401775;
const BALANCED_SPEED_POWER = 1.81637;
const BALANCED_REQUEST_WEIGHT = 0.177386;
const BALANCED_REQUEST_CAP = 10;
const BALANCED_MISSING_REQUEST_PENALTY = 0.324235;
const BALANCED_MISSING_UPTIME_PENALTY = 0.038339;

function median(values: readonly number[]): number | undefined {
	const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
	if (sorted.length === 0) return undefined;
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
}

interface BalancedMedians {
	price: number;
	latency: number;
	throughput: number;
	requests: number;
}

function balancedPrice(endpoint: EndpointInfo): number {
	const base =
		BALANCED_CACHE_WEIGHT * endpoint.pricing.cacheRead +
		BALANCED_PROMPT_WEIGHT * endpoint.pricing.prompt +
		BALANCED_COMPLETION_WEIGHT * endpoint.pricing.completion;
	return Math.max(0, base) ** BALANCED_PRICE_POWER;
}

function latencyMetric(endpoint: EndpointInfo, percentile: MetricPercentile): number | null {
	return endpoint.latencyPercentiles[percentile];
}

function throughputMetric(endpoint: EndpointInfo, percentile: MetricPercentile): number | null {
	return endpoint.throughputPercentiles[percentile];
}

function balancedMedians(endpoints: readonly EndpointInfo[], percentile: MetricPercentile): BalancedMedians {
	const price = median(endpoints.map(balancedPrice)) ?? 0;
	const latency = median(
		endpoints
			.map((endpoint) => latencyMetric(endpoint, percentile))
			.filter((value): value is number => value !== null && value > 0),
	) ?? 1;
	const throughput = median(
		endpoints
			.map((endpoint) => throughputMetric(endpoint, percentile))
			.filter((value): value is number => value !== null && value > 0),
	) ?? 1;
	const requests = median(
		endpoints
			.map((endpoint) => endpoint.requestCount)
			.filter((value): value is number => value !== null && value > 0),
	) ?? 1;
	return { price, latency, throughput, requests };
}

function balancedScore(endpoint: EndpointInfo, medians: BalancedMedians, percentile: MetricPercentile): number {
	const latency = latencyMetric(endpoint, percentile);
	const throughput = throughputMetric(endpoint, percentile);
	if (latency === null || throughput === null || throughput <= 0) {
		return Number.POSITIVE_INFINITY;
	}
	let score = balancedPrice(endpoint);
	score += BALANCED_RELATIVE_LATENCY_WEIGHT * medians.price * (latency / medians.latency);
	score += BALANCED_SPEED_WEIGHT * medians.price * ((medians.throughput / throughput) ** BALANCED_SPEED_POWER);
	if (endpoint.requestCount !== null && endpoint.requestCount > 0) {
		const ratio = endpoint.requestCount / medians.requests;
		score -= BALANCED_REQUEST_WEIGHT * medians.price * Math.min(Math.log(ratio), Math.log(BALANCED_REQUEST_CAP));
	} else {
		score += BALANCED_MISSING_REQUEST_PENALTY * medians.price;
	}
	if (endpoint.uptimeLast30m === null) score += BALANCED_MISSING_UPTIME_PENALTY * medians.price;
	return score;
}

function compareScores(left: number, right: number): number {
	if (left === right) return 0;
	if (!Number.isFinite(left)) return 1;
	if (!Number.isFinite(right)) return -1;
	return left - right;
}

/** Time in seconds to emit the given tokens, or undefined when metrics are missing. */
function timeToTokens(endpoint: EndpointInfo, tokens: number, percentile: MetricPercentile): number | undefined {
	const latency = latencyMetric(endpoint, percentile);
	const throughput = throughputMetric(endpoint, percentile);
	if (latency === null || throughput === null || throughput <= 0) return undefined;
	return latency / 1000 + tokens / throughput;
}

/** Effective tokens per second per unit of balanced endpoint price. */
function efficiencyRatio(time: number, price: number, tokens: number): number {
	const speed = tokens / time;
	if (price <= 0) return Number.POSITIVE_INFINITY;
	return speed / price;
}

function compareSpeed(left: number | undefined, right: number | undefined): number {
	if (left === undefined && right === undefined) return 0;
	if (left === undefined) return 1;
	if (right === undefined) return -1;
	return left - right;
}

function compareEfficiency(left: number | undefined, right: number | undefined): number {
	if (left === undefined && right === undefined) return 0;
	if (left === undefined) return 1;
	if (right === undefined) return -1;
	if (left === right) return 0;
	return left > right ? -1 : 1;
}

interface SpeedyMedians {
	time: number;
	ratio: number;
}

function speedyMedians(endpoints: readonly EndpointInfo[], tokens: number, percentile: MetricPercentile): SpeedyMedians {
	const times: number[] = [];
	const ratios: number[] = [];
	for (const endpoint of endpoints) {
		const time = timeToTokens(endpoint, tokens, percentile);
		if (time === undefined) continue;
		times.push(time);
		const ratio = efficiencyRatio(time, balancedPrice(endpoint), tokens);
		if (Number.isFinite(ratio) && ratio > 0) ratios.push(ratio);
	}
	return { time: median(times) ?? 1, ratio: median(ratios) ?? 1 };
}

function speedyEfficiencyScore(
	endpoint: EndpointInfo,
	tokens: number,
	speedWeight: number,
	medians: SpeedyMedians,
	percentile: MetricPercentile,
): number {
	const time = timeToTokens(endpoint, tokens, percentile);
	if (time === undefined) return Number.POSITIVE_INFINITY;
	const ratio = efficiencyRatio(time, balancedPrice(endpoint), tokens);
	const timeTerm = time / medians.time;
	const efficiencyTerm = Number.isFinite(ratio) ? medians.ratio / ratio : 0;
	return speedWeight * timeTerm + (1 - speedWeight) * efficiencyTerm;
}

/** Sort endpoints by order, performance preferences, and the configured sort field. */
export function sortEndpoints(
	endpoints: readonly EndpointInfo[],
	sortOrRouting: RoutingConfig["sort"] | RoutingConfig,
): EndpointInfo[] {
	const routing: RoutingConfig = typeof sortOrRouting === "string" || sortOrRouting === undefined
		? { sort: sortOrRouting }
		: sortOrRouting;
	const sort = routing.sort;
	const percentile = routing.metric_percentile ?? DEFAULT_METRIC_PERCENTILE;
	const medians = sort === "balanced" ? balancedMedians(endpoints, percentile) : undefined;
	const localSort = parseLocalSort(sort);
	const blendedMedians = localSort?.kind === "speedy-efficiency"
		? speedyMedians(endpoints, localSort.tokens, percentile)
		: undefined;
	const compare = (a: EndpointInfo, b: EndpointInfo): number => {
		if (localSort?.kind === "speedy-efficiency" && blendedMedians) {
			const result = compareScores(
				speedyEfficiencyScore(a, localSort.tokens, localSort.speedWeight, blendedMedians, percentile),
				speedyEfficiencyScore(b, localSort.tokens, localSort.speedWeight, blendedMedians, percentile),
			);
			return result !== 0 ? result : a.tag.localeCompare(b.tag);
		}
		if (localSort?.kind === "speed") {
			const result = compareSpeed(
				timeToTokens(a, localSort.tokens, percentile),
				timeToTokens(b, localSort.tokens, percentile),
			);
			return result !== 0 ? result : a.tag.localeCompare(b.tag);
		}
		if (localSort?.kind === "efficiency") {
			const leftTime = timeToTokens(a, localSort.tokens, percentile);
			const rightTime = timeToTokens(b, localSort.tokens, percentile);
			const left = leftTime === undefined ? undefined : efficiencyRatio(leftTime, balancedPrice(a), localSort.tokens);
			const right = rightTime === undefined ? undefined : efficiencyRatio(rightTime, balancedPrice(b), localSort.tokens);
			const result = compareEfficiency(left, right);
			return result !== 0 ? result : a.tag.localeCompare(b.tag);
		}
		if (sort === "latency") {
			const aLatency = latencyMetric(a, percentile);
			const bLatency = latencyMetric(b, percentile);
			if (aLatency === null && bLatency === null) return a.tag.localeCompare(b.tag);
			if (aLatency === null) return 1;
			if (bLatency === null) return -1;
			return aLatency - bLatency || a.tag.localeCompare(b.tag);
		}
		if (sort === "price") {
			return a.pricing.prompt - b.pricing.prompt || a.tag.localeCompare(b.tag);
		}
		if (sort === "throughput") {
			const aThroughput = throughputMetric(a, percentile);
			const bThroughput = throughputMetric(b, percentile);
			if (aThroughput === null && bThroughput === null) return a.tag.localeCompare(b.tag);
			if (aThroughput === null) return 1;
			if (bThroughput === null) return -1;
			return bThroughput - aThroughput || a.tag.localeCompare(b.tag);
		}
		if (sort === "balanced" && medians) {
			const result = compareScores(balancedScore(a, medians, percentile), balancedScore(b, medians, percentile));
			return result !== 0 ? result : a.tag.localeCompare(b.tag);
		}
		return 0;
	};
	return [...endpoints].sort((a, b) => {
		const order = orderRank(a, routing) - orderRank(b, routing);
		if (order !== 0) return order;
		const preferred = preferredRank(a, routing) - preferredRank(b, routing);
		if (preferred !== 0) return preferred;
		return compare(a, b);
	});
}

/** Format a per-million-token price without trailing zeroes. */
export function formatPrice(perMillionDollars: number): string {
	const fixed = perMillionDollars >= 1 ? perMillionDollars.toFixed(2) : perMillionDollars.toFixed(4);
	const trimmed = fixed.replace(/\.?0+$/, "");
	return `$${trimmed === "" ? "0" : trimmed}`;
}

/** One-line metrics text for a picker row. */
export function describeEndpoint(
	endpoint: EndpointInfo,
	percentile: MetricPercentile = DEFAULT_METRIC_PERCENTILE,
): string {
	const price = `in ${formatPrice(endpoint.pricing.prompt)}/M · out ${formatPrice(endpoint.pricing.completion)}/M · cache ${formatPrice(endpoint.pricing.cacheRead)}/M`;
	const latencyValue = latencyMetric(endpoint, percentile);
	const throughputValue = throughputMetric(endpoint, percentile);
	const latency = latencyValue === null ? "n/a" : `${Math.round(latencyValue)}ms`;
	const throughput = throughputValue === null ? "n/a" : `${Math.round(throughputValue)} t/s`;
	const uptime = endpoint.uptimeLast30m === null ? "n/a" : `${endpoint.uptimeLast30m.toFixed(0)}%`;
	return `${price} · ${latency} · ${throughput} · up ${uptime}`;
}

/** Build the top picker rows for a routing target. */
export function rerouteOptions(
	endpoints: readonly EndpointInfo[],
	target: RouteTarget,
	options?: { promptTokens?: number; limit?: number; balancedFallback?: boolean },
): RerouteOption[] {
	const limit = options?.limit ?? 10;
	const routing =
		target.routing.sort === undefined && options?.balancedFallback
			? { ...target.routing, sort: "balanced" as const }
			: target.routing;
	const eligible = sortEndpoints(eligibleEndpoints(endpoints, target, options), routing);
	const percentile = routing.metric_percentile ?? DEFAULT_METRIC_PERCENTILE;
	return eligible.slice(0, limit).map((endpoint) => ({
		value: endpoint.tag,
		label: `${endpoint.providerName} · ${endpoint.tag}`,
		detail: describeEndpoint(endpoint, percentile),
		endpoint,
	}));
}
