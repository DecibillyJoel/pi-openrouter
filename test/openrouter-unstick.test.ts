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

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-unstick-"));
process.env.PI_CODING_AGENT_DIR = dir;
writeFileSync(join(dir, "settings.json"), JSON.stringify({ openrouter: {} }));

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

const { stickyKey, readStickyGeneration, StickyEntryType } = await import(
	"../extensions/openrouter-tools/unstick.ts"
);

type Handler = (event: any, ctx: any) => Promise<any> | any;

async function loadExtension(branch: any[]) {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, { handler: (args: string, ctx: any) => Promise<void> | void }>();
	const appended: { customType: string; data: unknown }[] = [];
	const notifications: { text: string; level: string }[] = [];
	const sessionManager = {
		getSessionId: () => "session-abc",
		getBranch: () => branch,
	};
	const ctx = {
		sessionManager,
		model: { provider: "openrouter", id: "vendor/model" },
		ui: {
			notify: (text: string, level: string) => {
				notifications.push({ text, level });
			},
		},
	};
	const pi = {
		registerTool: () => {},
		registerProvider: () => {},
		registerVirtualModel: () => {},
		unregisterVirtualModel: () => {},
		on: (event: string, handler: Handler) => {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand: (name: string, options: { handler: (args: string, ctx: any) => Promise<void> | void }) => {
			commands.set(name, options);
		},
		appendEntry: (customType: string, data: unknown) => {
			branch.push({ type: "custom", customType, data, id: `entry-${branch.length}` });
			appended.push({ customType, data });
		},
	};
	const { default: extension } = await import("../extensions/openrouter-tools/index.ts");
	extension(pi as never);
	return { handlers, commands, ctx, notifications, appended, branch };
}

test("stickyKey appends the generation and caps the key length", () => {
	assert.equal(stickyKey("session-abc", 0), "session-abc");
	assert.equal(stickyKey("session-abc", 1), "session-abc-u1");
	assert.equal(stickyKey("session-abc", 12), "session-abc-u12");
	const long = stickyKey("x".repeat(300), 3);
	assert.equal(long.length, 256);
	assert.ok(long.endsWith("-u3"));
});

test("readStickyGeneration returns the newest valid sticky entry", () => {
	assert.equal(StickyEntryType, "pi-openrouter-sticky");
	assert.equal(readStickyGeneration([]), 0);
	assert.equal(
		readStickyGeneration([
			{ type: "custom", customType: StickyEntryType, data: { generation: 1 } },
			{ type: "custom", customType: "other-entry", data: { generation: 9 } },
			{ type: "custom", customType: StickyEntryType, data: { generation: 2 } },
			{ type: "custom", customType: "pi-context-skill", data: { version: 1 } },
		]),
		2,
	);
	assert.equal(
		readStickyGeneration([
			{ type: "custom", customType: StickyEntryType, data: { generation: 3 } },
			{ type: "custom", customType: StickyEntryType, data: { generation: -1 } },
			{ type: "custom", customType: StickyEntryType, data: { generation: 1.5 } },
		]),
		3,
	);
});

test("before_provider_headers rotates an existing x-session-id header", async () => {
	const harness = await loadExtension([
		{ type: "custom", customType: StickyEntryType, data: { generation: 2 } },
	]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook, "the extension registers a before_provider_headers handler");
	const headers: Record<string, string | null> = {
		"X-Session-Id": "session-abc",
		"content-type": "application/json",
	};
	await hook({ type: "before_provider_headers", headers }, harness.ctx);
	assert.equal(headers["X-Session-Id"], "session-abc-u2");
	assert.equal(headers["content-type"], "application/json");
});

test("before_provider_headers adds x-session-id for an OpenRouter request when missing", async () => {
	const harness = await loadExtension([
		{ type: "custom", customType: StickyEntryType, data: { generation: 1 } },
	]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook);
	const headers: Record<string, string | null> = { accept: "application/json" };
	await hook({ type: "before_provider_headers", headers }, {
		...harness.ctx,
		model: { provider: "openrouter-presets", id: "@pi-preset/fast" },
	});
	assert.equal(headers["x-session-id"], "session-abc-u1");
});

test("before_provider_headers leaves headers unchanged without a sticky entry", async () => {
	const harness = await loadExtension([]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook);
	const headers: Record<string, string | null> = { "x-session-id": "session-abc" };
	await hook({ type: "before_provider_headers", headers }, harness.ctx);
	assert.equal(headers["x-session-id"], "session-abc");
	const other: Record<string, string | null> = { accept: "application/json" };
	await hook(
		{ type: "before_provider_headers", headers: other },
		{ ...harness.ctx, model: { provider: "anthropic", id: "vendor/model" } },
	);
	assert.deepEqual(other, { accept: "application/json" });
});

test("before_provider_headers leaves a non-OpenRouter request unchanged", async () => {
	const harness = await loadExtension([
		{ type: "custom", customType: StickyEntryType, data: { generation: 1 } },
	]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook);
	const headers: Record<string, string | null> = { accept: "application/json" };
	await hook(
		{ type: "before_provider_headers", headers },
		{ ...harness.ctx, model: { provider: "anthropic", id: "vendor/model" } },
	);
	assert.deepEqual(headers, { accept: "application/json" });
});

test("before_provider_headers keeps an existing x-session-id of another provider", async () => {
	const harness = await loadExtension([
		{ type: "custom", customType: StickyEntryType, data: { generation: 1 } },
	]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook);
	const headers: Record<string, string | null> = { "x-session-id": "other-session" };
	await hook(
		{ type: "before_provider_headers", headers },
		{ ...harness.ctx, model: { provider: "anthropic", id: "vendor/model" } },
	);
	assert.equal(headers["x-session-id"], "other-session");
});

test("/unstick rotates the session key and appends a persistent entry", async () => {
	const harness = await loadExtension([]);
	const command = harness.commands.get("unstick");
	assert.ok(command, "the extension registers an unstick command");
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 1 } }]);
	assert.match(harness.notifications.at(-1)?.text ?? "", /-u1/);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended[1], { customType: StickyEntryType, data: { generation: 2 } });
	assert.match(harness.notifications.at(-1)?.text ?? "", /-u2/);
});

test("a reloaded session keeps the persisted sticky key and rotates from it", async () => {
	const harness = await loadExtension([
		{ type: "custom", customType: StickyEntryType, data: { generation: 2 } },
	]);
	const hook = harness.handlers.get("before_provider_headers")?.[0];
	assert.ok(hook);
	const headers: Record<string, string | null> = { "x-session-id": "session-abc" };
	await hook({ type: "before_provider_headers", headers }, harness.ctx);
	assert.equal(headers["x-session-id"], "session-abc-u2");
	const command = harness.commands.get("unstick");
	assert.ok(command);
	await command.handler("", harness.ctx);
	assert.deepEqual(harness.appended, [{ customType: StickyEntryType, data: { generation: 3 } }]);
});
