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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-session-start-"));
process.env.PI_CODING_AGENT_DIR = dir;

const storedModel = {
	id: "vendor/session-model",
	name: "Session Model",
	type: "chat",
	provider: "openrouter",
	api: "openai-completions",
	baseUrl: "https://openrouter.ai/api/v1",
	reasoning: true,
	input: ["text", "image"],
	cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 777777,
	maxTokens: 33333,
};

writeFileSync(
	join(dir, "settings.json"),
	JSON.stringify({ openrouter: { localPresets: { fast: { model: storedModel.id } } } }),
);
writeFileSync(
	join(dir, "models-store.json"),
	JSON.stringify({ openrouter: { models: [storedModel], checkedAt: 123 } }),
);

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

test("session start keeps live preset metadata after the refresh", async () => {
	const { default: extension } = await import("../extensions/openrouter-tools/index.ts");
	const registered = new Map<string, Record<string, any>>();
	let provider: Record<string, any> | undefined;
	let sessionStart: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
	extension({
		registerTool: () => {},
		registerProvider: (value: Record<string, any>) => {
			provider = value;
		},
		registerVirtualModel: (definition: Record<string, any>) => registered.set(String(definition.id), definition),
		unregisterVirtualModel: (id: string) => registered.delete(id),
		on: (event: string, handler: (event: unknown, ctx: unknown) => Promise<void>) => {
			if (event === "session_start") sessionStart = handler;
		},
		registerCommand: () => {},
	} as never);
	assert.ok(provider);
	assert.ok(sessionStart);
	const bound = registered.get("@pi-preset/fast");
	assert.ok(bound, "the virtual preset is registered at bind time");
	assert.equal(bound.contextWindow, storedModel.contextWindow);
	await sessionStart(
		{},
		{
			modelRegistry: {
				refresh: async () => {
					await provider!.refreshModels!({
						allowNetwork: false,
						stored: { models: [storedModel] },
						publish: async (publication: { update?: () => void }) => {
							publication.update?.();
							return true;
						},
						credential: undefined,
						force: undefined,
						signal: undefined,
						baseUrl: undefined,
					});
				},
			},
			ui: { notify: () => {} },
		},
	);
	const entry = registered.get("@pi-preset/fast");
	assert.ok(entry);
	assert.equal(entry.contextWindow, storedModel.contextWindow);
	assert.equal(entry.maxTokens, storedModel.maxTokens);
	assert.deepEqual(entry.input, storedModel.input);
});

test("session start migrates an old suffixed model id", async () => {
	const { default: extension } = await import("../extensions/openrouter-tools/index.ts");
	let sessionStart: ((event: unknown, ctx: unknown) => Promise<void>) | undefined;
	const setModels: unknown[] = [];
	const canonicalModel = { id: storedModel.id, provider: "openrouter" };
	extension({
		registerTool: () => {},
		registerProvider: () => {},
		registerVirtualModel: () => {},
		unregisterVirtualModel: () => {},
		on: (event: string, handler: (event: unknown, ctx: unknown) => Promise<void>) => {
			if (event === "session_start") sessionStart = handler;
		},
		registerCommand: () => {},
		setModel: async (model: unknown) => {
			setModels.push(model);
			return true;
		},
	} as never);
	assert.ok(sessionStart);
	const ctx = (entries: unknown[]) => ({
		modelRegistry: {
			refresh: async () => {},
			find: (provider: string, modelId: string) =>
				provider === "openrouter" && modelId === storedModel.id ? canonicalModel : undefined,
		},
		sessionManager: { getBranch: () => entries },
		ui: { notify: () => {} },
	});
	await sessionStart(
		{},
		ctx([{ type: "model_change", provider: "openrouter", modelId: `${storedModel.id}:nitro` }]),
	);
	assert.deepEqual(setModels, [canonicalModel]);
	setModels.length = 0;
	await sessionStart({}, ctx([{ type: "model_change", provider: "openrouter", modelId: storedModel.id }]));
	assert.deepEqual(setModels, []);
	await sessionStart(
		{},
		ctx([
			{ type: "model_change", provider: "openrouter", modelId: `${storedModel.id}:nitro` },
			{ type: "model_change", provider: "openrouter", modelId: storedModel.id },
		]),
	);
	assert.deepEqual(setModels, []);
	await sessionStart(
		{},
		ctx([{ type: "model_change", provider: "openrouter", modelId: "other/missing:nitro" }]),
	);
	assert.deepEqual(setModels, []);
});
