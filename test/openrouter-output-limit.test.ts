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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-output-limit-"));
process.env.PI_CODING_AGENT_DIR = dir;
writeFileSync(join(dir, "settings.json"), "{}");

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

import { clampOutputTokens, correctedOutputLimit } from "../extensions/openrouter-tools/request-params.ts";
import { normalizeConfig, providerRequestModel } from "../extensions/openrouter-tools/config.ts";

const staleLimits = { contextWindow: 1048576, maxTokens: 4096 };
const freshLimits = { contextWindow: 1048576, maxTokens: 943718 };

test("correctedOutputLimit raises a cap derived from stale model metadata", () => {
	const payload = {
		model: "deepseek/deepseek-v4.1-flash-1214:nitro",
		messages: [{ role: "user", content: "hi" }],
		max_completion_tokens: 4096,
	};
	assert.deepEqual(correctedOutputLimit(payload, staleLimits, freshLimits), {
		key: "max_completion_tokens",
		value: 943718,
	});
});

test("correctedOutputLimit keeps an explicit lower cap", () => {
	const payload = { messages: [{ role: "user", content: "hi" }], max_completion_tokens: 1000 };
	assert.equal(correctedOutputLimit(payload, staleLimits, freshLimits), undefined);
});

test("correctedOutputLimit handles the max_tokens field", () => {
	const payload = { messages: [{ role: "user", content: "hi" }], max_tokens: 4096 };
	assert.deepEqual(correctedOutputLimit(payload, staleLimits, freshLimits), {
		key: "max_tokens",
		value: 943718,
	});
});

test("correctedOutputLimit fits a fresh context window", () => {
	const payload = {
		messages: [{ role: "user", content: "a".repeat(3500) }],
		max_completion_tokens: 4096,
	};
	assert.equal(clampOutputTokens(freshLimits, 100000), 933576);
	assert.deepEqual(correctedOutputLimit(payload, staleLimits, { contextWindow: 20000, maxTokens: 15000 }), {
		key: "max_completion_tokens",
		value: 14904,
	});
});

test("providerRequestModel replaces a hidden local preset target id", () => {
	const config = normalizeConfig({
		localPresets: { fast: { model: "vendor/model", suffix: ":floor" } },
	});
	const target = { id: "@pi-preset/fast", provider: "openrouter", maxTokens: 4096 };
	const resolved = providerRequestModel(target, config, new Set(["vendor/model"]));
	assert.equal(resolved.id, "vendor/model:floor");
	assert.equal(resolved.maxTokens, 4096);
	assert.equal(target.id, "@pi-preset/fast");
});

test("providerRequestModel leaves other ids unchanged", () => {
	const config = normalizeConfig({ defaultSuffix: ":nitro" });
	const model = { id: "vendor/model", provider: "openrouter" };
	assert.equal(providerRequestModel(model, config), model);
	const unknown = { id: "@pi-preset/missing", provider: "openrouter" };
	assert.equal(providerRequestModel(unknown, config), unknown);
});

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

async function loadExtension(setModel: (model: unknown) => Promise<boolean> = async () => true) {
	const { default: extension } = await import("../extensions/openrouter-tools/index.ts");
	const handlers = new Map<string, Handler>();
	extension({
		registerTool: () => {},
		registerProvider: () => {},
		registerVirtualModel: () => {},
		unregisterVirtualModel: () => {},
		on: (event: string, handler: Handler) => {
			handlers.set(event, handler);
		},
		registerCommand: () => {},
		setModel,
	} as never);
	return handlers;
}

test("before_provider_request corrects the output cap from freshly registered model metadata", async () => {
	const handlers = await loadExtension();
	const hook = handlers.get("before_provider_request");
	assert.ok(hook);
	const stale = { provider: "openrouter-presets", id: "@pi-preset/fast", ...staleLimits };
	const fresh = { provider: "openrouter-presets", id: "@pi-preset/fast", ...freshLimits };
	const payload = { model: "@pi-preset/fast", messages: [{ role: "user", content: "hi" }], max_completion_tokens: 4096 };
	const result = await hook(
		{ type: "before_provider_request", payload },
		{ model: stale, modelRegistry: { find: () => fresh } },
	);
	assert.deepEqual(result, {
		model: "@pi-preset/fast",
		messages: [{ role: "user", content: "hi" }],
		max_completion_tokens: 943718,
	});
});

test("before_provider_request leaves explicit output caps unchanged", async () => {
	const handlers = await loadExtension();
	const hook = handlers.get("before_provider_request");
	assert.ok(hook);
	const stale = { provider: "openrouter-presets", id: "@pi-preset/fast", ...staleLimits };
	const fresh = { provider: "openrouter-presets", id: "@pi-preset/fast", ...freshLimits };
	const payload = { model: "@pi-preset/fast", max_completion_tokens: 1000 };
	const result = await hook(
		{ type: "before_provider_request", payload },
		{ model: stale, modelRegistry: { find: () => fresh } },
	);
	assert.equal(result, undefined);
});

test("session_start replaces a stale active model with the refreshed model", async () => {
	let current: Record<string, unknown> = {
		provider: "openrouter-presets",
		id: "@pi-preset/fast",
		contextWindow: 1048576,
		maxTokens: 4096,
	};
	const fresh = { ...current, maxTokens: 943718 };
	const updated: unknown[] = [];
	const handlers = await loadExtension(async (model) => {
		updated.push(model);
		current = model as Record<string, unknown>;
		return true;
	});
	const sessionStart = handlers.get("session_start");
	assert.ok(sessionStart);
	const ctx = {
		get model() {
			return current;
		},
		modelRegistry: {
			refresh: async () => ({ errors: new Map() }),
			find: (provider: string, id: string) =>
				provider === fresh.provider && id === fresh.id ? fresh : undefined,
		},
		sessionManager: { getBranch: () => [] },
		ui: { notify: () => {} },
	};
	await sessionStart({}, ctx);
	assert.deepEqual(updated, [fresh]);
	updated.length = 0;
	await sessionStart({}, ctx);
	assert.deepEqual(updated, []);
});
