/**
 * Local preset virtual models. Each local preset is a virtual catalog entry under
 * the preset provider. The router returns a hidden physical target model on the
 * OpenRouter provider that carries the preset routing, tier and strict tool value.
 */
import type { ExtensionAPI, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import {
	LOCAL_PRESET_PROVIDER,
	loadConfigSync,
	localPresetVirtualModels,
	type OpenRouterConfig,
	type PresetVirtualModel,
} from "./config.js";

const registered = new Set<string>();
let host: ExtensionAPI | undefined;

function builtinChatCatalog(): ProviderModelConfig[] {
	try {
		const provider = builtinProviders().find((item) => item.id === "openrouter");
		return (provider?.getModels() ?? []) as unknown as ProviderModelConfig[];
	} catch {
		return [];
	}
}

/** Register one virtual model for each local preset, and remove the models of removed presets. */
export function syncVirtualPresets(config?: OpenRouterConfig, catalog?: readonly ProviderModelConfig[]): void {
	if (!host || typeof host.registerVirtualModel !== "function") return;
	const current = config ?? loadConfigSync();
	const base = catalog ?? builtinChatCatalog();
	const definitions = localPresetVirtualModels(base, current);
	const ids = new Set(definitions.map((entry) => entry.id));
	for (const id of [...registered]) {
		if (ids.has(id)) continue;
		host.unregisterVirtualModel?.(LOCAL_PRESET_PROVIDER, id);
		registered.delete(id);
	}
	for (const entry of definitions) {
		registerVirtualPreset(host, entry);
		registered.add(entry.id);
	}
}

/** Keep the extension API and register the virtual models for the current settings. */
export function bindVirtualPresets(pi: ExtensionAPI): void {
	host = pi;
	syncVirtualPresets();
}

function registerVirtualPreset(api: ExtensionAPI, entry: PresetVirtualModel): void {
	api.registerVirtualModel({
		provider: entry.provider,
		id: entry.id,
		name: entry.name,
		thinkingLevels: entry.thinkingLevels as never,
		contextWindow: entry.contextWindow,
		maxTokens: entry.maxTokens,
		input: [...entry.input],
		route: (request) => ({
			model: entry.target as never,
			thinkingLevel: request.thinkingLevel,
		}),
	});
}
