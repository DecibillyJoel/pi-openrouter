import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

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
writeFileSync(
	join(dir, "settings.json"),
	JSON.stringify({
		openrouter: {
			localPresets: {
				fast: {
					model: "deepseek/deepseek-v4.1-flash-1214",
					suffix: ":nitro",
					serviceTier: "ultrafast",
					strictTools: false,
					routing: { sort: "throughput" },
				},
			},
		},
	}),
);

test("virtual preset models take the live catalog size after a refresh", async () => {
	const presets = await import("../extensions/openrouter-tools/presets.ts");
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const registered = new Map<string, Record<string, unknown>>();
	presets.bindVirtualPresets({
		registerVirtualModel: (definition: Record<string, unknown>) => registered.set(String(definition.id), definition),
		unregisterVirtualModel: () => {},
	} as never);
	const provider = createOpenRouterProvider();
	const stored = [
		{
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
		},
	] as never;
	await provider.refreshModels!({
		allowNetwork: false,
		stored: { models: stored },
		publish: async () => {},
		credential: undefined,
		force: undefined,
		signal: undefined,
		baseUrl: undefined,
	} as never);
	const entry = registered.get("@pi-preset/fast");
	assert.ok(entry, "the preset is registered as a virtual model");
	assert.equal(entry.contextWindow, 1048576);
	assert.equal(entry.maxTokens, 393216);
	assert.deepEqual(entry.input, ["text", "image"]);
	assert.ok((entry.thinkingLevels as string[]).includes("high"));
	rmSync(dir, { recursive: true, force: true });
});
