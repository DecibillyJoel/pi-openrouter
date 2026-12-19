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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-request-suffix-"));
process.env.PI_CODING_AGENT_DIR = dir;

writeFileSync(
	join(dir, "settings.json"),
	JSON.stringify({
		openrouter: {
			defaultSuffix: ":nitro",
			localPresets: {
				fast: { model: "vendor/model" },
				floor: { model: "vendor/model", suffix: ":floor" },
			},
		},
	}),
);

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

type Handler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

async function loadRequestHook(): Promise<Handler> {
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
	} as never);
	const hook = handlers.get("before_provider_request");
	assert.ok(hook, "the extension registers a before_provider_request handler");
	return hook;
}

test("before_provider_request appends the default suffix to a chat model", async () => {
	const hook = await loadRequestHook();
	const payload = { model: "vendor/model", messages: [] };
	const result = await hook(
		{ type: "before_provider_request", payload },
		{ model: { provider: "openrouter", id: "vendor/model" } },
	);
	assert.deepEqual(result, { model: "vendor/model:nitro", messages: [] });
	assert.deepEqual(payload, { model: "vendor/model", messages: [] });
});

test("before_provider_request leaves a model of another provider unchanged", async () => {
	const hook = await loadRequestHook();
	const result = await hook(
		{ type: "before_provider_request", payload: { model: "vendor/model" } },
		{ model: { provider: "anthropic", id: "vendor/model" } },
	);
	assert.equal(result, undefined);
});

test("before_provider_request leaves a payload without a string model unchanged", async () => {
	const hook = await loadRequestHook();
	const ctx = { model: { provider: "openrouter", id: "vendor/model" } };
	assert.equal(await hook({ type: "before_provider_request", payload: { model: 42 } }, ctx), undefined);
	assert.equal(await hook({ type: "before_provider_request", payload: { messages: [] } }, ctx), undefined);
});

test("before_provider_request maps a local preset id to its target slug plus suffix", async () => {
	const hook = await loadRequestHook();
	const ctx = { model: { provider: "openrouter-presets", id: "@pi-preset/fast" } };
	const fast = await hook({ type: "before_provider_request", payload: { model: "@pi-preset/fast" } }, ctx);
	assert.deepEqual(fast, { model: "vendor/model:nitro" });
	const floor = await hook({ type: "before_provider_request", payload: { model: "@pi-preset/floor" } }, ctx);
	assert.deepEqual(floor, { model: "vendor/model:floor" });
});
