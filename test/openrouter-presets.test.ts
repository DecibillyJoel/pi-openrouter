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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-presets-"));
process.env.PI_CODING_AGENT_DIR = dir;

function writeSettings(preset: Record<string, unknown>) {
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { fast: preset } } }),
	);
}

const defaultPreset = {
	model: "deepseek/deepseek-v4.1-flash-1214",
	suffix: ":nitro",
	serviceTier: "ultrafast",
	strictTools: false,
	routing: { sort: "throughput" },
};

writeSettings(defaultPreset);

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

const baseModel = {
	id: "deepseek/deepseek-v4.1-flash-1214",
	name: "DeepSeek V4.1 Flash 1214",
	type: "chat",
	provider: "openrouter",
	api: "openai-completions",
	baseUrl: "https://openrouter.ai/api/v1",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 0.034, output: 0.46, cacheRead: 0.009, cacheWrite: 0 },
	contextWindow: 1048576,
	maxTokens: 393216,
};

function refreshContext(stored: unknown[], publish: (publication: { update?: () => void }) => boolean | Promise<boolean>) {
	return {
		allowNetwork: false,
		stored: { models: stored },
		publish,
		credential: undefined,
		force: undefined,
		signal: undefined,
		baseUrl: undefined,
	} as never;
}

test("bindVirtualPresets registers from the supplied catalog", async () => {
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { bound: { model: baseModel.id } } } }),
	);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const registered = new Map<string, Record<string, any>>();
	presets.bindVirtualPresets(
		{
			registerVirtualModel: (definition: Record<string, unknown>) =>
				registered.set(String(definition.id), definition as Record<string, any>),
			unregisterVirtualModel: () => {},
		} as never,
		[baseModel] as never,
	);
	const entry = registered.get("@pi-preset/bound");
	assert.ok(entry);
	assert.equal(entry.contextWindow, baseModel.contextWindow);
});

test("virtual preset targets resolve before the first refresh", async () => {
	writeSettings(defaultPreset);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	presets.bindVirtualPresets({
		registerVirtualModel: () => {},
		unregisterVirtualModel: () => {},
	} as never);
	const provider = createOpenRouterProvider();
	const models = provider.getModels() as unknown as Record<string, any>[];
	const target = models.find((model) => model.id === "@pi-preset/fast");
	assert.ok(target, "the hidden target exists before the first refresh");
	assert.equal(target.provider, "openrouter");
	assert.equal(target.api, "openai-completions");
	assert.equal(target.baseUrl, "https://openrouter.ai/api/v1");
	assert.equal(target.requestModelId, "deepseek/deepseek-v4.1-flash-1214:nitro");
	const visible = provider.filterModels?.(
		models as never,
		undefined as never,
	) as unknown as Record<string, any>[];
	assert.equal(visible.some((model) => model.id === "@pi-preset/fast"), false);
});

test("virtual preset models take the live catalog size after a refresh", async () => {
	writeSettings(defaultPreset);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { normalizeConfig } = await import("../extensions/openrouter-tools/config.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const registered = new Map<string, Record<string, any>>();
	presets.bindVirtualPresets({
		registerVirtualModel: (definition: Record<string, unknown>) => registered.set(String(definition.id), definition as Record<string, any>),
		unregisterVirtualModel: () => {},
	} as never);
	const provider = createOpenRouterProvider();
	await provider.refreshModels!(
		refreshContext([baseModel], async (publication) => {
			publication.update?.();
			return true;
		}),
	);
	const entry = registered.get("@pi-preset/fast");
	assert.ok(entry, "the preset is registered as a virtual model");
	assert.equal(entry.contextWindow, 1048576);
	assert.equal(entry.maxTokens, 393216);
	assert.deepEqual(entry.input, ["text", "image"]);
	assert.ok((entry.thinkingLevels as string[]).includes("high"));

	presets.syncVirtualPresets(
		normalizeConfig({
			localPresets: {
				fast: {
					model: "deepseek/deepseek-v4.1-flash-1214",
					suffix: ":floor",
					serviceTier: "flex",
					strictTools: true,
					routing: { sort: "price" },
				},
			},
		}),
		[baseModel] as never,
	);
	const updated = registered.get("@pi-preset/fast");
	assert.ok(updated);
	const route = updated.route({ thinkingLevel: "high" });
	assert.equal(route.model.id, "@pi-preset/fast");
	assert.equal(route.model.requestModelId, "deepseek/deepseek-v4.1-flash-1214:floor");
	assert.equal(route.model.provider, "openrouter");
	assert.equal(route.model.api, "openai-completions");
	assert.equal(route.model.baseUrl, "https://openrouter.ai/api/v1");
	assert.deepEqual(route.model.compat.openRouterRouting, { sort: "price" });
	assert.equal(route.model.compat.supportsStrictMode, true);
	assert.equal(route.model.samplingParams.service_tier, "flex");
});

test("a superseded refresh leaves catalog state and virtual presets unchanged", async () => {
	writeSettings(defaultPreset);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const registered = new Map<string, Record<string, any>>();
	presets.bindVirtualPresets({
		registerVirtualModel: (definition: Record<string, unknown>) => registered.set(String(definition.id), definition as Record<string, any>),
		unregisterVirtualModel: () => {},
	} as never);
	const provider = createOpenRouterProvider();
	const firstModel = { ...baseModel, id: "stored/first", name: "First" };
	await provider.refreshModels!(
		refreshContext([firstModel], async (publication) => {
			publication.update?.();
			return true;
		}),
	);
	assert.ok((provider.getModels() as unknown as Record<string, any>[]).some((model) => model.id === "stored/first"));

	writeSettings({ ...defaultPreset, suffix: ":floor", serviceTier: "flex" });
	const secondModel = { ...baseModel, id: "stored/second", name: "Second" };
	await provider.refreshModels!(
		refreshContext([secondModel], async () => false),
	);
	const ids = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.equal(ids.includes("stored/first"), true);
	assert.equal(ids.includes("stored/second"), false);
	const route = registered.get("@pi-preset/fast")?.route({ thinkingLevel: "high" });
	assert.equal(route?.model.requestModelId, "deepseek/deepseek-v4.1-flash-1214:nitro");
	assert.equal(route?.model.samplingParams.service_tier, "ultrafast");
});

test("virtual presets sync after the publish update finishes", async () => {
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { late: { model: baseModel.id, suffix: ":nitro" } } } }),
	);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const registered = new Map<string, Record<string, any>>();
	presets.bindVirtualPresets(
		{
			registerVirtualModel: (definition: Record<string, unknown>) =>
				registered.set(String(definition.id), definition as Record<string, any>),
			unregisterVirtualModel: () => {},
		} as never,
		[baseModel] as never,
	);
	assert.equal(registered.get("@pi-preset/late")?.route({ thinkingLevel: "high" }).model.requestModelId, `${baseModel.id}:nitro`);
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { late: { model: baseModel.id, suffix: ":floor" } } } }),
	);
	const provider = createOpenRouterProvider();
	let routeDuringUpdate: string | undefined;
	await provider.refreshModels!(
		refreshContext([baseModel], async (publication) => {
			publication.update?.();
			routeDuringUpdate = registered.get("@pi-preset/late")?.route({ thinkingLevel: "high" }).model.requestModelId;
			return true;
		}),
	);
	assert.equal(routeDuringUpdate, `${baseModel.id}:nitro`);
	assert.equal(registered.get("@pi-preset/late")?.route({ thinkingLevel: "high" }).model.requestModelId, `${baseModel.id}:floor`);
});

test("a stale refresh does not sync virtual presets after a newer publish", async () => {
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { late: { model: baseModel.id, suffix: ":nitro" } } } }),
	);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const registered = new Map<string, Record<string, any>>();
	presets.bindVirtualPresets(
		{
			registerVirtualModel: (definition: Record<string, unknown>) =>
				registered.set(String(definition.id), definition as Record<string, any>),
			unregisterVirtualModel: () => {},
		} as never,
		[baseModel] as never,
	);
	const provider = createOpenRouterProvider();
	let releaseStale!: () => void;
	const staleGate = new Promise<void>((resolve) => {
		releaseStale = resolve;
	});
	let markStaleUpdated!: () => void;
	const staleUpdated = new Promise<void>((resolve) => {
		markStaleUpdated = resolve;
	});
	const staleRefresh = provider.refreshModels!(
		refreshContext([baseModel], async (publication) => {
			publication.update?.();
			markStaleUpdated();
			await staleGate;
			return true;
		}),
	);
	await staleUpdated;
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({ openrouter: { localPresets: { late: { model: baseModel.id, suffix: ":floor" } } } }),
	);
	await provider.refreshModels!(
		refreshContext([baseModel], async (publication) => {
			publication.update?.();
			return true;
		}),
	);
	assert.equal(registered.get("@pi-preset/late")?.route({ thinkingLevel: "high" }).model.requestModelId, `${baseModel.id}:floor`);
	releaseStale();
	await staleRefresh;
	assert.equal(registered.get("@pi-preset/late")?.route({ thinkingLevel: "high" }).model.requestModelId, `${baseModel.id}:floor`);
});

test("bindVirtualPresets registers again on a new runtime", async () => {
	writeSettings(defaultPreset);
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const first = new Map<string, unknown>();
	presets.bindVirtualPresets(
		{
			registerVirtualModel: (definition: Record<string, unknown>) =>
				first.set(String(definition.id), definition),
			unregisterVirtualModel: () => {},
		} as never,
		[baseModel] as never,
	);
	const second = new Map<string, unknown>();
	presets.bindVirtualPresets(
		{
			registerVirtualModel: (definition: Record<string, unknown>) =>
				second.set(String(definition.id), definition),
			unregisterVirtualModel: () => {},
		} as never,
		[baseModel] as never,
	);
	assert.ok(first.get("@pi-preset/fast"));
	assert.ok(second.get("@pi-preset/fast"));
});
