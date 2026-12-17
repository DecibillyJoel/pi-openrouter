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

const { editRoutingMap } = await import("../extensions/openrouter-tools/ui.ts");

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
