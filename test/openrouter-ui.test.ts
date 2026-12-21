import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

const { editLocalPreset, editLocalPresets, editRouting, editRoutingMap, editStringMap } = await import(
	"../extensions/openrouter-tools/ui.ts"
);

function makeUiCtx(
	selects: Array<string | undefined>,
	inputs: Array<string | undefined>,
	notifications: Array<[string, string | undefined]> = [],
	offered: string[][] = [],
	inputPrompts: Array<[string, string]> = [],
) {
	return {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				offered.push(options);
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async (title: string, initial?: string) => {
				inputPrompts.push([title, initial ?? ""]);
				return inputs.shift();
			},
			notify: (message: string, level?: string) => {
				notifications.push([message, level]);
			},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
}

test("editRouting sets a boolean field from a select list", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["allow_fallbacks: (unset)", "true", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { allow_fallbacks: true });
	assert.deepEqual(offered[1], ["true", "false", "Unset"]);
});

test("editRouting deletes a boolean field with Unset", async () => {
	const ctx = makeUiCtx(["allow_fallbacks: true", "Unset", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { allow_fallbacks: true }, false);
	assert.deepEqual(result, {});
});

test("editRouting offers Removed (null) for a boolean field when allowNull is true", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["allow_fallbacks: true", "Removed (null)", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", { allow_fallbacks: true }, true);
	assert.deepEqual(result, { allow_fallbacks: null });
	assert.deepEqual(offered[1], ["true", "false", "Unset", "Removed (null)"]);
});

test("editRouting sets an enum field from a select list", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["data_collection: (unset)", "deny", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { data_collection: "deny" });
	assert.deepEqual(offered[1], ["allow", "deny", "Unset"]);
});

test("editRouting offers and sets metric_percentile", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["metric_percentile: (unset)", "p90", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { metric_percentile: "p90" });
	assert.deepEqual(offered[1], ["p50", "p75", "p90", "p99", "Unset"]);
});

test("editRouting offers and sets the balanced sort", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["sort: (unset)", "balanced", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { sort: "balanced" });
	assert.deepEqual(offered[1], ["price", "throughput", "latency", "balanced", "speed", "efficiency", "speedy-efficiency", "Unset"]);
});

test("editRouting prompts for tokens per message when speed is selected", async () => {
	const prompts: Array<[string, string]> = [];
	const ctx = makeUiCtx(["sort: (unset)", "speed", "Back"], ["900"], [], [], prompts);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { sort: "speed:900" });
	assert.deepEqual(prompts, [["tokens per message (default 700)", "700"]]);
});

test("editRouting shares the stored token count between speed and efficiency", async () => {
	const prompts: Array<[string, string]> = [];
	const ctx = makeUiCtx(["sort: speed:900", "efficiency", "Back"], ["900"], [], [], prompts);
	const result = await editRouting(ctx as any, "Routing", { sort: "speed:900" }, false);
	assert.deepEqual(result, { sort: "efficiency:900" });
	assert.deepEqual(prompts, [["tokens per message (default 900)", "900"]]);
});

test("editRouting prompts for tokens and speed weight when speedy-efficiency is selected", async () => {
	const prompts: Array<[string, string]> = [];
	const ctx = makeUiCtx(["sort: (unset)", "speedy-efficiency", "Back"], ["800", "0.75"], [], [], prompts);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { sort: "speedy-efficiency:800:0.75" });
	assert.deepEqual(prompts, [
		["tokens per message (default 700)", "700"],
		["speed weight 0 to 1 (default 0.5)", "0.5"],
	]);
});

test("editRouting rejects an invalid speed weight and keeps the sort", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(["sort: (unset)", "speedy-efficiency", "Back"], ["700", "1.5"], notifications);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
	assert.deepEqual(notifications, [["sort: invalid speed weight", "warning"]]);
});

test("editRouting replaces the token count when the sort changes", async () => {
	const ctx = makeUiCtx(["sort: speed:900", "throughput", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { sort: "speed:900" }, false);
	assert.deepEqual(result, { sort: "throughput" });
});

test("editRouting rejects an invalid token count and keeps the sort", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(["sort: (unset)", "speed", "Back"], ["0"], notifications);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
	assert.deepEqual(notifications, [["sort: invalid tokens per message", "warning"]]);
});

test("editRouting keeps a boolean field when the select list is cancelled", async () => {
	const ctx = makeUiCtx(["allow_fallbacks: true", undefined, "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { allow_fallbacks: true }, false);
	assert.deepEqual(result, { allow_fallbacks: true });
});

test("editRouting edits max_price keys one at a time", async () => {
	const selects = ["max_price: (unset)", "prompt: (unset)", "completion: (unset)", "Back", "Back"];
	const ctx = makeUiCtx(selects, ["0.4", "1.5"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { max_price: { prompt: 0.4, completion: 1.5 } });
});

test("editRouting accepts zero and clears a max_price key with a blank input", async () => {
	const selects = ["max_price: prompt=0.4", "prompt: 0.4", "completion: (unset)", "Back", "Back"];
	const ctx = makeUiCtx(selects, ["", "0"]);
	const result = await editRouting(ctx as any, "Routing", { max_price: { prompt: 0.4 } }, false);
	assert.deepEqual(result, { max_price: { completion: 0 } });
});

test("editRouting warns on an invalid max_price number and stays in the sub-menu", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(["max_price: (unset)", "prompt: (unset)", "Back", "Back"], ["abc"], notifications);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
	assert.deepEqual(notifications, [["max_price: invalid value", "warning"]]);
});

test("editRouting saves a max_price draft on escape", async () => {
	const ctx = makeUiCtx(["max_price: (unset)", "prompt: (unset)", undefined, "Back"], ["0.4"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { max_price: { prompt: 0.4 } });
});

test("editRouting saves staged edits when escape closes the routing list", async () => {
	const ctx = makeUiCtx(["max_price: (unset)", "prompt: (unset)", "Back", undefined], ["0.4"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { max_price: { prompt: 0.4 } });
});

test("editRouting offers Removed (null) for max_price when allowNull is true", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(["max_price: (unset)", "Removed (null)", "Back"], [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, true);
	assert.deepEqual(result, { max_price: null });
	assert.ok(offered[1].includes("Removed (null)"));
});

test("editRouting edits a list field and rejects a duplicate item", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(["only: (unset)", "Add…", "Add…", "Back", "Back"], ["modal", "modal"], notifications);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { only: ["modal"] });
	assert.deepEqual(notifications, [["only: value already exists", "warning"]]);
});

test("editRouting rejects a blank list item", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(["only: (unset)", "Add…", "Back", "Back"], ["   "], notifications);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
	assert.deepEqual(notifications, [["only: invalid value", "warning"]]);
});

test("editRouting deletes a list item from the item row", async () => {
	const ctx = makeUiCtx(["only: modal,reka", "modal", "Back", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { only: ["modal", "reka"] }, false);
	assert.deepEqual(result, { only: ["reka"] });
});

test("editRouting deletes a list item through Remove…", async () => {
	const ctx = makeUiCtx(["only: modal,reka", "Remove…", "modal", "Back", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { only: ["modal", "reka"] }, false);
	assert.deepEqual(result, { only: ["reka"] });
});

test("editRouting keeps the list draft when the Remove… picker is cancelled", async () => {
	const ctx = makeUiCtx(["only: modal", "Add…", "Remove…", undefined, "Back", "Back"], ["reka"]);
	const result = await editRouting(ctx as any, "Routing", { only: ["modal"] }, false);
	assert.deepEqual(result, { only: ["modal", "reka"] });
});

test("editRouting deletes a list field when the draft is empty", async () => {
	const ctx = makeUiCtx(["only: modal", "modal", "Back", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { only: ["modal"] }, false);
	assert.deepEqual(result, {});
});

test("editRouting sets a single throughput value", async () => {
	const ctx = makeUiCtx(["preferred_min_throughput: (unset)", "Single value", "Back"], ["120"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { preferred_min_throughput: 120 });
});

test("editRouting deletes a single limit value with a blank input", async () => {
	const ctx = makeUiCtx(["preferred_max_latency: 0.5", "Single value", "Back"], [""]);
	const result = await editRouting(ctx as any, "Routing", { preferred_max_latency: 0.5 }, false);
	assert.deepEqual(result, {});
});

test("editRouting warns on an invalid limit and repeats the picker", async () => {
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = makeUiCtx(
		["preferred_min_throughput: (unset)", "Single value", "Single value", "Back"],
		["hard", "50"],
		notifications,
	);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { preferred_min_throughput: 50 });
	assert.deepEqual(notifications, [["preferred_min_throughput: invalid value", "warning"]]);
});

test("editRouting edits percentile limits through a sub-menu", async () => {
	const selects = ["preferred_max_latency: (unset)", "Percentiles", "p50: (unset)", "p90: (unset)", "Back", "Back"];
	const ctx = makeUiCtx(selects, ["0.5", "1.5"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, { preferred_max_latency: { p50: 0.5, p90: 1.5 } });
});

test("editRouting unsets and removes a limit field", async () => {
	let ctx = makeUiCtx(["preferred_min_throughput: 10", "Unset", "Back"], []);
	assert.deepEqual(
		await editRouting(ctx as any, "Routing", { preferred_min_throughput: 10 }, false),
		{},
	);
	ctx = makeUiCtx(["preferred_min_throughput: 10", "Removed (null)", "Back"], []);
	assert.deepEqual(
		await editRouting(ctx as any, "Routing", { preferred_min_throughput: 10 }, true),
		{ preferred_min_throughput: null },
	);
});

test("global routing never offers Removed (null)", async () => {
	const offered: string[][] = [];
	const selects = [
		"only: (unset)",
		"Back",
		"max_price: (unset)",
		"Back",
		"preferred_min_throughput: (unset)",
		undefined,
		"allow_fallbacks: (unset)",
		undefined,
		"Back",
	];
	const ctx = makeUiCtx(selects, [], [], offered);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
	for (const options of offered) assert.ok(!options.includes("Removed (null)"));
});

test("editStringMap Add reuses an existing unprefixed model key", async () => {
	const selects = ["Add…", "vendor/model", ":nitro", "Back"];
	const ctx = makeUiCtx(selects, []);
	const result = await editStringMap(ctx as any, "Per-model suffixes", { "vendor/model": "old" }, () => [
		{ value: ":nitro", label: ":nitro" },
	]);
	assert.deepEqual(result, { "vendor/model": ":nitro" });
	assert.equal("openrouter/vendor/model" in result, false);
});

test("editStringMap Add for :free keeps the base model override", async () => {
	const selects = ["Add…", "vendor/model:free", "flex", "Back"];
	const ctx = makeUiCtx(selects, []);
	ctx.modelRegistry = { getModelsOfType: () => [{ id: "vendor/model:free" }] } as never;
	const result = await editStringMap(ctx as any, "Per-model service tiers", { "vendor/model": "priority" }, () => [
		{ value: "flex", label: "flex" },
		{ value: "priority", label: "priority" },
	]);
	assert.deepEqual(result, { "vendor/model": "priority", "openrouter/vendor/model:free": "flex" });
});

test("editRoutingMap Add for :free keeps the base model override", async () => {
	const selects = ["Add…", "vendor/model:free", "allow_fallbacks: (unset)", "true", "Back", "Back"];
	const ctx = makeUiCtx(selects, []);
	ctx.modelRegistry = { getModelsOfType: () => [{ id: "vendor/model:free" }] } as never;
	const result = await editRoutingMap(ctx as any, "Per-model routing", {
		"vendor/model": { sort: "throughput" },
	});
	assert.deepEqual(result, {
		"vendor/model": { sort: "throughput" },
		"openrouter/vendor/model:free": { allow_fallbacks: true },
	});
});

test("editRoutingMap Add reuses an existing unprefixed model key", async () => {
	const selects = [
		"Add…",
		"vendor/model",
		"allow_fallbacks: (unset)",
		"true",
		"Back",
		"Back",
	];
	const ctx = makeUiCtx(selects, []);
	const result = await editRoutingMap(ctx as any, "Per-model routing", {
		"vendor/model": { sort: "throughput" },
	});
	assert.deepEqual(result, { "vendor/model": { sort: "throughput", allow_fallbacks: true } });
	assert.equal("openrouter/vendor/model" in result, false);
});

test("editRoutingMap Add keeps the existing entry fields", async () => {
	const selects = ["Add…", "vendor/model", "max_price: (unset)", "prompt: (unset)", "Back", "Back", "Back"];
	const inputs = ["0.3"];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: () => {},
		},
		modelRegistry: {
			getModelsOfType: () => [{ id: "vendor/model" }],
		},
	};
	const result = await editRoutingMap(ctx as any, "Per-model routing", {
		"openrouter/vendor/model": { sort: "throughput" },
	});
	assert.deepEqual(result["openrouter/vendor/model"], { sort: "throughput", max_price: { prompt: 0.3 } });
});

test("editRoutingMap saves pending edits on escape", async () => {
	const selects = [
		"openrouter/vendor/model",
		"Edit",
		"max_price: (unset)",
		"prompt: (unset)",
		"Back",
		undefined,
		"Back",
	];
	const ctx = makeUiCtx(selects, ["0.4"]);
	const result = await editRoutingMap(ctx as any, "Per-model routing", {
		"openrouter/vendor/model": { sort: "throughput" },
	});
	assert.deepEqual(result["openrouter/vendor/model"], { sort: "throughput", max_price: { prompt: 0.4 } });
});

test("editRoutingMap Add saves pending edits on escape", async () => {
	const selects = [
		"Add…",
		"vendor/model",
		"max_price: (unset)",
		"prompt: (unset)",
		"Back",
		undefined,
		"Back",
	];
	const ctx = makeUiCtx(selects, ["0.4"]);
	const result = await editRoutingMap(ctx as any, "Per-model routing", {});
	assert.deepEqual(result, { "openrouter/vendor/model": { max_price: { prompt: 0.4 } } });
});

test("editLocalPreset saves pending routing edits on escape", async () => {
	const selects = [
		"Routing fields: sort=throughput",
		"max_price: (unset)",
		"prompt: (unset)",
		"Back",
		undefined,
	];
	const ctx = makeUiCtx(selects, ["0.4"]);
	const result = await editLocalPreset(ctx as any, "Local presets", "fast", {
		model: "vendor/model",
		routing: { sort: "throughput" },
	});
	assert.deepEqual(result, { model: "vendor/model", routing: { sort: "throughput", max_price: { prompt: 0.4 } } });
});

test("editLocalPreset saves a max_price draft when escape closes the price menu", async () => {
	const selects = [
		"Routing fields: max_price=prompt=0.3,completion=1.5",
		"max_price: prompt=0.3,completion=1.5",
		"prompt: 0.3",
		undefined,
		"Back",
		undefined,
	];
	const ctx = makeUiCtx(selects, ["0.4"]);
	const result = await editLocalPreset(ctx as any, "Local presets", "fast", {
		model: "vendor/model",
		routing: { max_price: { prompt: 0.3, completion: 1.5 } },
	});
	assert.deepEqual(result, { model: "vendor/model", routing: { max_price: { prompt: 0.4, completion: 1.5 } } });
});

test("the global routing row saves pending edits on escape", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-ui-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ openrouter: { routing: { sort: "throughput" } } }),
		);
		const selects = [
			"Routing fields (1)",
			"max_price: (unset)",
			"prompt: (unset)",
			"Back",
			undefined,
			"Done",
		];
		const ctx: any = makeUiCtx(selects, ["0.4"]);
		ctx.hasUI = true;
		let refreshCalls = 0;
		ctx.modelRegistry.refresh = async () => {
			refreshCalls++;
			return { errors: new Map() };
		};
		const { default: register } = await import("../extensions/openrouter-tools/index.ts");
		const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
		register({
			registerTool: () => {},
			registerProvider: () => {},
			registerCommand: (name: string, options: any) => {
				commands[name] = options;
			},
			on: () => {},
		} as any);
		await commands.openrouter.handler("", ctx);
		assert.equal(refreshCalls, 1);
		const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
		assert.deepEqual(saved.openrouter.routing, { sort: "throughput", max_price: { prompt: 0.4 } });
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the per-model routing row discards Back without saving or refreshing", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-ui-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ openrouter: { modelRouting: { "openrouter/vendor/model": { sort: "throughput" } } } }),
		);
		const selects = ["Per-model routing (1)", "Back", "Done"];
		const ctx: any = makeUiCtx(selects, []);
		ctx.hasUI = true;
		let refreshCalls = 0;
		ctx.modelRegistry.refresh = async () => {
			refreshCalls++;
			return { errors: new Map() };
		};
		const { default: register } = await import("../extensions/openrouter-tools/index.ts");
		const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
		register({
			registerTool: () => {},
			registerProvider: () => {},
			registerCommand: (name: string, options: any) => {
				commands[name] = options;
			},
			on: () => {},
		} as any);
		await commands.openrouter.handler("", ctx);
		assert.equal(refreshCalls, 0);
		const saved = JSON.parse(readFileSync(join(dir, "settings.json"), "utf8"));
		assert.deepEqual(saved.openrouter, {
			modelRouting: { "openrouter/vendor/model": { sort: "throughput" } },
		});
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an /openrouter save syncs virtual presets after the refresh finishes", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-ui-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		writeFileSync(
			join(dir, "settings.json"),
			JSON.stringify({ openrouter: { localPresets: { fast: { model: "vendor/model" } } } }),
		);
		const registered = new Map<string, Record<string, any>>();
		const ctx: any = makeUiCtx(["Service tier: auto", "priority", "Done"], []);
		ctx.hasUI = true;
		let routeDuringRefresh: string | undefined;
		ctx.modelRegistry.refresh = async () => {
			routeDuringRefresh = registered.get("@pi-preset/fast")?.route({ thinkingLevel: "high" }).model.samplingParams?.service_tier;
			return { errors: new Map() };
		};
		const { default: register } = await import("../extensions/openrouter-tools/index.ts");
		const commands: Record<string, { handler: (args: string, ctx: any) => Promise<void> }> = {};
		register({
			registerTool: () => {},
			registerProvider: () => {},
			registerVirtualModel: (definition: Record<string, any>) => registered.set(String(definition.id), definition),
			unregisterVirtualModel: (provider: string, id: string) => registered.delete(id),
			registerCommand: (name: string, options: any) => {
				commands[name] = options;
			},
			on: () => {},
		} as any);
		await commands.openrouter.handler("", ctx);
		assert.equal(routeDuringRefresh, undefined);
		assert.equal(
			registered.get("@pi-preset/fast")?.route({ thinkingLevel: "high" }).model.samplingParams?.service_tier,
			"priority",
		);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("editLocalPreset edits suffix, tier, and routing rows", async () => {
	const selects = [
		"Suffix: (global default)",
		":nitro",
		"Service tier: (global default)",
		"priority",
		"Routing fields: (none)",
		"max_price: (unset)",
		"prompt: (unset)",
		"completion: (unset)",
		"Back",
		"Back",
		"Back",
	];
	const inputs = ["0.4", "1.5"];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: () => {},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
	const result = await editLocalPreset(ctx as any, "Local presets", "fast", { model: "vendor/model" });
	assert.deepEqual(result, {
		model: "vendor/model",
		suffix: ":nitro",
		serviceTier: "priority",
		routing: { max_price: { prompt: 0.4, completion: 1.5 } },
	});
});

test("editLocalPresets adds and removes presets", async () => {
	const selects = ["Add…", "vendor/model", "Back", "fast", "Remove", "Back"];
	const inputs = ["fast"];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: () => {},
		},
		modelRegistry: {
			getModelsOfType: () => [
				{ id: "vendor/model" },
				{ id: "@preset/remote" },
				{ id: "@pi-preset/other" },
			],
		},
	};
	const result = await editLocalPresets(ctx as any, "Local presets", {});
	assert.deepEqual(result, {});
});

test("editLocalPresets adds a preset", async () => {
	const selects = ["Add…", "vendor/model", "Back", "Back"];
	const inputs = ["fast"];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: () => {},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
	const result = await editLocalPresets(ctx as any, "Local presets", {});
	assert.deepEqual(result, { fast: { model: "vendor/model" } });
});

test("editLocalPresets rejects an invalid preset name", async () => {
	const selects = ["Add…", "Back"];
	const inputs = ["bad name"];
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: (message: string, level?: string) => {
				notifications.push([message, level]);
			},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
	const result = await editLocalPresets(ctx as any, "Local presets", {});
	assert.deepEqual(result, {});
	assert.deepEqual(notifications, [
		["A preset name must be non-empty and must not contain whitespace or a slash.", "warning"],
	]);
});

test("editLocalPresets rejects a duplicate preset name", async () => {
	const selects = ["Add…", "Back"];
	const inputs = ["fast"];
	const notifications: Array<[string, string | undefined]> = [];
	const ctx = {
		mode: "print",
		ui: {
			select: async (_title: string, options: string[]) => {
				const want = selects.shift();
				assert.ok(want === undefined || options.includes(want), `missing option ${want} in ${options.join(", ")}`);
				return want;
			},
			input: async () => inputs.shift(),
			notify: (message: string, level?: string) => {
				notifications.push([message, level]);
			},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
	const result = await editLocalPresets(ctx as any, "Local presets", {
		fast: { model: "vendor/model" },
	});
	assert.deepEqual(result, { fast: { model: "vendor/model" } });
	assert.deepEqual(notifications, [["Preset fast already exists.", "warning"]]);
});

test("editRouting preserves a null max_price override when Back closes the sub-menu", async () => {
	const ctx = makeUiCtx(["max_price: (removed)", "Back", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { max_price: null }, true);
	assert.deepEqual(result, { max_price: null });
});

test("editRouting preserves a null list override when Back closes the sub-menu", async () => {
	const ctx = makeUiCtx(["only: (removed)", "Back", "Back"], []);
	const result = await editRouting(ctx as any, "Routing", { only: null }, true);
	assert.deepEqual(result, { only: null });
});

test("editRouting keeps a single limit value when Back closes the Percentiles sub-menu", async () => {
	const ctx = makeUiCtx(
		["preferred_min_throughput: 50", "Percentiles", "Back", "Back"],
		[],
	);
	const result = await editRouting(ctx as any, "Routing", { preferred_min_throughput: 50 }, false);
	assert.deepEqual(result, { preferred_min_throughput: 50 });
});

test("editLocalPreset sets the strict tool value", async () => {
	const ctx = makeUiCtx(["Strict tools: (global default)", "false", "Back"], []);
	const result = await editLocalPreset(ctx as any, "Local presets", "fast", { model: "vendor/model" });
	assert.deepEqual(result, { model: "vendor/model", strictTools: false });
});

test("editLocalPreset clears the strict tool value with the global default", async () => {
	const ctx = makeUiCtx(["Strict tools: false", "(global default)", "Back"], []);
	const result = await editLocalPreset(ctx as any, "Local presets", "fast", {
		model: "vendor/model",
		strictTools: false,
	});
	assert.deepEqual(result, { model: "vendor/model" });
});

test("the OpenRouter menu shows the strict tool rows", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-ui-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	try {
		writeFileSync(join(dir, "settings.json"), JSON.stringify({}));
		const offered: string[][] = [];
		const notifications: Array<[string, string | undefined]> = [];
		const ctx: any = makeUiCtx([], [], notifications);
		ctx.hasUI = true;
		ctx.ui.select = async (_title: string, options: string[]) => {
			offered.push(options);
			if (offered.length === 1) {
				const row = options.find((label) => label.startsWith("Strict tools: "));
				assert.ok(row, `missing strict tools row in ${options.join(", ")}`);
				return row;
			}
			if (offered.length === 2) return undefined;
			if (offered.length === 3) {
				const preset = options.find((label) => label.startsWith("Per-model strict tools ("));
				assert.ok(preset, `missing per-model strict tools row in ${options.join(", ")}`);
				return preset;
			}
			if (offered.length === 4) {
				const back = options.find((label) => label === "Back");
				assert.ok(back, `missing Back in ${options.join(", ")}`);
				return back;
			}
			const done = options.find((label) => label === "Done");
			assert.ok(done, `missing Done in ${options.join(", ")}`);
			return done;
		};
		const { default: register } = await import("../extensions/openrouter-tools/index.ts");
		const commands: Record<string, { description: string; handler: (args: string, ctx: any) => Promise<void> }> = {};
		register({
			registerProvider: () => {},
			registerCommand: (name: string, options: any) => {
				commands[name] = options;
			},
			registerTool: () => {},
			on: () => {},
		} as any);
		await commands.openrouter.handler("", ctx);
		assert.deepEqual(offered[1], ["(global default)", "false", "true"]);
		assert.equal(offered.length, 5);
		assert.deepEqual(notifications, []);
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the routing rows show the new value after a field edit", async () => {
	const offered: string[][] = [];
	const ctx = makeUiCtx(
		["allow_fallbacks: (unset)", "true", "max_price: (unset)", "Back"],
		[],
		[],
		offered,
	);
	const result = await editRouting(ctx, "Routing", {}, false);
	assert.equal(result?.max_price, undefined);
	assert.ok(
		offered.some((options) => options.includes("allow_fallbacks: true")),
		"the row list shows the edited field value",
	);
});

test("the local preset rows show the new model after the picker returns", async () => {
	const offered: string[][] = [];
	const ctx: any = makeUiCtx(
		["Model: start/model", "vendor/model", "Back"],
		[],
		[],
		offered,
	);
	const preset = await editLocalPreset(ctx, "Local preset", "fast", { model: "start/model" });
	assert.equal(preset?.model, "vendor/model");
	assert.ok(
		offered.some((options) => options.includes("Model: vendor/model")),
		"the row list shows the model that the picker returned",
	);
});
