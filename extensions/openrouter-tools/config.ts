import { mkdir, readFile, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";

/** Where the tool sends requests. */
export const BASE_URL = "https://openrouter.ai/api/v1";

/** Time limit for one request, in milliseconds. */
export const REQUEST_TIMEOUT_MS = 90_000;

/** The provider id whose stored credential the tool uses. */
export const PROVIDER = "openrouter";

/** The id prefix for local preset models. */
export const LOCAL_PRESET_PREFIX = "@pi-preset/";

/** The provider id that lists the local preset virtual models. */
export const LOCAL_PRESET_PROVIDER = "openrouter-presets";

/** Service tiers the UI offers. */
export const SERVICE_TIERS = ["auto", "default", "flex", "priority", "ultrafast"] as const;

/** One service tier value. */
export type ServiceTier = (typeof SERVICE_TIERS)[number];

/** Routing suffixes OpenRouter documents. */
export const ROUTING_SUFFIXES = [":nitro", ":floor", ":exacto"] as const;

const STRIPPABLE_SUFFIXES = [":nitro", ":floor", ":exacto", ":online"] as const;
const VALID_SUFFIXES = new Set([...ROUTING_SUFFIXES, ":free"]);

/** Settings block for OpenRouter model routing. */
export interface OpenRouterConfig {
	defaultSuffix: string;
	modelSuffixes: Record<string, string>;
	serviceTier: ServiceTier;
	modelServiceTiers: Record<string, ServiceTier>;
	strictTools?: boolean;
	modelStrictTools: Record<string, boolean>;
	routing: RoutingConfig;
	modelRouting: Record<string, ModelRoutingConfig>;
	localPresets: Record<string, LocalPreset>;
	autoReroute: boolean;
}

/** Default routing settings. */
export const DEFAULT_CONFIG: OpenRouterConfig = {
	defaultSuffix: "",
	modelSuffixes: {},
	serviceTier: "auto",
	modelServiceTiers: {},
	modelStrictTools: {},
	routing: {},
	modelRouting: {},
	localPresets: {},
	autoReroute: true,
};

function isRecord(value: unknown): value is { [key: string]: unknown } {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Normalize one suffix value. Empty means no suffix. */
export function normalizeSuffix(value: string): string {
	const trimmed = value.trim().toLowerCase();
	if (!trimmed) return "";
	const suffix = trimmed.startsWith(":") ? trimmed : `:${trimmed}`;
	return VALID_SUFFIXES.has(suffix) ? suffix : "";
}

function normalizeTier(value: unknown): ServiceTier {
	return SERVICE_TIERS.includes(value as ServiceTier) ? (value as ServiceTier) : "auto";
}

/** Provider routing field names that the settings store. */
export const ROUTING_FIELDS = [
	"allow_fallbacks",
	"require_parameters",
	"zdr",
	"enforce_distillable_text",
	"data_collection",
	"sort",
	"order",
	"only",
	"ignore",
	"quantizations",
	"max_price",
	"preferred_min_throughput",
	"preferred_max_latency",
	"metric_percentile",
] as const;

export type RoutingField = (typeof ROUTING_FIELDS)[number];

export const DATA_COLLECTION_VALUES = ["allow", "deny"] as const;
export const SORT_VALUES = ["price", "throughput", "latency", "balanced", "speed", "efficiency", "speedy-efficiency"] as const;
export const DEFAULT_SORT_TOKENS = 700;
export const DEFAULT_SPEED_WEIGHT = 0.5;
export type LocalSortKind = "speed" | "efficiency" | "speedy-efficiency";
export type SortValue =
	| (typeof SORT_VALUES)[number]
	| `speed:${number}`
	| `efficiency:${number}`
	| `speedy-efficiency:${number}:${number}`;

/** Split a local sort value into its kind, tokens per message, and speed weight. */
export function parseLocalSort(
	value: string | undefined,
): { kind: LocalSortKind; tokens: number; speedWeight: number } | undefined {
	if (typeof value !== "string") return undefined;
	const parts = value.trim().toLowerCase().split(":");
	if (parts.length > 3) return undefined;
	const kind = parts[0];
	if (kind !== "speed" && kind !== "efficiency" && kind !== "speedy-efficiency") return undefined;
	if (kind !== "speedy-efficiency" && parts.length > 2) return undefined;
	if (parts[1] !== undefined && !/^\d+$/.test(parts[1])) return undefined;
	const tokens = parts[1] === undefined ? DEFAULT_SORT_TOKENS : Number(parts[1]);
	if (!Number.isSafeInteger(tokens) || tokens <= 0) return undefined;
	let speedWeight = DEFAULT_SPEED_WEIGHT;
	if (parts[2] !== undefined) {
		if (!/^\d*\.?\d+$/.test(parts[2])) return undefined;
		speedWeight = Number(parts[2]);
		if (!Number.isFinite(speedWeight) || speedWeight < 0 || speedWeight > 1) return undefined;
	}
	return { kind, tokens, speedWeight };
}

/** Return true when a sort value is local to the extension and not sent to OpenRouter. */
export function isLocalSort(value: string | undefined): boolean {
	return value === "balanced" || parseLocalSort(value) !== undefined;
}

export const MAX_PRICE_KEYS = ["prompt", "completion", "image", "audio", "request"] as const;
export const PERCENTILE_KEYS = ["p50", "p75", "p90", "p99"] as const;
export const METRIC_PERCENTILE_VALUES = PERCENTILE_KEYS;
export type MetricPercentile = (typeof METRIC_PERCENTILE_VALUES)[number];
export const DEFAULT_METRIC_PERCENTILE: MetricPercentile = "p75";

export interface MaxPrice {
	prompt?: number;
	completion?: number;
	image?: number;
	audio?: number;
	request?: number;
}

export interface LatencyPercentiles {
	p50?: number;
	p75?: number;
	p90?: number;
	p99?: number;
}

export interface RoutingConfig {
	allow_fallbacks?: boolean;
	require_parameters?: boolean;
	zdr?: boolean;
	enforce_distillable_text?: boolean;
	data_collection?: "allow" | "deny";
	sort?: SortValue;
	order?: string[];
	only?: string[];
	ignore?: string[];
	quantizations?: string[];
	max_price?: MaxPrice;
	preferred_min_throughput?: number | LatencyPercentiles;
	preferred_max_latency?: number | LatencyPercentiles;
	metric_percentile?: MetricPercentile;
}

export type ModelRoutingConfig = { [K in keyof RoutingConfig]?: RoutingConfig[K] | null };

/** One local preset. It resolves against the global settings only. */
export interface LocalPreset {
	model: string;
	suffix?: string;
	serviceTier?: ServiceTier;
	strictTools?: boolean;
	routing?: ModelRoutingConfig;
}

export type RoutingValue = boolean | string | number | string[] | MaxPrice | LatencyPercentiles;

function numericValue(value: unknown): number | undefined {
	if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : undefined;
	if (typeof value === "string") {
		const parsed = Number(value.trim());
		return value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
	}
	return undefined;
}

function stringList(value: unknown): string[] | undefined {
	if (Array.isArray(value)) {
		const items = value.map((item) => (typeof item === "string" ? item.trim() : "")).filter((item) => item !== "");
		return items.length ? items : undefined;
	}
	if (typeof value === "string") {
		const items = value
			.split(",")
			.map((item) => item.trim())
			.filter((item) => item !== "");
		return items.length ? items : undefined;
	}
	return undefined;
}

/** Validate one routing field value. Unknown or invalid values give undefined. */
export function normalizeRoutingValue(field: RoutingField, value: unknown): RoutingValue | undefined {
	switch (field) {
		case "allow_fallbacks":
		case "require_parameters":
		case "zdr":
		case "enforce_distillable_text":
			return typeof value === "boolean" ? value : undefined;
		case "data_collection": {
			if (typeof value !== "string") return undefined;
			const normalized = value.trim().toLowerCase();
			return DATA_COLLECTION_VALUES.includes(normalized as (typeof DATA_COLLECTION_VALUES)[number]) ? normalized : undefined;
		}
		case "metric_percentile": {
			if (typeof value !== "string") return undefined;
			const normalized = value.trim().toLowerCase();
			return METRIC_PERCENTILE_VALUES.includes(normalized as MetricPercentile) ? normalized : undefined;
		}
		case "sort": {
			if (typeof value !== "string") return undefined;
			const normalized = value.trim().toLowerCase();
			const local = parseLocalSort(normalized);
			if (local) {
				return local.kind === "speedy-efficiency"
					? `${local.kind}:${local.tokens}:${local.speedWeight}`
					: `${local.kind}:${local.tokens}`;
			}
			return SORT_VALUES.includes(normalized as (typeof SORT_VALUES)[number]) ? normalized : undefined;
		}
		case "order":
		case "only":
		case "ignore":
		case "quantizations":
			return stringList(value);
		case "max_price": {
			if (!isRecord(value)) return undefined;
			const price: MaxPrice = {};
			for (const key of MAX_PRICE_KEYS) {
				const amount = numericValue(value[key]);
				if (amount !== undefined) price[key] = amount;
			}
			return Object.keys(price).length ? price : undefined;
		}
		case "preferred_min_throughput":
		case "preferred_max_latency": {
			const single = numericValue(value);
			if (single !== undefined) return single;
			if (!isRecord(value)) return undefined;
			const percentiles: LatencyPercentiles = {};
			for (const key of PERCENTILE_KEYS) {
				const amount = numericValue(value[key]);
				if (amount !== undefined) percentiles[key] = amount;
			}
			return Object.keys(percentiles).length ? percentiles : undefined;
		}
	}
}

/** Keep valid routing fields and drop everything else. */
export function normalizeRouting(raw: unknown): RoutingConfig {
	if (!isRecord(raw)) return {};
	const routing: Record<string, RoutingValue> = {};
	for (const field of ROUTING_FIELDS) {
		const value = normalizeRoutingValue(field, raw[field]);
		if (value !== undefined) routing[field] = value;
	}
	return routing as RoutingConfig;
}

function normalizeRoutingEntry(raw: unknown): ModelRoutingConfig | undefined {
	if (!isRecord(raw)) return undefined;
	const entry: Record<string, RoutingValue | null> = {};
	for (const field of ROUTING_FIELDS) {
		if (raw[field] === null) {
			entry[field] = null;
			continue;
		}
		const normalized = normalizeRoutingValue(field, raw[field]);
		if (normalized !== undefined) entry[field] = normalized;
	}
	return Object.keys(entry).length > 0 ? (entry as ModelRoutingConfig) : undefined;
}

/** Keep per-model routing overrides. A null value removes the inherited field. */
export function normalizeModelRouting(raw: unknown): Record<string, ModelRoutingConfig> {
	const result: Record<string, ModelRoutingConfig> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		const entry = normalizeRoutingEntry(value);
		if (entry) result[key] = entry;
	}
	return result;
}

/** Keep per-model strict tool values. A non-boolean value is dropped. */
function normalizeModelStrictTools(raw: unknown): Record<string, boolean> {
	const result: Record<string, boolean> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value !== "boolean") continue;
		result[key] = value;
	}
	return result;
}

/** Return true when a local preset name is valid. */
export function isValidPresetName(value: string): boolean {
	return value.length > 0 && !/[\s/]/.test(value);
}

/** Normalize the local preset map. Invalid names and empty presets drop out. */
export function normalizeLocalPresets(raw: unknown): Record<string, LocalPreset> {
	const result: Record<string, LocalPreset> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		const name = key.trim();
		if (!isValidPresetName(name) || !isRecord(value)) continue;
		if (typeof value.model !== "string") continue;
		const model = stripRoutingSuffixes(value.model.trim());
		if (!model) continue;
		const preset: LocalPreset = { model };
		if (typeof value.suffix === "string") {
			const suffix = normalizeSuffix(value.suffix);
			if (suffix) preset.suffix = suffix;
		}
		if (typeof value.serviceTier === "string" && SERVICE_TIERS.includes(value.serviceTier as ServiceTier)) {
			preset.serviceTier = value.serviceTier as ServiceTier;
		}
		if (typeof value.strictTools === "boolean") preset.strictTools = value.strictTools;
		const routing = normalizeRoutingEntry(value.routing);
		if (routing) preset.routing = routing;
		result[name] = preset;
	}
	return result;
}

/** Return the service tier for a local preset. */
export function localPresetTier(config: OpenRouterConfig, preset: LocalPreset): ServiceTier {
	return preset.serviceTier ?? config.serviceTier;
}

/** Return the routing for a local preset. Global routing is the base layer. */
export function localPresetRouting(config: OpenRouterConfig, preset: LocalPreset): RoutingConfig {
	const result: Record<string, unknown> = { ...config.routing };
	for (const field of ROUTING_FIELDS) {
		const value = preset.routing?.[field];
		if (value === undefined) continue;
		if (value === null) delete result[field];
		else result[field] = value;
	}
	return result as RoutingConfig;
}

/** Parse one routing field from menu text. Invalid text gives undefined. */
export function parseRoutingFieldValue(field: RoutingField, text: string): RoutingValue | undefined {
	const trimmed = text.trim();
	if (!trimmed) return undefined;
	switch (field) {
		case "allow_fallbacks":
		case "require_parameters":
		case "zdr":
		case "enforce_distillable_text": {
			const lowered = trimmed.toLowerCase();
			if (lowered === "true") return normalizeRoutingValue(field, true);
			if (lowered === "false") return normalizeRoutingValue(field, false);
			return undefined;
		}
		case "data_collection":
		case "sort":
		case "metric_percentile":
			return normalizeRoutingValue(field, trimmed.toLowerCase());
		case "order":
		case "only":
		case "ignore":
		case "quantizations":
			return normalizeRoutingValue(field, stringList(trimmed));
		case "max_price": {
			const raw: Record<string, number> = {};
			for (const part of trimmed.split(",")) {
				const pair = part.trim();
				if (!pair) continue;
				const at = pair.indexOf("=");
				if (at < 1) return undefined;
				const key = pair.slice(0, at).trim();
				const amount = numericValue(pair.slice(at + 1));
				if (!MAX_PRICE_KEYS.includes(key as (typeof MAX_PRICE_KEYS)[number]) || amount === undefined) return undefined;
				raw[key] = amount;
			}
			return normalizeRoutingValue(field, raw);
		}
		case "preferred_min_throughput":
		case "preferred_max_latency": {
			if (!trimmed.includes("=")) return normalizeRoutingValue(field, trimmed);
			const raw: Record<string, number> = {};
			for (const part of trimmed.split(",")) {
				const pair = part.trim();
				if (!pair) continue;
				const at = pair.indexOf("=");
				if (at < 1) return undefined;
				const key = pair.slice(0, at).trim();
				const amount = numericValue(pair.slice(at + 1));
				if (!PERCENTILE_KEYS.includes(key as (typeof PERCENTILE_KEYS)[number]) || amount === undefined) return undefined;
				raw[key] = amount;
			}
			return normalizeRoutingValue(field, raw);
		}
	}
}

/** Render one routing field value as menu text. */
export function formatRoutingFieldValue(field: RoutingField, value: RoutingValue): string {
	if (typeof value === "boolean") return value ? "true" : "false";
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	if (Array.isArray(value)) return value.join(",");
	const keys = field === "max_price" ? MAX_PRICE_KEYS : PERCENTILE_KEYS;
	const parts: string[] = [];
	for (const key of keys) {
		const amount = (value as Record<string, number | undefined>)[key];
		if (amount !== undefined) parts.push(`${key}=${amount}`);
	}
	return parts.join(",");
}

/** Validate a settings value and fill the defaults. */
export function normalizeConfig(raw: unknown): OpenRouterConfig {
	const source = isRecord(raw) ? raw : {};
	const modelSuffixes: Record<string, string> = {};
	if (isRecord(source.modelSuffixes)) {
		for (const [key, value] of Object.entries(source.modelSuffixes)) {
			if (typeof value !== "string") continue;
			const suffix = normalizeSuffix(value);
			if (suffix) modelSuffixes[key] = suffix;
		}
	}
	const modelServiceTiers: Record<string, ServiceTier> = {};
	if (isRecord(source.modelServiceTiers)) {
		for (const [key, value] of Object.entries(source.modelServiceTiers)) {
			if (SERVICE_TIERS.includes(value as ServiceTier)) modelServiceTiers[key] = value as ServiceTier;
		}
	}
	const routing = normalizeRouting(source.routing);
	if (typeof source.allowFallbacks === "boolean" && routing.allow_fallbacks === undefined) {
		routing.allow_fallbacks = source.allowFallbacks;
	}
	const modelRouting = normalizeModelRouting(source.modelRouting);
	if (isRecord(source.modelProviderPins)) {
		for (const [rawKey, value] of Object.entries(source.modelProviderPins)) {
			if (typeof value !== "string") continue;
			const pin = value.trim();
			if (!pin) continue;
			const key = configKeyVariants(rawKey).find((variant) => variant in modelRouting) ?? rawKey;
			const entry: ModelRoutingConfig = { ...(modelRouting[key] ?? {}) };
			if (entry.order === undefined) entry.order = [pin];
			modelRouting[key] = entry;
		}
	}
	const config: OpenRouterConfig = {
		defaultSuffix: typeof source.defaultSuffix === "string" ? normalizeSuffix(source.defaultSuffix) : "",
		modelSuffixes,
		serviceTier: normalizeTier(source.serviceTier),
		modelServiceTiers,
		routing,
		modelRouting,
		modelStrictTools: normalizeModelStrictTools(source.modelStrictTools),
		localPresets: normalizeLocalPresets(source.localPresets),
		autoReroute: typeof source.autoReroute === "boolean" ? source.autoReroute : true,
	};
	if (typeof source.strictTools === "boolean") config.strictTools = source.strictTools;
	return config;
}

export function configKeyVariants(canonicalId: string): string[] {
	const stripped = stripRoutingSuffixes(canonicalId);
	const withoutFree = stripped.endsWith(":free") ? stripped.slice(0, -":free".length) : stripped;
	const variants = [canonicalId, stripped, `openrouter/${canonicalId}`, `openrouter/${stripped}`, withoutFree, `openrouter/${withoutFree}`];
	return [...new Set(variants)];
}

function lookupValue<T>(map: Record<string, T>, canonicalId: string): T | undefined {
	for (const key of configKeyVariants(canonicalId)) {
		if (key in map) return map[key];
	}
	return undefined;
}

/** Return the configured suffix for one canonical model id. */
export function suffixFor(config: OpenRouterConfig, canonicalId: string): string {
	return lookupValue(config.modelSuffixes, canonicalId) ?? config.defaultSuffix;
}

/** Return the configured service tier for one canonical model id. */
export function serviceTierFor(config: OpenRouterConfig, canonicalId: string): ServiceTier {
	return lookupValue(config.modelServiceTiers, canonicalId) ?? config.serviceTier;
}

/** Return the strict tool setting. An absent value leaves the catalog value unchanged. */
export function strictToolsFor(config: OpenRouterConfig, modelId: string, override?: boolean): boolean | undefined {
	if (typeof override === "boolean") return override;
	const found = lookupValue(config.modelStrictTools, modelId);
	if (typeof found === "boolean") return found;
	return typeof config.strictTools === "boolean" ? config.strictTools : undefined;
}

/** Merge the global routing defaults with one model's overrides. */
export function routingFor(config: OpenRouterConfig, modelId: string): RoutingConfig {
	const merged: Record<string, unknown> = { ...config.routing };
	const override = lookupValue(config.modelRouting, modelId);
	if (override) {
		for (const field of ROUTING_FIELDS) {
			const value = override[field];
			if (value === undefined) continue;
			if (value === null) delete merged[field];
			else merged[field] = value;
		}
	}
	return merged as RoutingConfig;
}

/** Remove routing suffixes from a model id and keep catalog variants. */
export function stripRoutingSuffixes(id: string): string {
	let result = id;
	for (;;) {
		const suffix = STRIPPABLE_SUFFIXES.find((candidate) => result.endsWith(candidate));
		if (!suffix) return result;
		result = result.slice(0, -suffix.length);
	}
}

const STRICT_BASE_KEY = "openRouterCatalogStrictMode";

function strictBase(compat: Record<string, unknown>): { present: boolean; value: boolean | undefined } {
	if (Object.prototype.hasOwnProperty.call(compat, STRICT_BASE_KEY)) {
		const raw = compat[STRICT_BASE_KEY];
		return { present: true, value: typeof raw === "boolean" ? raw : undefined };
	}
	return { present: false, value: typeof compat.supportsStrictMode === "boolean" ? compat.supportsStrictMode : undefined };
}

/** Return the suffix when the catalog lists it. The `:free` suffix needs a catalog entry. */
function allowedSuffix(canonicalId: string, suffix: string, catalogIds?: ReadonlySet<string>): string {
	if (suffix !== ":free") return suffix;
	if (canonicalId.endsWith(":free")) return "";
	return catalogIds?.has(`${canonicalId}:free`) ? ":free" : "";
}

/** Return the suffix to append. The `:free` suffix needs a catalog entry. */
export function resolveSuffix(config: OpenRouterConfig, canonicalId: string, catalogIds?: ReadonlySet<string>): string {
	const canonical = stripRoutingSuffixes(canonicalId);
	return allowedSuffix(canonical, suffixFor(config, canonical), catalogIds);
}

/** Return the model id that a request sends. Routing suffixes apply here, not to the catalog id. */
export function requestModelId(modelId: string, config: OpenRouterConfig, catalogIds?: ReadonlySet<string>): string {
	if (modelId.startsWith("@preset/")) return modelId;
	if (modelId.startsWith(LOCAL_PRESET_PREFIX)) {
		const preset = config.localPresets[modelId.slice(LOCAL_PRESET_PREFIX.length)];
		if (!preset) return modelId;
		const canonical = stripRoutingSuffixes(preset.model);
		const raw = preset.suffix ?? config.defaultSuffix;
		const suffix = raw ? normalizeSuffix(raw) : "";
		return `${canonical}${allowedSuffix(canonical, suffix, catalogIds)}`;
	}
	const canonical = stripRoutingSuffixes(modelId);
	return `${canonical}${resolveSuffix(config, canonical, catalogIds)}`;
}

/** Replace a hidden local preset target id with the wire model id. */
export function providerRequestModel<T extends { id: string }>(
	model: T,
	config: OpenRouterConfig,
	catalogIds?: ReadonlySet<string>,
): T {
	if (!model.id.startsWith(LOCAL_PRESET_PREFIX)) return model;
	const next = requestModelId(model.id, config, catalogIds);
	if (next === model.id) return model;
	return { ...model, id: next };
}

function openAiBaseUrl(baseUrl: string): string {
	const trimmed = baseUrl.replace(/\/+$/, "");
	return trimmed.endsWith("/api") ? `${trimmed}/v1` : baseUrl;
}

/** Remove extension-only routing values before sending routing to OpenRouter. */
function wireRouting(routing: RoutingConfig): Record<string, unknown> {
	const result: Record<string, unknown> = { ...routing };
	if (typeof result.sort === "string" && isLocalSort(result.sort)) delete result.sort;
	delete result.metric_percentile;
	return result;
}

/** Return a copy of one model with the configured suffix, pin, and tier. */
export function applyModelSettings<T extends ProviderModelConfig>(model: T, config: OpenRouterConfig, catalogIds?: ReadonlySet<string>, options?: { keepId?: boolean }): T {
	const source = model as unknown as { id: string; api?: string; baseUrl?: string; compat?: { openRouterRouting?: unknown; [key: string]: unknown }; samplingParams?: { service_tier?: string; [key: string]: unknown } };
	const stripped = stripRoutingSuffixes(source.id);
	const id = options?.keepId ? source.id : stripped;
	const next: { id: string; api?: string; baseUrl?: string; compat?: { openRouterRouting?: unknown; [key: string]: unknown }; samplingParams?: { service_tier?: string; [key: string]: unknown } } = { ...(source as object), id };
	const compat: { openRouterRouting?: unknown; [key: string]: unknown } = { ...(source.compat ?? {}) };
	const routing = wireRouting(routingFor(config, stripped));
	const hasRouting = Object.keys(routing).length > 0;
	if (hasRouting) compat.openRouterRouting = routing;
	else delete compat.openRouterRouting;
	const strict = strictToolsFor(config, stripped);
	const baseStrict = strictBase(compat);
	if (strict !== undefined) {
		compat.supportsStrictMode = strict;
		if (baseStrict.value !== strict) compat[STRICT_BASE_KEY] = baseStrict.value ?? null;
		else delete compat[STRICT_BASE_KEY];
	} else if (baseStrict.present) {
		if (baseStrict.value === undefined) delete compat.supportsStrictMode;
		else compat.supportsStrictMode = baseStrict.value;
		delete compat[STRICT_BASE_KEY];
	}
	if (Object.keys(compat).length || source.compat !== undefined) next.compat = compat;
	else delete next.compat;
	const tier = serviceTierFor(config, stripped);
	if ((hasRouting || strict !== undefined || tier !== "auto") && source.api && source.api !== "openai-completions") {
		next.api = "openai-completions";
		if (source.baseUrl) next.baseUrl = openAiBaseUrl(source.baseUrl);
	}
	let params: { service_tier?: string; [key: string]: unknown } | undefined = source.samplingParams ? { ...source.samplingParams } : undefined;
	if (tier === "auto") {
		if (params) {
			delete params.service_tier;
			if (!Object.keys(params).length) params = undefined;
		}
	} else {
		params = { ...(params ?? {}), service_tier: tier };
	}
	if (params) next.samplingParams = params;
	else delete next.samplingParams;
	return next as T;
}

/** One preset row from the presets list endpoint. */
export interface PresetSummary {
	slug: string;
	name?: string;
	description?: string;
}

/** One preset with its stored model id. */
export interface PresetInfo extends PresetSummary {
	modelId?: string;
}

/** Read a model id from a string, a list, or a model object. */
export function parsePresetModelId(configModel: unknown): string | undefined {
	if (typeof configModel === "string") {
		const trimmed = configModel.trim();
		return trimmed ? trimmed : undefined;
	}
	if (Array.isArray(configModel)) {
		for (const entry of configModel) {
			const parsed = parsePresetModelId(entry);
			if (parsed) return parsed;
		}
		return undefined;
	}
	if (isRecord(configModel)) return parsePresetModelId(configModel.model);
	return undefined;
}

function presetSummaryFrom(entry: { [key: string]: unknown }): PresetSummary | undefined {
	const slug = typeof entry.slug === "string" ? entry.slug.trim() : "";
	if (!slug) return undefined;
	const summary: PresetSummary = { slug };
	if (typeof entry.name === "string" && entry.name) summary.name = entry.name;
	if (typeof entry.description === "string" && entry.description) summary.description = entry.description;
	return summary;
}

function presetData(raw: unknown): { [key: string]: unknown } | undefined {
	if (!isRecord(raw)) return undefined;
	return isRecord(raw.data) ? raw.data : raw;
}

/** Read preset summaries from a presets list response. */
export function parsePresetList(raw: unknown): PresetSummary[] {
	let entries: unknown[] = [];
	if (Array.isArray(raw)) entries = raw;
	else if (isRecord(raw) && Array.isArray(raw.data)) entries = raw.data;
	const summaries: PresetSummary[] = [];
	for (const entry of entries) {
		if (!isRecord(entry)) continue;
		const summary = presetSummaryFrom(entry);
		if (summary) summaries.push(summary);
	}
	return summaries;
}

/** Read one preset and its designated-version model id. */
export function parsePresetDetail(raw: unknown): PresetInfo | undefined {
	const data = presetData(raw);
	if (!data) return undefined;
	const summary = presetSummaryFrom(data);
	if (!summary) return undefined;
	const version = isRecord(data.designated_version) ? data.designated_version : undefined;
	const versionConfig = version && isRecord(version.config) ? version.config : undefined;
	const modelId = versionConfig ? parsePresetModelId(versionConfig.model) : undefined;
	return modelId ? { ...summary, modelId } : summary;
}

interface AliasModel {
	id: string;
	name: string;
	api?: string;
	baseUrl?: string;
	compat?: { openRouterRouting?: unknown; [key: string]: unknown };
	samplingParams?: { service_tier?: string; [key: string]: unknown };
}

function clearAliasOverrides(base: AliasModel): void {
	if (base.compat) {
		delete base.compat.openRouterRouting;
		if (Object.keys(base.compat).length === 0) delete base.compat;
	}
	if (base.samplingParams) {
		delete base.samplingParams.service_tier;
		if (Object.keys(base.samplingParams).length === 0) delete base.samplingParams;
	}
}

function presetModel<T extends ProviderModelConfig>(preset: PresetInfo, source: T | undefined): T {
	if (!source) {
		const fallback = {
			id: `@preset/${preset.slug}`,
			name: preset.name ?? preset.slug,
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 8192,
		} as unknown as T;
		return fallback;
	}
	const clone = { ...source } as unknown as AliasModel;
	clone.id = `@preset/${preset.slug}`;
	if (preset.name) clone.name = preset.name;
	if (clone.compat) clone.compat = { ...clone.compat };
	if (clone.samplingParams) clone.samplingParams = { ...clone.samplingParams };
	clearAliasOverrides(clone);
	return clone as unknown as T;
}

function sourceFor(
	sourceById: Map<string, ProviderModelConfig>,
	modelId: string,
): ProviderModelConfig | undefined {
	const exact = sourceById.get(modelId);
	if (exact) return exact;
	const stripped = stripRoutingSuffixes(modelId);
	const direct = sourceById.get(stripped);
	if (direct) return direct;
	for (const model of sourceById.values()) {
		if (stripRoutingSuffixes(model.id) === stripped) return model;
	}
	return undefined;
}

function localPresetModel(
	name: string,
	preset: LocalPreset,
	source: ProviderModelConfig | undefined,
	config: OpenRouterConfig,
): ProviderModelConfig {
	const id = `${LOCAL_PRESET_PREFIX}${name}`;
	const base = (
		source
			? { ...source, id, name }
			: {
					id,
					name,
					provider: PROVIDER,
					api: "openai-completions",
					baseUrl: BASE_URL,
					// The model is unknown until the catalog refresh lands, so keep the
					// thinking levels open and let the live catalog narrow them.
					reasoning: true,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128000,
					maxTokens: 8192,
				}
	) as unknown as AliasModel;
	if (base.compat) base.compat = { ...base.compat };
	if (base.samplingParams) base.samplingParams = { ...base.samplingParams };
	clearAliasOverrides(base);
	const compat: Record<string, unknown> = { ...(base.compat ?? {}) };
	const strict = typeof preset.strictTools === "boolean" ? preset.strictTools : config.strictTools;
	const baseStrict = strictBase(compat);
	if (strict !== undefined) compat.supportsStrictMode = strict;
	else if (baseStrict.present) {
		if (baseStrict.value === undefined) delete compat.supportsStrictMode;
		else compat.supportsStrictMode = baseStrict.value;
	}
	delete compat[STRICT_BASE_KEY];
	const routing = wireRouting(localPresetRouting(config, preset));
	const hasRouting = Object.keys(routing).length > 0;
	if (hasRouting) compat.openRouterRouting = routing;
	const tier = localPresetTier(config, preset);
	if (tier !== "auto") base.samplingParams = { ...(base.samplingParams ?? {}), service_tier: tier };
	if ((hasRouting || strict !== undefined || tier !== "auto") && base.api && base.api !== "openai-completions") {
		base.api = "openai-completions";
		if (base.baseUrl) base.baseUrl = openAiBaseUrl(base.baseUrl);
	}
	if (Object.keys(compat).length > 0) base.compat = compat;
	else delete base.compat;
	return base as unknown as ProviderModelConfig;
}

/** Build the hidden physical target model for each local preset. The key is the target id. */
export function localPresetTargets(
	catalog: readonly ProviderModelConfig[],
	config: OpenRouterConfig,
): Map<string, ProviderModelConfig> {
	return new Map(localPresetVirtualModels(catalog, config).map((entry) => [entry.target.id, entry.target]));
}

/** One virtual model definition for a local preset. */
export interface PresetVirtualModel {
	provider: string;
	id: string;
	name: string;
	thinkingLevels: readonly string[];
	contextWindow: number;
	maxTokens: number;
	input: readonly ("text" | "image")[];
	target: ProviderModelConfig;
}

const EXTENDED_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Build the virtual model definitions for the local presets. */
export function localPresetVirtualModels(
	catalog: readonly ProviderModelConfig[],
	config: OpenRouterConfig,
): PresetVirtualModel[] {
	const sourceById = new Map<string, ProviderModelConfig>();
	for (const model of catalog) {
		if (!sourceById.has(model.id)) sourceById.set(model.id, model);
	}
	const result: PresetVirtualModel[] = [];
	for (const [name, preset] of Object.entries(config.localPresets)) {
		const target = localPresetModel(name, preset, sourceFor(sourceById, preset.model), config);
		const reasoning = (target as unknown as { reasoning?: boolean }).reasoning;
		const levels = reasoning ? [...EXTENDED_THINKING_LEVELS] : ["off"];
		const input = ((target as unknown as { input?: string[] }).input ?? ["text"]).filter(
			(item): item is "text" | "image" => item === "text" || item === "image",
		);
		result.push({
			provider: LOCAL_PRESET_PROVIDER,
			id: `${LOCAL_PRESET_PREFIX}${name}`,
			name: `${LOCAL_PRESET_PREFIX}${name}`,
			thinkingLevels: levels,
			contextWindow: (target as unknown as { contextWindow?: number }).contextWindow ?? 0,
			maxTokens: (target as unknown as { maxTokens?: number }).maxTokens ?? 0,
			input: input.length > 0 ? input : ["text"],
			target,
		});
	}
	return result;
}

/** Apply routing settings to catalog models and append preset models. */
export function synthesizeModels(catalog: readonly ProviderModelConfig[], presets: readonly PresetInfo[], config: OpenRouterConfig): ProviderModelConfig[] {
	const catalogIds = new Set(catalog.map((model) => model.id));
	for (const id of [...catalogIds]) catalogIds.add(stripRoutingSuffixes(id));
	const sourceById = new Map<string, ProviderModelConfig>();
	for (const model of catalog) {
		if (!sourceById.has(model.id)) sourceById.set(model.id, model);
	}
	const seen = new Set<string>();
	const models: ProviderModelConfig[] = [];
	for (const model of catalog) {
		const applied = applyModelSettings(model, config, catalogIds);
		if (seen.has(applied.id)) continue;
		seen.add(applied.id);
		models.push(applied);
	}
	for (const preset of presets) {
		if (!preset.slug) continue;
		const id = `@preset/${preset.slug}`;
		if (seen.has(id)) continue;
		const exact = preset.modelId ? sourceById.get(preset.modelId) : undefined;
		const stripped = preset.modelId ? sourceById.get(stripRoutingSuffixes(preset.modelId)) : undefined;
		models.push(applyModelSettings(presetModel(preset, exact ?? stripped), config, catalogIds, { keepId: true }));
		seen.add(id);
	}
	return models;
}

/** Map one row from the decisions model list to a pi classifier entry. */
export function classifierEntryFromDecision(raw: unknown): ProviderModelConfig | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const row = raw as Record<string, unknown>;
	const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : undefined;
	if (!id) return undefined;
	const architecture = (row.architecture ?? {}) as Record<string, unknown>;
	const modalities = Array.isArray(architecture.input_modalities) ? architecture.input_modalities : [];
	const input = modalities.filter((item): item is string => item === "text" || item === "image");
	const pricing = (row.pricing ?? {}) as Record<string, unknown>;
	const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : id;
	const contextWindow = typeof row.context_length === "number" ? row.context_length : 0;
	return {
		id,
		name,
		type: "classifier",
		provider: PROVIDER,
		api: "typesafe-system-one",
		baseUrl: BASE_URL,
		input: input.length > 0 ? input : ["text"],
		contextWindow,
		cost: {
			input: perMillionCost(pricing.prompt),
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		compat: { imageInput: "state-image-urls", sendImageOptInHeader: false },
	} as unknown as ProviderModelConfig;
}

/** Fetch the Decisions model list and map it to pi classifier entries. */
export async function fetchDecisionModels(context: {
	credential?: { type?: string; access?: string; key?: string };
	baseUrl?: string;
	signal?: AbortSignal;
}): Promise<ProviderModelConfig[]> {
	const credential = context.credential;
	const key =
		credential?.type === "oauth"
			? credential.access?.trim() || undefined
			: credential?.key?.trim() || undefined;
	if (!key) return [];
	const base = (context.baseUrl ?? BASE_URL).replace(/\/+$/, "");
	try {
		const response = await fetch(`${base}/models?output_modalities=decisions`, {
			headers: { accept: "application/json", authorization: `Bearer ${key}` },
			signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
		});
		if (!response.ok) return [];
		const body = (await response.json()) as { data?: unknown };
		if (!Array.isArray(body.data)) return [];
		return body.data
			.map((row) => classifierEntryFromDecision(row))
			.filter((entry): entry is ProviderModelConfig => entry !== undefined);
	} catch {
		return [];
	}
}

/** Dollars per token to dollars per million tokens. */
function perMillionCost(value: unknown, fallback = 0): number {
	const text = typeof value === "string" ? value : value == null ? "" : String(value);
	const perToken = Number.parseFloat(text);
	return Number.isFinite(perToken) && perToken >= 0 ? Number((perToken * 1_000_000).toFixed(6)) : fallback;
}

/** Map one OpenRouter pricing block to a pi cost record. */
export function openRouterCost(pricing: Record<string, unknown>): Record<string, unknown> {
	const base = {
		input: perMillionCost(pricing.prompt, 0),
		output: perMillionCost(pricing.completion, 0),
		cacheRead: perMillionCost(pricing.input_cache_read, 0),
		cacheWrite: perMillionCost(pricing.input_cache_write, 0),
	};
	const overrides = Array.isArray(pricing.overrides) ? pricing.overrides : [];
	const tiers = overrides.flatMap((raw) => {
		if (!isRecord(raw)) return [];
		const override = raw;
		if (
			override.min_prompt_tokens === undefined ||
			override.utc_start !== undefined ||
			override.utc_end !== undefined ||
			override.utc_days !== undefined
		) {
			return [];
		}
		return [
			{
				inputTokensAbove: override.min_prompt_tokens,
				input: perMillionCost(override.prompt, base.input),
				output: perMillionCost(override.completion, base.output),
				cacheRead: perMillionCost(override.input_cache_read, base.cacheRead),
				cacheWrite: perMillionCost(override.input_cache_write, base.cacheWrite),
			},
		];
	});
	return tiers.length > 0 ? { ...base, tiers } : base;
}

/** Default max tokens for a live chat row without a completion limit. */
const DEFAULT_LIVE_MAX_TOKENS = 8192;

function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** Map one row from the account model list to a pi chat entry. */
export function chatEntryFromUserModel(raw: unknown): ProviderModelConfig | undefined {
	if (!isRecord(raw)) return undefined;
	const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined;
	if (!id) return undefined;
	const architecture = isRecord(raw.architecture) ? raw.architecture : {};
	const outputModalities = Array.isArray(architecture.output_modalities)
		? architecture.output_modalities
		: Array.isArray(raw.output_modalities)
			? raw.output_modalities
			: [];
	if (!outputModalities.includes("text")) return undefined;
	const inputModalities = Array.isArray(architecture.input_modalities)
		? architecture.input_modalities
		: Array.isArray(raw.input_modalities)
			? raw.input_modalities
			: [];
	const input = inputModalities.filter((item): item is "text" | "image" => item === "text" || item === "image");
	const supportedParameters = Array.isArray(raw.supported_parameters) ? raw.supported_parameters : [];
	const reasoning =
		raw.reasoning === true ||
		isRecord(raw.reasoning) ||
		supportedParameters.includes("reasoning") ||
		supportedParameters.includes("include_reasoning");
	const topProvider = isRecord(raw.top_provider) ? raw.top_provider : {};
	const pricing = isRecord(raw.pricing) ? raw.pricing : {};
	const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id;
	const contextWindow = positiveNumber(topProvider.context_length) ?? positiveNumber(raw.context_length) ?? 0;
	const maxTokens = positiveNumber(topProvider.max_completion_tokens) ?? DEFAULT_LIVE_MAX_TOKENS;
	return {
		id,
		name,
		type: "chat",
		provider: PROVIDER,
		api: "openai-completions",
		baseUrl: BASE_URL,
		reasoning,
		input: input.length > 0 ? input : ["text"],
		contextWindow,
		maxTokens,
		cost: openRouterCost(pricing),
	} as unknown as ProviderModelConfig;
}

/** Map one row from the images model list to a pi image model entry. */
export function imageEntryFromImage(raw: unknown): ProviderModelConfig | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const row = raw as Record<string, unknown>;
	const id = typeof row.id === "string" && row.id.trim() ? row.id.trim() : undefined;
	if (!id) return undefined;
	const architecture = isRecord(row.architecture) ? row.architecture : {};
	const inputModalities = Array.isArray(architecture.input_modalities)
		? architecture.input_modalities
		: Array.isArray(row.input_modalities)
			? row.input_modalities
			: [];
	const outputModalities = Array.isArray(architecture.output_modalities)
		? architecture.output_modalities
		: Array.isArray(row.output_modalities)
			? row.output_modalities
			: [];
	const input = inputModalities.filter((item): item is "text" | "image" => item === "text" || item === "image");
	const output = outputModalities.filter((item): item is "text" | "image" => item === "text" || item === "image");
	const name = typeof row.name === "string" && row.name.trim() ? row.name.trim() : id;
	return {
		id,
		name,
		type: "image",
		provider: PROVIDER,
		api: output.includes("text") ? "openrouter-chat-images" : "openrouter-images",
		baseUrl: BASE_URL,
		input: input.length > 0 ? input : ["text"],
		output: output.length > 0 ? output : ["image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, imageOutput: 0 },
	} as unknown as ProviderModelConfig;
}

/** Fetch the images model list and map it to pi image model entries. */
export async function fetchImageModels(context: {
	credential?: { type?: string; access?: string; key?: string };
	baseUrl?: string;
	signal?: AbortSignal;
}): Promise<ProviderModelConfig[]> {
	const credential = context.credential;
	const key =
		credential?.type === "oauth"
			? credential.access?.trim() || undefined
			: credential?.key?.trim() || undefined;
	if (!key) return [];
	const base = (context.baseUrl ?? BASE_URL).replace(/\/+$/, "");
	try {
		const response = await fetch(`${base}/images/models`, {
			headers: { accept: "application/json", authorization: `Bearer ${key}` },
			signal: context.signal ? AbortSignal.any([context.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
		});
		if (!response.ok) return [];
		const body = (await response.json()) as { data?: unknown };
		if (!Array.isArray(body.data)) return [];
		return body.data
			.map((row) => imageEntryFromImage(row))
			.filter((entry): entry is ProviderModelConfig => entry !== undefined);
	} catch {
		return [];
	}
}

/** Union the live image list with static entries. A live entry wins on id. */
export function mergeImageModels(
	staticModels: readonly ProviderModelConfig[],
	liveModels: readonly ProviderModelConfig[],
	storedModels: readonly ProviderModelConfig[] = [],
): ProviderModelConfig[] {
	const library = new Map<string, ProviderModelConfig>();
	for (const model of staticModels) {
		if (!library.has(model.id)) library.set(model.id, model);
	}
	for (const model of storedModels) {
		if (!library.has(model.id)) library.set(model.id, model);
	}
	const known = new Set(liveModels.map((model) => model.id));
	const merged = liveModels.map((row) => {
		const source = library.get(row.id) as
			| { cost?: unknown; inputLimits?: unknown }
			| undefined;
		if (!source) return row;
		const next: Record<string, unknown> = { ...(row as unknown as Record<string, unknown>) };
		if (source.cost !== undefined) next.cost = { ...(source.cost as Record<string, unknown>) };
		if (source.inputLimits !== undefined) next.inputLimits = source.inputLimits;
		return next as unknown as ProviderModelConfig;
	});
	return [...merged, ...staticModels.filter((model) => !known.has(model.id))];
}

/** Build the image list: live entries, else stored entries, plus static entries. */
export function imageModels(
	nonChat: readonly ProviderModelConfig[],
	liveImages: readonly ProviderModelConfig[],
	stored: readonly ProviderModelConfig[],
): ProviderModelConfig[] {
	const staticImages = nonChat.filter((model) => (model as { type?: string }).type === "image");
	const storedImages = stored.filter((model) => (model as { type?: string }).type === "image");
	return mergeImageModels(staticImages, liveImages.length > 0 ? liveImages : storedImages, storedImages);
}

/** Union the live classifier list with static entries. A live entry wins on id. */
export function mergeClassifierModels(
	staticModels: readonly ProviderModelConfig[],
	liveModels: readonly ProviderModelConfig[],
): ProviderModelConfig[] {
	const known = new Set(liveModels.map((model) => model.id));
	return [...liveModels, ...staticModels.filter((model) => !known.has(model.id))];
}

/** Build the classifier list: live entries, else stored entries, plus static entries. */
export function classifierModels(
	nonChat: readonly ProviderModelConfig[],
	liveClassifiers: readonly ProviderModelConfig[],
	stored: readonly ProviderModelConfig[],
): ProviderModelConfig[] {
	const staticClassifiers = nonChat.filter((model) => {
		const type = (model as { type?: string }).type;
		return type === "classifier" || (type !== undefined && type !== "chat");
	});
	const storedClassifiers = stored.filter((model) => (model as { type?: string }).type === "classifier");
	return mergeClassifierModels(staticClassifiers, liveClassifiers.length > 0 ? liveClassifiers : storedClassifiers);
}

/** Append stored chat models that the live catalog lacks. Catalog entries win. */
export function mergeStoredChatModels(catalog: readonly ProviderModelConfig[], stored: readonly ProviderModelConfig[]): ProviderModelConfig[] {
	const known = new Set(catalog.map((model) => stripRoutingSuffixes(model.id)));
	const merged = [...catalog];
	for (const model of stored) {
		if (model.id.startsWith("@preset/") || model.id.startsWith(LOCAL_PRESET_PREFIX)) continue;
		const type = (model as { type?: string }).type;
		if (type && type !== "chat") continue;
		const canonical = stripRoutingSuffixes(model.id);
		if (known.has(canonical)) continue;
		known.add(canonical);
		merged.push(model);
	}
	return merged;
}

/** Reapply routing settings to stored models, including preset entries. */
export function reapplyStoredModels(models: readonly ProviderModelConfig[], config: OpenRouterConfig): ProviderModelConfig[] {
	const catalogIds = new Set(models.map((model) => model.id));
	return models.map((model) => {
		const type = (model as { type?: string }).type;
		if (type && type !== "chat") return model;
		if (model.id.startsWith(LOCAL_PRESET_PREFIX)) return model;
		if (model.id.startsWith("@preset/")) return applyModelSettings(model, config, catalogIds, { keepId: true });
		return applyModelSettings(model, config, catalogIds);
	});
}

/** Build the offline model list from stored models and the last preset list. */
export function offlineModels(stored: readonly ProviderModelConfig[], presets: readonly PresetInfo[], config: OpenRouterConfig): ProviderModelConfig[] {
	const presetModels = stored.filter((model) => model.id.startsWith("@preset/"));
	const storedChat = stored.filter((model) => {
		if (model.id.startsWith("@preset/")) return false;
		if (model.id.startsWith(LOCAL_PRESET_PREFIX)) return false;
		const type = (model as { type?: string }).type;
		return !type || type === "chat";
	});
	const reapplied = reapplyStoredModels(storedChat, config);
	const generated = synthesizeModels(reapplied, presets, config);
	const storedPresetById = new Map(reapplyStoredModels(presetModels, config).map((model) => [model.id, model]));
	const synthesized = generated.map((model) => storedPresetById.get(model.id) ?? model);
	for (const presetModel of storedPresetById.values()) {
		if (!synthesized.some((model) => model.id === presetModel.id)) synthesized.push(presetModel);
	}
	return synthesized;
}

/** Read the settings file shim used by the sync and async readers. */
export function settingsPath(): string {
	const dir = process.env.PI_CODING_AGENT_DIR?.trim();
	return join(dir || join(homedir(), ".pi", "agent"), "settings.json");
}

async function readSettings(): Promise<Record<string, unknown>> {
	try {
		const text = await readFile(settingsPath(), "utf8");
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? (parsed as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** Read the OpenRouter settings block. */
export async function loadConfig(): Promise<OpenRouterConfig> {
	const settings = await readSettings();
	return normalizeConfig(settings.openrouter);
}

/** Read the OpenRouter settings block without async calls. */
export function loadConfigSync(): OpenRouterConfig {
	try {
		const text = readFileSync(settingsPath(), "utf8");
		const parsed: unknown = JSON.parse(text);
		return normalizeConfig(isRecord(parsed) ? (parsed as Record<string, unknown>).openrouter : undefined);
	} catch {
		return normalizeConfig(undefined);
	}
}

/** Save the OpenRouter settings block and keep every other settings key. */
export async function saveConfig(config: OpenRouterConfig): Promise<void> {
	const normalized = normalizeConfig(config);
	const settings = await readSettings();
	settings.openrouter = normalized;
	if (Array.isArray(settings.enabledModels)) {
		const [anchored] = anchorEnabledModels(settings.enabledModels, normalized);
		const [synced] = syncLocalPresetPatterns(anchored, Object.keys(normalized.localPresets));
		settings.enabledModels = synced;
	}
	const path = settingsPath();
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
}

/** Anchor exact OpenRouter patterns so one scoped model matches its variants. */
export function anchorEnabledModels(patterns: unknown, _config: OpenRouterConfig): [unknown, number] {
	if (!Array.isArray(patterns)) return [patterns, 0];
	let changed = 0;
	const next = patterns.map((pattern) => {
		if (typeof pattern !== "string") return pattern;
		if (!pattern.startsWith("openrouter/")) return pattern;
		const rest = pattern.slice("openrouter/".length);
		if (rest.startsWith("@preset/") || rest.startsWith(LOCAL_PRESET_PREFIX)) return pattern;
		if (rest.includes("{")) return pattern;
		const anchored = `openrouter/${stripRoutingSuffixes(rest)}{,:*}`;
		if (anchored !== pattern) changed++;
		return anchored;
	});
	return [next, changed];
}

/** Add a pattern for each new local preset and drop exact patterns for removed presets. */
export function syncLocalPresetPatterns(patterns: unknown, names: readonly string[]): [unknown, number] {
	if (!Array.isArray(patterns)) return [patterns, 0];
	const known = new Set(names);
	const forms = (name: string) => [
		`${LOCAL_PRESET_PROVIDER}/${LOCAL_PRESET_PREFIX}${name}`,
		`${LOCAL_PRESET_PROVIDER}/${LOCAL_PRESET_PREFIX}${name}{,:*}`,
	];
	const prefixes = [`${LOCAL_PRESET_PROVIDER}/${LOCAL_PRESET_PREFIX}`, `${PROVIDER}/${LOCAL_PRESET_PREFIX}`];
	let changed = 0;
	const next: unknown[] = [];
	for (const pattern of patterns) {
		const prefix = typeof pattern === "string" ? prefixes.find((item) => pattern.startsWith(item)) : undefined;
		if (prefix !== undefined && typeof pattern === "string") {
			const rest = pattern.slice(prefix.length);
			const exact = rest.endsWith("{,:*}") ? rest.slice(0, -"{,:*}".length) : rest;
			if (!/[*?[\]{}]/.test(exact) && !known.has(exact)) {
				changed++;
				continue;
			}
			if (prefix !== prefixes[0]) {
				changed++;
				next.push(`${LOCAL_PRESET_PROVIDER}/${LOCAL_PRESET_PREFIX}${pattern.slice(prefix.length)}`);
				continue;
			}
		}
		next.push(pattern);
	}
	for (const name of names) {
		const wanted = forms(name);
		if (wanted.some((form) => next.includes(form))) continue;
		next.push(wanted[1]);
		changed++;
	}
	return [next, changed];
}
