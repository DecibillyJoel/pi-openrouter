/**
 * OpenRouter tool: let the agent call any OpenRouter REST route directly with
 * the credential that the harness already stores.
 */
import { readFile, writeFile } from "node:fs/promises";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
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
import { StickyEntryType, applyStickyHeader, readStickyGeneration, stickyKey } from "./unstick.js";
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

export default function (pi: ExtensionAPI) {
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
		if (next === model) return undefined;
		return { ...(payload as Record<string, unknown>), model: next };
	});

	pi.on("session_start", async (_event, ctx) => {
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
		const generation = readStickyGeneration(ctx.sessionManager?.getBranch?.() ?? []);
		if (generation <= 0) return;
		const sessionId = ctx.sessionManager?.getSessionId?.();
		if (!sessionId) return;
		const provider = ctx.model?.provider;
		const allowAdd = provider === PROVIDER || provider === LOCAL_PRESET_PROVIDER;
		applyStickyHeader(event.headers, stickyKey(sessionId, generation), allowAdd);
	});

	pi.registerCommand("unstick", {
		description: "Rotate the OpenRouter sticky routing key for this session so the next request picks a fresh provider",
		handler: async (_args, ctx) => {
			const generation = readStickyGeneration(ctx.sessionManager?.getBranch?.() ?? []) + 1;
			pi.appendEntry(StickyEntryType, { generation });
			ctx.ui.notify(
				`OpenRouter sticky key rotated to -u${generation}. The next request picks a fresh provider.`,
				"info",
			);
		},
	});

	pi.registerCommand("openrouter", {
		description: "Configure OpenRouter suffixes, service tiers, provider routing, strict tools, and local presets",
		handler: async (_args, ctx) => {
			try {
				await runOpenRouterCommand(ctx);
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
	].join("\n");
}

async function refreshModels(ctx: ExtensionCommandContext): Promise<void> {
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
	ctx.ui.notify("OpenRouter models refreshed.", "info");
}

async function runOpenRouterCommand(ctx: ExtensionCommandContext): Promise<void> {
	if (!ctx.hasUI) {
		ctx.ui.notify(summaryText(await loadConfig()));
		return;
	}
	let config = await loadConfig();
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
			{ value: "refresh", label: "Refresh models" },
			{ value: "done", label: "Done" },
		];
		const choice = await searchableList(ctx, "OpenRouter routing", rows);
		if (choice === undefined || choice === "done") return;
		if (choice === "refresh") {
			await refreshModels(ctx);
			continue;
		}
		if (choice === "default-suffix") {
			const picked = await searchableList(ctx, "Default suffix", suffixRows());
			if (picked === undefined) continue;
			config = { ...config, defaultSuffix: normalizeSuffix(picked) };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "service-tier") {
			const picked = await searchableList(ctx, "Service tier", valueRows([...SERVICE_TIERS]));
			if (picked === undefined) continue;
			config = { ...config, serviceTier: picked as ServiceTier };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "routing") {
			const next = await editRouting(ctx, "Routing", config.routing, false);
			if (next === undefined) continue;
			config = { ...config, routing: normalizeRouting(next) };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "model-suffixes") {
			const next = await editStringMap(ctx, "Per-model suffixes", config.modelSuffixes, () => suffixRows());
			if (JSON.stringify(next) === JSON.stringify(config.modelSuffixes)) continue;
			config = { ...config, modelSuffixes: next };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "model-tiers") {
			const next = await editStringMap(ctx, "Per-model service tiers", config.modelServiceTiers, () =>
				valueRows([...SERVICE_TIERS]),
			);
			if (JSON.stringify(next) === JSON.stringify(config.modelServiceTiers)) continue;
			config = { ...config, modelServiceTiers: next as Record<string, ServiceTier> };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "model-routing") {
			const next = await editRoutingMap(ctx, "Per-model routing", config.modelRouting);
			if (JSON.stringify(next) === JSON.stringify(config.modelRouting)) continue;
			config = { ...config, modelRouting: next };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "strict-tools") {
			const picked = await searchableList(ctx, "Strict tools", strictRows());
			if (picked === undefined) continue;
			const next: OpenRouterConfig = { ...config };
			if (picked === "") delete next.strictTools;
			else next.strictTools = picked === "true";
			config = next;
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "model-strict-tools") {
			const edited = await editStringMap(ctx, "Per-model strict tools", booleanMapToText(config.modelStrictTools), () =>
				strictRows(),
			);
			if (JSON.stringify(edited) === JSON.stringify(booleanMapToText(config.modelStrictTools))) continue;
			config = { ...config, modelStrictTools: textMapToBoolean(edited) };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
		if (choice === "local-presets") {
			const next = await editLocalPresets(ctx, "Local presets", config.localPresets);
			if (JSON.stringify(next) === JSON.stringify(config.localPresets)) continue;
			config = { ...config, localPresets: normalizeLocalPresets(next) };
			await saveConfig(config);
			await refreshModels(ctx);
			syncVirtualPresets(config, visibleChatModels());
			continue;
		}
	}
}
