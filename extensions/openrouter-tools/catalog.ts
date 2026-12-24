/**
 * OpenRouter provider wrapper. The catalog that the wrapper returns carries
 * the provider pin and service tier from settings. The suffix applies to the
 * request payload. The base provider still owns auth and request dispatch.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Provider, RefreshModelsContext } from "@earendil-works/pi-ai/models";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import {
	BASE_URL,
	LOCAL_PRESET_PREFIX,
	PROVIDER,
	REQUEST_TIMEOUT_MS,
	loadConfig,
	loadConfigSync,
	openRouterCost,
	chatEntryFromUserModel,
	classifierModels,
	imageModels,
	mergeStoredChatModels,
	offlineModels,
	parsePresetDetail,
	parsePresetList,
	reapplyStoredModels,
	settingsPath,
	synthesizeModels,
	fetchDecisionModels,
	fetchImageModels,
	localPresetTargets,
	providerRequestModel,
	stripRoutingSuffixes,
	type OpenRouterConfig,
	type PresetInfo,
} from "./config.js";
import { requestJson } from "./http.js";
import { syncVirtualPresets } from "./presets.js";
import { parseEndpoints } from "./reroute.js";

let currentChat: ProviderModelConfig[] = [];
let currentClassifiers: ProviderModelConfig[] = [];
let currentImages: ProviderModelConfig[] = [];
let currentStored: ProviderModelConfig[] = [];
let currentTargetIds = new Set<string>();
let lastPresets: PresetInfo[] | undefined;
let publishSeq = 0;

const OPENROUTER_USER_MODELS_TIMEOUT_MS = 15_000;

function openrouterProvider(): Provider {
	const provider = builtinProviders().find((item) => item.id === "openrouter");
	if (!provider) throw new Error("OpenRouter provider is not available");
	return provider as Provider;
}

interface PersonalizedCatalog {
	models: readonly unknown[];
	accountFiltered: boolean;
}

async function personalizeOpenRouterCatalog(
	catalog: readonly unknown[],
	context: RefreshModelsContext,
): Promise<PersonalizedCatalog> {
	const key = credentialKey(context);
	if (!key) return { models: catalog, accountFiltered: false };
	const response = await fetch(`${(context.baseUrl ?? BASE_URL).replace(/\/+$/, "")}/models/user`, {
		headers: { accept: "application/json", authorization: `Bearer ${key}` },
		signal: AbortSignal.any([context.signal, AbortSignal.timeout(OPENROUTER_USER_MODELS_TIMEOUT_MS)]),
	});
	if (response.status === 401 || response.status === 403 || response.status === 404) {
		return { models: catalog, accountFiltered: false };
	}
	if (!response.ok) throw new Error(`OpenRouter model list request failed: ${response.status}`);
	const body: unknown = await response.json();
	if (typeof body !== "object" || body === null || !("data" in body) || !Array.isArray(body.data)) {
		throw new Error("Invalid OpenRouter model list response");
	}
	const allowed = new Map<string, Record<string, unknown>>();
	for (const raw of body.data) {
		if (typeof raw === "object" && raw !== null && "id" in raw && typeof raw.id === "string") {
			allowed.set(raw.id, raw as Record<string, unknown>);
		}
	}
	const known = new Set<string>();
	const matched = catalog.flatMap((raw) => {
		const model = raw as Record<string, unknown>;
		const id = String(model.id);
		known.add(id);
		const type = model.type;
		if (type && type !== "chat") return [raw];
		const entry = allowed.get(id);
		if (!entry) return [];
		const topProvider = (entry.top_provider ?? {}) as Record<string, unknown>;
		const pricing = entry.pricing as Record<string, unknown> | undefined;
		return [
			{
				...model,
				contextWindow: topProvider.context_length || entry.context_length || model.contextWindow,
				maxTokens: topProvider.max_completion_tokens || model.maxTokens,
				cost: pricing ? openRouterCost(pricing) : model.cost,
			},
		];
	});
	const liveOnly = [...allowed.entries()]
		.filter(([id]) => !known.has(id))
		.map(([, entry]) => chatEntryFromUserModel(entry))
		.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
	return { models: [...matched, ...liveOnly], accountFiltered: true };
}

function credentialKey(context: RefreshModelsContext): string | undefined {
	const credential = context.credential;
	if (!credential) return undefined;
	if (credential.type === "oauth") return credential.access?.trim() || undefined;
	return credential.key?.trim() || undefined;
}

function presetSourceModelIds(config: OpenRouterConfig): string[] {
	const ids = new Set<string>();
	for (const preset of Object.values(config.localPresets)) {
		const id = stripRoutingSuffixes(preset.model);
		if (!id || id.startsWith("@preset/") || id.startsWith(LOCAL_PRESET_PREFIX)) continue;
		ids.add(id);
	}
	return [...ids];
}

async function fetchEndpointMaxTokens(
	context: RefreshModelsContext,
	modelId: string,
): Promise<number | undefined> {
	const key = credentialKey(context);
	if (!key) return undefined;
	const baseUrl = (context.baseUrl ?? BASE_URL).replace(/\/+$/, "");
	try {
		const payload = await requestJson<unknown>("GET", `/models/${modelId}/endpoints`, {
			baseUrl,
			timeoutMs: OPENROUTER_USER_MODELS_TIMEOUT_MS,
			signal: context.signal,
			key,
		});
		let max = 0;
		for (const endpoint of parseEndpoints(payload)) {
			if (endpoint.status < 0) continue;
			const value = endpoint.maxCompletionTokens;
			if (typeof value === "number" && value > max) max = value;
		}
		return max > 0 ? max : undefined;
	} catch {
		return undefined;
	}
}

async function fetchConfiguredEndpointMaxTokens(
	context: RefreshModelsContext,
	config: OpenRouterConfig,
): Promise<Map<string, number>> {
	const ids = presetSourceModelIds(config);
	const result = new Map<string, number>();
	if (ids.length === 0) return result;
	const values = await Promise.all(
		ids.map(async (id) => [id, await fetchEndpointMaxTokens(context, id)] as const),
	);
	for (const [id, max] of values) {
		if (max !== undefined) result.set(id, max);
	}
	return result;
}

function withEndpointMaxTokens(
	models: readonly unknown[],
	limits: ReadonlyMap<string, number>,
): unknown[] {
	if (limits.size === 0) return [...models];
	return models.map((raw) => {
		if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
		const record = raw as Record<string, unknown>;
		const id = typeof record.id === "string" ? record.id : "";
		if (!id) return raw;
		const limit = limits.get(id) ?? limits.get(stripRoutingSuffixes(id));
		if (limit === undefined) return raw;
		const current =
			typeof record.maxTokens === "number" && Number.isFinite(record.maxTokens) ? record.maxTokens : 0;
		if (limit <= current) return raw;
		return { ...record, maxTokens: limit };
	});
}

/** Fetch the account presets. The result is undefined when no key is present. */
export async function fetchPresets(context: RefreshModelsContext): Promise<PresetInfo[] | undefined> {
	const key = credentialKey(context);
	if (!key) return undefined;
	const baseUrl = context.baseUrl ?? BASE_URL;
	const listRaw = await requestJson<unknown>("GET", "/presets", {
		baseUrl,
		timeoutMs: REQUEST_TIMEOUT_MS,
		signal: context.signal,
		key,
	});
	const validList =
		Array.isArray(listRaw) ||
		(typeof listRaw === "object" && listRaw !== null && Array.isArray((listRaw as { data?: unknown }).data));
	if (!validList) throw new Error("Invalid OpenRouter presets list response");
	const summaries = parsePresetList(listRaw);
	const presets: PresetInfo[] = [];
	for (const summary of summaries) {
		try {
			const detailRaw = await requestJson<unknown>("GET", `/presets/${encodeURIComponent(summary.slug)}`, {
				baseUrl,
				timeoutMs: REQUEST_TIMEOUT_MS,
				signal: context.signal,
				key,
			});
			presets.push(parsePresetDetail(detailRaw) ?? summary);
		} catch (error) {
			if (context.signal?.aborted) throw error;
			presets.push(summary);
		}
	}
	return presets;
}

function storedModelsSync(): ProviderModelConfig[] {
	try {
		const text = readFileSync(join(dirname(settingsPath()), "models-store.json"), "utf8");
		const parsed: unknown = JSON.parse(text);
		if (typeof parsed !== "object" || parsed === null) return [];
		const entry = (parsed as Record<string, unknown>)[PROVIDER];
		if (typeof entry !== "object" || entry === null) return [];
		const models = (entry as { models?: unknown }).models;
		return Array.isArray(models) ? (models as ProviderModelConfig[]) : [];
	} catch {
		return [];
	}
}

function hideTargets(models: ProviderModelConfig[]): ProviderModelConfig[] {
	if (currentTargetIds.size === 0) return models;
	return models.filter((model) => !currentTargetIds.has(model.id));
}

/** Return the visible chat models of the current catalog. */
export function visibleChatModels(): readonly ProviderModelConfig[] {
	return hideTargets(currentChat);
}

/** Create the OpenRouter provider with routing settings applied to its catalog. */
export function createOpenRouterProvider(): Provider {
	const base = openrouterProvider();

	const nonChatModels = (): unknown[] => {
		try {
			const all = base.getAllModels?.() ?? base.getModels();
			return all.filter((model) => {
				const type = (model as { type?: string }).type;
				return Boolean(type && type !== "chat");
			});
		} catch {
			return [];
		}
	};

	if (!currentChat.length) {
		try {
			const config = loadConfigSync();
			const stored = storedModelsSync();
			currentStored = stored;
			if (currentClassifiers.length === 0) {
				const storedClassifiers = stored.filter((model) => (model as { type?: string }).type === "classifier");
				if (storedClassifiers.length > 0) currentClassifiers = storedClassifiers;
			}
			if (currentImages.length === 0) {
				const storedImages = stored.filter((model) => (model as { type?: string }).type === "image");
				if (storedImages.length > 0) currentImages = storedImages;
			}
			const storedChat = stored.length > 0 ? offlineModels(stored, [], config) : [];
			const initial =
				storedChat.length > 0 ? storedChat : (base.getModels() as unknown as ProviderModelConfig[]);
			const targets = localPresetTargets(initial, config);
			const targetIds = new Set(targets.keys());
			currentTargetIds = targetIds;
			currentChat = [...initial.filter((model) => !targetIds.has(model.id)), ...targets.values()];
		} catch {
			currentChat = [];
		}
	}

	const requestModel = <T extends { id: string }>(model: T): T => {
		if (typeof model.id !== "string" || !model.id.startsWith(LOCAL_PRESET_PREFIX)) return model;
		const ids = new Set<string>();
		for (const entry of currentChat) {
			ids.add(entry.id);
			ids.add(stripRoutingSuffixes(entry.id));
		}
		return providerRequestModel(model, loadConfigSync(), ids);
	};

	const provider: Provider = {
		id: PROVIDER,
		name: base.name,
		baseUrl: base.baseUrl,
		headers: base.headers,
		auth: base.auth,
		getModels: () => currentChat as never,
		getAllModels: () => {
			const staticNonChat = nonChatModels() as ProviderModelConfig[];
			const staticClassifiers = staticNonChat.filter((model) => (model as { type?: string }).type !== "image");
			return [
				...classifierModels(staticClassifiers, currentClassifiers, currentStored),
				...imageModels(staticNonChat, currentImages, currentStored),
				...currentChat,
			] as never;
		},
		refreshModelsAuth: base.refreshModelsAuth,
		filterModels: (models, credential) => {
			const visible = hideTargets(models as unknown as ProviderModelConfig[]);
			return (base.filterModels ? base.filterModels(visible as never, credential) : visible) as never;
		},
		filterAllModels: (models, credential) => {
			const visible = hideTargets(models as unknown as ProviderModelConfig[]);
			return (base.filterAllModels ? base.filterAllModels!(visible as never, credential) : visible) as never;
		},
		stream: (model, context, options) => base.stream(requestModel(model) as never, context, options as never),
		streamSimple: (model, context, options) => base.streamSimple(requestModel(model) as never, context, options),
		fetchDeferred: base.fetchDeferred
			? (model, handle, options) => base.fetchDeferred!(requestModel(model) as never, handle, options as never)
			: undefined,
		cancelDeferred: base.cancelDeferred ? (model, handle, options) => base.cancelDeferred!(model as never, handle, options as never) : undefined,
		generateImages: base.generateImages
			? (model, context, options) => base.generateImages!(model as never, context, options)
			: undefined,
		classify: base.classify
			? (model, context, options) => base.classify!(model as never, context, options)
			: undefined,
		async refreshModels(context) {
			const config = await loadConfig();
			let synthesized: ProviderModelConfig[];
			const storedAll = (context.stored?.models ?? []) as unknown as ProviderModelConfig[];
			const storedClassifiers = storedAll.filter((model) => model.type === "classifier");
			const storedImages = storedAll.filter((model) => model.type === "image");
			let nextClassifiers = currentClassifiers.length > 0 ? currentClassifiers : storedClassifiers;
			let nextImages = currentImages.length > 0 ? currentImages : storedImages;
			let nextPresets = lastPresets;

			if (context.allowNetwork) {
				const [endpointLimits, personalized] = await Promise.all([
					fetchConfiguredEndpointMaxTokens(context, config),
					personalizeOpenRouterCatalog(base.getModels(), context),
				]);
				const catalog = withEndpointMaxTokens(personalized.models, endpointLimits) as unknown as ProviderModelConfig[];
				const decisionModels = await fetchDecisionModels(context);
				if (decisionModels.length > 0) nextClassifiers = decisionModels;
				const liveImages = await fetchImageModels(context);
				if (liveImages.length > 0) nextImages = liveImages;
				let presets = nextPresets ?? [];
				try {
					const fetched = await fetchPresets(context);
					if (fetched !== undefined) {
						presets = fetched;
						nextPresets = fetched;
					}
				} catch {
					// Keep the last successful preset list.
				}
				const storedChat = (context.stored?.models ?? []) as unknown as ProviderModelConfig[];
				let merged: ProviderModelConfig[];
				if (personalized.accountFiltered) {
					merged = catalog;
				} else {
					const withStored = mergeStoredChatModels(catalog, storedChat);
					merged = mergeStoredChatModels(withStored, currentChat);
				}
				const storedPresetSources = new Map<string, ProviderModelConfig>();
				for (const model of [...storedChat, ...currentChat]) {
					if (model.id.startsWith("@preset/") && !storedPresetSources.has(model.id)) {
						storedPresetSources.set(model.id, model);
					}
				}
				const storedPresetById = new Map(
					reapplyStoredModels([...storedPresetSources.values()], config).map((model) => [model.id, model]),
				);
				const presetsById = new Map(
					presets.filter((preset) => preset.slug).map((preset) => [`@preset/${preset.slug}`, preset]),
				);
				synthesized = synthesizeModels(merged, presets, config).map((model) => {
					if (!model.id.startsWith("@preset/")) return model;
					if (presetsById.get(model.id)?.modelId) return model;
					return storedPresetById.get(model.id) ?? model;
				});
			} else {
				const stored = (context.stored?.models ?? []) as unknown as ProviderModelConfig[];
				const storedChat = stored.filter((model) => {
					if (model.id.startsWith("@preset/") || model.id.startsWith(LOCAL_PRESET_PREFIX)) return false;
					const type = (model as { type?: string }).type;
					return !type || type === "chat";
				});
				const source = storedChat.length > 0 ? stored : [...stored, ...currentChat];
				const presetModels = source.filter((model) => model.id.startsWith("@preset/"));
				if (nextPresets === undefined && presetModels.length) {
					nextPresets = presetModels.map((model) => ({
						slug: model.id.slice("@preset/".length),
						name: model.name,
					}));
				}
				synthesized = offlineModels(source, nextPresets ?? [], config);
			}

			const chat = synthesized.map((model) => {
				const loose = model as unknown as { provider?: string; api?: string; baseUrl?: string };
				return {
					...model,
					provider: loose.provider ?? PROVIDER,
					api: loose.api ?? "openai-completions",
					baseUrl: loose.baseUrl ?? BASE_URL,
				};
			}) as unknown as ProviderModelConfig[];
			const targets = localPresetTargets(chat, config);
			const targetIds = new Set(targets.keys());
			const visibleChat = chat.filter((model) => !targetIds.has(model.id));
			const staticNonChat = nonChatModels() as ProviderModelConfig[];
			const staticClassifiers = staticNonChat.filter((model) => (model as { type?: string }).type !== "image");
			const classifiers = classifierModels(staticClassifiers, nextClassifiers, storedAll);
			const images = imageModels(staticNonChat, nextImages, storedAll);
			const allModels = [...classifiers, ...images, ...visibleChat] as never;

			let publishedSeq: number | undefined;
			const accepted = await context.publish({
				persist: { models: allModels, checkedAt: Date.now() },
				update: () => {
					publishedSeq = ++publishSeq;
					// Keep the hidden targets in the provider catalog so a routed request can
					// resolve them. Models.getModel reads getModels(), so getPhysicalModel needs
					// them here. The filter wrappers hide them from the picker.
					currentChat = [...visibleChat, ...targets.values()];
					currentTargetIds = targetIds;
					currentClassifiers = nextClassifiers;
					currentImages = images;
					currentStored = storedAll;
					lastPresets = nextPresets;
				},
			});
			if (accepted && publishedSeq === publishSeq) syncVirtualPresets(config, visibleChatModels());
		},
	};

	return provider;
}
