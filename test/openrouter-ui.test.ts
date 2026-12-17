import assert from "node:assert/strict";
import { registerHooks } from "node:module";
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

const { editLocalPreset, editLocalPresets, editRouting, editRoutingMap } = await import(
	"../extensions/openrouter-tools/ui.ts"
);

function makeUiCtx(
	selects: Array<string | undefined>,
	inputs: Array<string | undefined>,
	notifications: Array<[string, string | undefined]> = [],
	offered: string[][] = [],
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
			input: async () => inputs.shift(),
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

test("editRouting keeps a boolean field when the select list is cancelled", async () => {
	const ctx = makeUiCtx(["allow_fallbacks: true"], []);
	const result = await editRouting(ctx as any, "Routing", { allow_fallbacks: true }, false);
	assert.deepEqual(result, { allow_fallbacks: true });
});

test("editRoutingMap Add keeps the existing entry fields", async () => {
	const selects = ["Add…", "vendor/model", "max_price: (unset)", "Back", "Back"];
	const inputs = ["prompt=0.3"];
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

test("editLocalPreset edits suffix, tier, and routing rows", async () => {
	const selects = [
		"Suffix: (global default)",
		":nitro",
		"Service tier: (global default)",
		"priority",
		"Routing fields: (none)",
		"max_price: (unset)",
		"Back",
		"Back",
	];
	const inputs = ["prompt=0.4,completion=1.5"];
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
