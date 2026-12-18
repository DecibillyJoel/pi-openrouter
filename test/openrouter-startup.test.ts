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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-startup-"));
process.env.PI_CODING_AGENT_DIR = dir;

const storedChat = {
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

const storedClassifier = {
	id: "cloudflare/clef",
	name: "Clef",
	type: "classifier",
	provider: "openrouter",
	api: "typesafe-system-one",
	baseUrl: "https://openrouter.ai/api/v1",
	input: ["text"],
	contextWindow: 262144,
	cost: { input: 0.1, output: 0, cacheRead: 0, cacheWrite: 0 },
};

writeFileSync(
	join(dir, "models-store.json"),
	JSON.stringify({ openrouter: { models: [storedChat, storedClassifier], checkedAt: 123 } }),
);

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

test("createOpenRouterProvider exposes stored models before any refresh", async () => {
	const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");
	const provider = createOpenRouterProvider();
	const chatIds = (provider.getModels() as unknown as Record<string, any>[]).map((model) => model.id);
	assert.ok(chatIds.includes(storedChat.id), "the stored chat model is exposed before refresh");
	const allIds = ((provider.getAllModels?.() ?? provider.getModels()) as unknown as Record<string, any>[]).map(
		(model) => model.id,
	);
	assert.ok(allIds.includes(storedChat.id), "the stored chat model is in getAllModels");
	assert.ok(allIds.includes(storedClassifier.id), "the stored classifier is in getAllModels");
	assert.ok(allIds.includes("~typesafe/jev-latest"), "the static classifier floor remains");
});
