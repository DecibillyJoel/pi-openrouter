/**
 * OpenRouter tool: let the agent call any OpenRouter REST route directly with
 * the credential that the harness already stores.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { createOpenRouterProvider, visibleChatModels } from "./catalog.js";
import {
	BASE_URL,
	LOCAL_PRESET_PROVIDER,
	PROVIDER,
	REQUEST_TIMEOUT_MS,
	ROUTING_SUFFIXES,
	SERVICE_TIERS,
	anchorEnabledModels,
	loadConfig,
	normalizeConfig,
	normalizeLocalPresets,
	normalizeRouting,
	normalizeSuffix,
	requestModelId,
	saveConfig,
	settingsPath,
	stripRoutingSuffixes,
	syncLocalPresetPatterns,
	type OpenRouterConfig,
	type ServiceTier,
} from "./config.js";
import { requestJson } from "./http.js";
import { bindVirtualPresets, syncVirtualPresets } from "./presets.js";
import { correctedOutputLimit, type ModelTokenLimits } from "./request-params.js";
import {
	StickyEntryType,
	applyStickyHeader,
	isNoAllowedProvidersError,
	readStickyState,
	routeSlugForPayload,
	stickyKey,
} from "./unstick.js";
import {
	eligibleEndpoints,
	parseEndpoints,
	rerouteOptions,
	resolveRouteTarget,
	slugMatches,
	type EndpointInfo,
	type RerouteOption,
	type RouteTarget,
} from "./reroute.js";
import {
	editLocalPresets,
	editRouting,
	editRoutingMap,
	editStringMap,
	searchableList,
	strictRows,
	valueRows,
	type ListRow,
} from "./ui.js";

const DESCRIPTION =
	"Call an OpenRouter REST route with the stored API key. " +
	`Paths are relative to ${BASE_URL}, for example "models", "credits", or "chat/completions". ` +
	"For example: list the text models with path \"models\". Read the remaining credit with path \"credits\".";

type RerouteContext = Pick<ExtensionContext, "model" | "modelRegistry" | "sessionManager" | "ui" | "getContextUsage">;
type RouteModel = { provider?: string; id?: string; reasoning?: boolean } | undefined;

const MODEL_REQUEST_FIELDS = [
	"contextWindow",
	"maxTokens",
	"api",
	"baseUrl",
	"reasoning",
	"thinkingLevelMap",
	"compat",
	"samplingParams",
	"samplingParamsByThinkingLevel",
	"input",
] as const;

function requestFieldsChanged(current: unknown, fresh: unknown): boolean {
	const currentModel = current as Record<string, unknown>;
	const freshModel = fresh as Record<string, unknown>;
	return MODEL_REQUEST_FIELDS.some(
		(field) => JSON.stringify(currentModel[field]) !== JSON.stringify(freshModel[field]),
	);
}

/** Replace a stale session model object with the refreshed registry model. */
async function reconcileActiveModel(
	pi: ExtensionAPI,
	ctx: Pick<ExtensionContext, "model" | "modelRegistry">,
): Promise<void> {
	const current = ctx.model;
	if (!current) return;
	if (current.provider !== PROVIDER && current.provider !== LOCAL_PRESET_PROVIDER) return;
	const fresh = ctx.modelRegistry?.find?.(current.provider, current.id);
	if (!fresh || !requestFieldsChanged(current, fresh)) return;
	if (typeof pi.setModel !== "function") return;
	await pi.setModel(fresh);
}

function routeForTarget(target: RouteTarget, option: RerouteOption) {
	return {
		slug: option.value,
		model: target.model,
		provider: option.endpoint.providerName,
		...(target.preset ? { preset: target.preset } : {}),
		tier: target.tier,
	};
}

function routeMatchesTarget(route: { model: string; preset?: string; tier?: string }, target: RouteTarget): boolean {
	if (route.model !== target.model) return false;
	if (route.preset !== target.preset) return false;
	return route.tier === target.tier;
}

async function fetchModelEndpoints(ctx: RerouteContext, modelId: string): Promise<EndpointInfo[]> {
	const key = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER);
	const payload = await requestJson<unknown>("GET", `/models/${modelId}/endpoints`, {
		baseUrl: BASE_URL,
		timeoutMs: REQUEST_TIMEOUT_MS,
		key,
	});
	return parseEndpoints(payload);
}

type RerouteResult = "applied" | "no-target" | "no-sort" | "no-eligible";

async function rerouteAndAppend(
	pi: ExtensionAPI,
	ctx: RerouteContext,
	config: OpenRouterConfig,
	generation: number,
	model?: RouteModel,
): Promise<RerouteResult> {
	const target = resolveRouteTarget(model ?? ctx.model, config);
	if (!target) return "no-target";
	if (!target.routing.sort) return "no-sort";
	const endpoints = await fetchModelEndpoints(ctx, target.model);
	const usage = typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
	const promptTokens = typeof usage?.tokens === "number" && usage.tokens > 0 ? usage.tokens : undefined;
	const options = rerouteOptions(endpoints, target, { promptTokens });
	if (options.length === 0) return "no-eligible";
	const option = options[0];
	pi.appendEntry(StickyEntryType, {
		generation,
		route: routeForTarget(target, option),
	});
	ctx.ui.notify(`OpenRouter rerouted to ${option.label} with sticky key -u${generation}.`, "info");
	return "applied";
}

async function autoReroute(pi: ExtensionAPI, ctx: RerouteContext, config: OpenRouterConfig): Promise<void> {
	const state = readStickyState(ctx.sessionManager?.getBranch?.() ?? []);
	const generation = state.generation + 1;
	try {
		const result = await rerouteAndAppend(pi, ctx, config, generation);
		if (result === "no-eligible") {
			ctx.ui.notify("OpenRouter auto reroute: no eligible provider. The current routing stays.", "warning");
		} else if (result === "no-sort" && state.route) {
			pi.appendEntry(StickyEntryType, { generation });
			ctx.ui.notify(
				"OpenRouter auto reroute skipped: no sort is configured or implied. Cleared the provider pin.",
				"info",
			);
		}
	} catch (error) {
		ctx.ui.notify(
			`OpenRouter auto reroute failed: ${error instanceof Error ? error.message : String(error)}`,
			"warning",
		);
	}
}

const MAX_AUTO_UNSTICK_ATTEMPTS = 3;

function nextStickyGeneration(ctx: RerouteContext): number {
	return readStickyState(ctx.sessionManager?.getBranch?.() ?? []).generation + 1;
}

/** Rotate the sticky key, and reroute automatically when autoReroute is enabled. */
async function unstickSession(
	pi: ExtensionAPI,
	ctx: RerouteContext,
	config: OpenRouterConfig,
	model?: RouteModel,
): Promise<void> {
	const generation = nextStickyGeneration(ctx);
	if (config.autoReroute) {
		try {
			const result = await rerouteAndAppend(pi, ctx, config, generation, model);
			if (result === "applied") return;
			if (result === "no-eligible") {
				ctx.ui.notify(
					"OpenRouter auto reroute found no eligible provider. Rotating the sticky key only.",
					"warning",
				);
			}
		} catch (error) {
			ctx.ui.notify(
				`OpenRouter reroute failed: ${error instanceof Error ? error.message : String(error)}. Rotated the sticky key only.`,
				"warning",
			);
		}
	}
	pi.appendEntry(StickyEntryType, { generation });
	ctx.ui.notify(
		`OpenRouter sticky key rotated to -u${generation}. The next request picks a fresh provider.`,
		"info",
	);
}

/** Recheck the active route pin against the saved settings and rotate it when it is invalid. */
async function validateActiveRoute(pi: ExtensionAPI, ctx: RerouteContext, config: OpenRouterConfig): Promise<void> {
	const target = resolveRouteTarget(ctx.model, config);
	if (!target) return;
	const state = readStickyState(ctx.sessionManager?.getBranch?.() ?? []);
	if (!state.route) return;
	const slug = routeSlugForPayload(state.route, target.model);
	if (!slug) return;
	let endpoints: EndpointInfo[];
	try {
		endpoints = await fetchModelEndpoints(ctx, target.model);
	} catch (error) {
		ctx.ui.notify(
			`OpenRouter could not validate the current provider pin: ${error instanceof Error ? error.message : String(error)}`,
			"warning",
		);
		return;
	}
	const usage = typeof ctx.getContextUsage === "function" ? ctx.getContextUsage() : undefined;
	const promptTokens = typeof usage?.tokens === "number" && usage.tokens > 0 ? usage.tokens : undefined;
	const stillEligible = eligibleEndpoints(endpoints, target, { promptTokens }).some((endpoint) =>
		slugMatches(slug, endpoint.tag),
	);
	if (stillEligible) return;
	ctx.ui.notify(`OpenRouter route pin ${slug} is not eligible for the saved settings.`, "warning");
	await unstickSession(pi, ctx, config);
}

export default function (pi: ExtensionAPI) {
	const handledErrorEntries = new Set<string>();
	let autoUnstickAttempts = 0;

	pi.registerTool({
		name: "openrouter_request",
		label: "OpenRouter Request",
		description: DESCRIPTION,
		parameters: Type.Object({
			method: Type.Union([Type.Literal("GET"), Type.Literal("POST")], {
				description: "HTTP method. Use GET for reads and POST for writes.",
			}),
			path: Type.String({
				description: "Route relative to the OpenRouter base URL. A leading slash is optional.",
			}),
			body: Type.Optional(Type.Unknown({ description: "JSON body for a POST request." })),
		}),
		annotations: { openWorldHint: true },
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const key = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER);
			const result = await requestJson(params.method, params.path, {
				baseUrl: BASE_URL,
				timeoutMs: REQUEST_TIMEOUT_MS,
				body: params.body,
				signal,
				key,
			});
			const body =
				result === undefined ? "" : typeof result === "string" ? result : JSON.stringify(result, null, 2);
			const text = body.trim() ? body : "(empty response body)";
			return { content: [{ type: "text" as const, text }], details: {} };
		},
	});

	pi.registerProvider(createOpenRouterProvider());
	bindVirtualPresets(pi, visibleChatModels());

	pi.on("before_provider_request", async (event, ctx) => {
		const payload = event.payload;
		if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
		const model = (payload as { model?: unknown }).model;
		if (typeof model !== "string") return undefined;
		const provider = ctx.model?.provider;
		if (ctx.model && provider !== PROVIDER && provider !== LOCAL_PRESET_PROVIDER) return undefined;
		const config = await loadConfig();
		const ids = new Set<string>();
		for (const entry of visibleChatModels()) {
			ids.add(entry.id);
			ids.add(stripRoutingSuffixes(entry.id));
		}
		const next = requestModelId(model, config, ids);
		const result: Record<string, unknown> = { ...(payload as Record<string, unknown>) };
		let changed = false;
		if (next !== model) {
			result.model = next;
			changed = true;
		}
		if (ctx.model) {
			const fresh = ctx.modelRegistry?.find?.(ctx.model.provider, ctx.model.id);
			if (fresh) {
				const corrected = correctedOutputLimit(
					result,
					ctx.model as unknown as ModelTokenLimits,
					fresh as unknown as ModelTokenLimits,
				);
				if (corrected) {
					result[corrected.key] = corrected.value;
					changed = true;
				}
			}
		}
		const state = readStickyState(ctx.sessionManager?.getBranch?.() ?? []);
		const slug = routeSlugForPayload(state.route, next);
		if (slug) {
			const existing =
				typeof result.provider === "object" && result.provider !== null && !Array.isArray(result.provider)
					? (result.provider as Record<string, unknown>)
					: {};
			// An endpoint pin uses `only`. A priority endpoint outranks a default endpoint
			// when `service_tier` is set, so `order` alone does not pin a default endpoint.
			result.provider = { ...existing, only: [slug] };
			changed = true;
		}
		return changed ? result : undefined;
	});

	pi.on("session_start", async (_event, ctx) => {
		handledErrorEntries.clear();
		autoUnstickAttempts = 0;
		try {
			const config = await loadConfig();
			const provider = ctx.model?.provider;
			if (config.autoReroute && (provider === PROVIDER || provider === LOCAL_PRESET_PROVIDER)) {
				await autoReroute(pi, ctx, config);
			}
		} catch {
			// Automatic reroute is best effort. A failed fetch keeps the current routing.
		}
		try {
			await ctx.modelRegistry.refresh({ providers: [PROVIDER], allowNetwork: true, force: true });
		} catch {
			// A failed refresh keeps the stored catalog. The guards still work with it.
		}
		try {
			const entries = ctx.sessionManager?.getBranch?.() ?? [];
			for (let index = entries.length - 1; index >= 0; index--) {
				const entry = entries[index];
				if (entry.type !== "model_change") continue;
				if (entry.provider === PROVIDER) {
					const canonical = stripRoutingSuffixes(entry.modelId);
					if (canonical !== entry.modelId) {
						const model = ctx.modelRegistry.find(PROVIDER, canonical);
						if (model) await pi.setModel(model);
					}
				}
				break;
			}
		} catch {
			// A missing registry or model keeps the stored session model.
		}
		try {
			await reconcileActiveModel(pi, ctx);
		} catch {
			// A failed model update keeps the stored session model.
		}
		try {
			const path = settingsPath();
			const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
			if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return;
			const settings = parsed as Record<string, unknown>;
			const config = await loadConfig();
			const [anchored, anchoredCount] = anchorEnabledModels(settings.enabledModels, config);
			const [synced, syncedCount] = syncLocalPresetPatterns(anchored, Object.keys(config.localPresets));
			if (anchoredCount + syncedCount > 0) {
				settings.enabledModels = synced;
				await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
			}
			const catalog = visibleChatModels();
			syncVirtualPresets(config, catalog.length > 0 ? catalog : undefined, true);
		} catch {
			// Anchoring is best effort. The next settings save anchors the patterns.
		}
	});

	pi.on("before_provider_headers", async (event, ctx) => {
		const provider = ctx.model?.provider;
		if (provider !== PROVIDER && provider !== LOCAL_PRESET_PROVIDER) return;
		const generation = readStickyState(ctx.sessionManager?.getBranch?.() ?? []).generation;
		if (generation <= 0) return;
		const sessionId = ctx.sessionManager?.getSessionId?.();
		if (!sessionId) return;
		applyStickyHeader(event.headers, stickyKey(sessionId, generation), true);
	});

	pi.on("before_agent_start", () => {
		autoUnstickAttempts = 0;
	});

	pi.on("turn_end", async (event, ctx) => {
		const message = event.message;
		if (message.role !== "assistant") return;
		if (message.stopReason !== "error") {
			autoUnstickAttempts = 0;
			return;
		}
		if (!isNoAllowedProvidersError(message.errorMessage)) return;
		const provider = ctx.model?.provider;
		if (provider !== PROVIDER && provider !== LOCAL_PRESET_PROVIDER) return;
		if (!event.messageEntryId || handledErrorEntries.has(event.messageEntryId)) return;
		if (autoUnstickAttempts >= MAX_AUTO_UNSTICK_ATTEMPTS) return;
		autoUnstickAttempts++;
		handledErrorEntries.add(event.messageEntryId);
		try {
			const config = await loadConfig();
			ctx.ui.notify("OpenRouter no allowed providers: running automatic /unstick.", "warning");
			await unstickSession(pi, ctx, config);
		} catch (error) {
			ctx.ui.notify(
				`OpenRouter automatic /unstick failed: ${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		}
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome !== "error") return;
		const branch = ctx.sessionManager?.getBranch?.() ?? [];
		for (let index = branch.length - 1; index >= 0; index--) {
			const entry = branch[index];
			if (entry.type !== "message") continue;
			const message = entry.message;
			if (message.role !== "assistant") return;
			if (message.stopReason !== "error" || !isNoAllowedProvidersError(message.errorMessage)) return;
			if (!handledErrorEntries.has(entry.id)) return;
			return {
				entries: [...event.entries, { type: "context_edit", targetId: entry.id, replacement: null }],
				continue: true,
			};
		}
	});

	pi.on("model_select", async (event, ctx) => {
		try {
			const state = readStickyState(ctx.sessionManager?.getBranch?.() ?? []);
			if (!state.route) return;
			const config = await loadConfig();
			const model = event.model ?? ctx.model;
			const next = resolveRouteTarget(model, config);
			if (next && routeMatchesTarget(state.route, next)) return;
			if (next) {
				ctx.ui.notify(
					`OpenRouter model or preset changed. The pin ${state.route.slug} was cleared.`,
					"info",
				);
				await unstickSession(pi, ctx, config, model);
				return;
			}
			pi.appendEntry(StickyEntryType, { generation: state.generation });
			ctx.ui.notify(`OpenRouter model changed. The pin ${state.route.slug} was cleared.`, "info");
		} catch {
			// A missing model or config keeps the stored route pin.
		}
	});

	pi.registerCommand("unstick", {
		description: "Rotate the OpenRouter sticky routing key for this session, and reroute automatically when autoReroute is enabled",
		handler: async (_args, ctx) => {
			try {
				const config = await loadConfig();
				await unstickSession(pi, ctx, config);
			} catch (error) {
				ctx.ui.notify(
					`OpenRouter reroute failed: ${error instanceof Error ? error.message : String(error)}. Rotated the sticky key only.`,
					"warning",
				);
				const generation = nextStickyGeneration(ctx);
				pi.appendEntry(StickyEntryType, { generation });
				ctx.ui.notify(
					`OpenRouter sticky key rotated to -u${generation}. The next request picks a fresh provider.`,
					"info",
				);
			}
		},
	});

	pi.registerCommand("reroute", {
		description: "Pick an OpenRouter provider endpoint for this session from the top eligible endpoints",
		handler: async (_args, ctx) => {
			try {
				const config = await loadConfig();
				const target = resolveRouteTarget(ctx.model, config);
				if (!target) {
					ctx.ui.notify("OpenRouter reroute: no local preset or OpenRouter model is selected.", "warning");
					return;
				}
				const endpoints = await fetchModelEndpoints(ctx, target.model);
				const usage = ctx.getContextUsage();
				const options = rerouteOptions(endpoints, target, {
					promptTokens: typeof usage?.tokens === "number" && usage.tokens > 0 ? usage.tokens : undefined,
					balancedFallback: target.routing.sort === undefined,
				});
				if (options.length === 0) {
					ctx.ui.notify(`OpenRouter reroute: no eligible provider for ${target.model}.`, "warning");
					return;
				}
				const picked = await searchableList(
					ctx,
					`Reroute ${target.model}`,
					options.map(({ value, label, detail }) => ({ value, label, detail })),
				);
				if (picked === undefined) return;
				const option = options.find((item) => item.value === picked);
				if (!option) return;
				const generation = readStickyState(ctx.sessionManager?.getBranch?.() ?? []).generation + 1;
				pi.appendEntry(StickyEntryType, {
					generation,
					route: routeForTarget(target, option),
				});
				ctx.ui.notify(
					`OpenRouter pinned ${option.label} with sticky key -u${generation}. The pin stays until the next /reroute, /unstick, model change, or auto-reroute reload.`,
					"info",
				);
			} catch (error) {
				ctx.ui.notify(
					`OpenRouter reroute failed: ${error instanceof Error ? error.message : String(error)}`,
					"warning",
				);
			}
		},
	});

	pi.registerCommand("openrouter", {
		description: "Configure OpenRouter suffixes, service tiers, provider routing, strict tools, and local presets",
		handler: async (_args, ctx) => {
			try {
				await runOpenRouterCommand(pi, ctx);
			} catch (error) {
				ctx.ui.notify(
					`OpenRouter routing error: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			}
		},
	});
}

const SETTINGS_SUFFIXES = ["", ...ROUTING_SUFFIXES, ":free"] as const;

function suffixRows(): ListRow[] {
	return SETTINGS_SUFFIXES.map((value) => ({
		value,
		label: value === "" ? "(none)" : value,
	}));
}

function countOf(map: object): number {
	return Object.keys(map).length;
}

function booleanMapToText(map: Record<string, boolean>): Record<string, string> {
	const result: Record<string, string> = {};
	for (const [key, value] of Object.entries(map)) result[key] = String(value);
	return result;
}

function textMapToBoolean(map: Record<string, string>): Record<string, boolean> {
	const result: Record<string, boolean> = {};
	for (const [key, value] of Object.entries(map)) {
		if (value === "true") result[key] = true;
		else if (value === "false") result[key] = false;
	}
	return result;
}

function summaryText(config: OpenRouterConfig): string {
	return [
		"OpenRouter routing",
		`Default suffix: ${config.defaultSuffix || "(none)"}`,
		`Service tier: ${config.serviceTier}`,
		`Routing fields: ${countOf(config.routing)}`,
		`Per-model suffixes: ${countOf(config.modelSuffixes)}`,
		`Per-model service tiers: ${countOf(config.modelServiceTiers)}`,
		`Per-model routing: ${countOf(config.modelRouting)}`,
		`Strict tools: ${config.strictTools === undefined ? "default" : config.strictTools ? "on" : "off"}`,
		`Per-model strict tools: ${countOf(config.modelStrictTools)}`,
		`Local presets: ${countOf(config.localPresets)}`,
		`Auto reroute: ${config.autoReroute ? "on" : "off"}`,
	].join("\n");
}

async function refreshModels(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
	const result = await ctx.modelRegistry.refresh({
		providers: [PROVIDER],
		allowNetwork: true,
		force: true,
	});
	if (result.errors.size > 0) {
		const first = [...result.errors.values()][0];
		ctx.ui.notify(`OpenRouter refresh failed: ${first.message}`, "warning");
		return;
	}
	try {
		await reconcileActiveModel(pi, ctx);
	} catch {
		// A failed model update keeps the stored session model.
	}
	ctx.ui.notify("OpenRouter models refreshed.", "info");
}

async function runOpenRouterCommand(pi: ExtensionAPI, ctx: ExtensionCommandContext): Promise<void> {
	if (!ctx.hasUI) {
		ctx.ui.notify(summaryText(await loadConfig()));
		return;
	}
	let config = await loadConfig();
	const commit = async (): Promise<void> => {
		await saveConfig(config);
		await refreshModels(pi, ctx);
		syncVirtualPresets(config, visibleChatModels());
		await validateActiveRoute(pi, ctx, config);
	};
	while (true) {
		config = normalizeConfig(config);
		const rows: ListRow[] = [
			{ value: "default-suffix", label: `Default suffix: ${config.defaultSuffix || "(none)"}` },
			{ value: "service-tier", label: `Service tier: ${config.serviceTier}` },
			{ value: "routing", label: `Routing fields (${countOf(config.routing)})` },
			{ value: "model-suffixes", label: `Per-model suffixes (${countOf(config.modelSuffixes)})` },
			{ value: "model-tiers", label: `Per-model service tiers (${countOf(config.modelServiceTiers)})` },
			{
				value: "strict-tools",
				label: `Strict tools: ${config.strictTools === undefined ? "default" : config.strictTools ? "on" : "off"}`,
			},
			{ value: "model-routing", label: `Per-model routing (${countOf(config.modelRouting)})` },
			{ value: "model-strict-tools", label: `Per-model strict tools (${countOf(config.modelStrictTools)})` },
			{ value: "local-presets", label: `Local presets (${countOf(config.localPresets)})` },
			{ value: "auto-reroute", label: `Auto reroute: ${config.autoReroute ? "on" : "off"}` },
			{ value: "refresh", label: "Refresh models" },
			{ value: "done", label: "Done" },
		];
		const choice = await searchableList(ctx, "OpenRouter routing", rows);
		if (choice === undefined || choice === "done") return;
		if (choice === "refresh") {
			await refreshModels(pi, ctx);
			continue;
		}
		if (choice === "default-suffix") {
			const picked = await searchableList(ctx, "Default suffix", suffixRows());
			if (picked === undefined) continue;
			config = { ...config, defaultSuffix: normalizeSuffix(picked) };
			await commit();
			continue;
		}
		if (choice === "service-tier") {
			const picked = await searchableList(ctx, "Service tier", valueRows([...SERVICE_TIERS]));
			if (picked === undefined) continue;
			config = { ...config, serviceTier: picked as ServiceTier };
			await commit();
			continue;
		}
		if (choice === "routing") {
			const next = await editRouting(ctx, "Routing", config.routing, false);
			if (next === undefined) continue;
			config = { ...config, routing: normalizeRouting(next) };
			await commit();
			continue;
		}
		if (choice === "model-suffixes") {
			const next = await editStringMap(ctx, "Per-model suffixes", config.modelSuffixes, () => suffixRows());
			if (JSON.stringify(next) === JSON.stringify(config.modelSuffixes)) continue;
			config = { ...config, modelSuffixes: next };
			await commit();
			continue;
		}
		if (choice === "model-tiers") {
			const next = await editStringMap(ctx, "Per-model service tiers", config.modelServiceTiers, () =>
				valueRows([...SERVICE_TIERS]),
			);
			if (JSON.stringify(next) === JSON.stringify(config.modelServiceTiers)) continue;
			config = { ...config, modelServiceTiers: next as Record<string, ServiceTier> };
			await commit();
			continue;
		}
		if (choice === "model-routing") {
			const next = await editRoutingMap(ctx, "Per-model routing", config.modelRouting);
			if (JSON.stringify(next) === JSON.stringify(config.modelRouting)) continue;
			config = { ...config, modelRouting: next };
			await commit();
			continue;
		}
		if (choice === "strict-tools") {
			const picked = await searchableList(ctx, "Strict tools", strictRows());
			if (picked === undefined) continue;
			const next: OpenRouterConfig = { ...config };
			if (picked === "") delete next.strictTools;
			else next.strictTools = picked === "true";
			config = next;
			await commit();
			continue;
		}
		if (choice === "model-strict-tools") {
			const edited = await editStringMap(ctx, "Per-model strict tools", booleanMapToText(config.modelStrictTools), () =>
				strictRows(),
			);
			if (JSON.stringify(edited) === JSON.stringify(booleanMapToText(config.modelStrictTools))) continue;
			config = { ...config, modelStrictTools: textMapToBoolean(edited) };
			await commit();
			continue;
		}
		if (choice === "auto-reroute") {
			config = { ...config, autoReroute: !config.autoReroute };
			await saveConfig(config);
			continue;
		}
		if (choice === "local-presets") {
			const next = await editLocalPresets(ctx, "Local presets", config.localPresets);
			if (JSON.stringify(next) === JSON.stringify(config.localPresets)) continue;
			config = { ...config, localPresets: normalizeLocalPresets(next) };
			await commit();
			continue;
		}
	}
}
