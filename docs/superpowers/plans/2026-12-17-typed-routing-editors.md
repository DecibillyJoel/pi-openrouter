# Typed Routing Editors Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the text input for OpenRouter routing fields with editors that match the field type.

**Architecture:** `editRouting` keeps the same field list and calls a new `editRoutingField` dispatcher. Boolean and enum fields use a select list. Object and list fields use sub-menus with numeric or text inputs. All validation reuses `parseRoutingFieldValue` and `normalizeRoutingValue` in `config.ts`.

**Tech Stack:** TypeScript, pi extension UI (`ctx.ui.select`, `ctx.ui.input`, `ctx.ui.notify`, `searchableList`), `node --test` with type stripping.

**Spec:** `docs/superpowers/specs/2026-12-17-typed-routing-editors-design.md`

## Global Constraints

- Do not modify `extensions/openrouter-tools/config.ts`.
- Menu row labels keep the current `${field}: ${text}` form. `text` is `(unset)`, `(removed)`, or `formatRoutingFieldValue`.
- `Removed (null)` appears only when `allowNull` is true.
- Use British spelling in documentation.
- `npm test` and `npm run typecheck` must pass after each task.

## Review Focus

- Global routing passes `allowNull=false` and must not show `Removed (null)`. Per-model routing and local presets pass `allowNull=true` and must show it in every editor.
- A numeric input of `0` is valid (`numericValue` accepts values `>= 0`).
- Escape in a sub-menu, numeric input, or text input discards the draft for that field. Escape in the `Remove…` picker returns to the list sub-menu.
- Empty drafts delete the field. The editor never saves `{}` or `[]`.
- A duplicate list item, a blank list item, and an invalid number must warn and must not modify the draft.

---

### Task 1: Boolean and enum field selects

**Files:**
- Modify: `extensions/openrouter-tools/ui.ts` (imports, new `FieldEditResult`, `editChoiceField`, `editRoutingField`, `editRouting` body at ~:311)
- Test: `test/openrouter-ui.test.ts`

**Interfaces:**
- Consumes: `ROUTING_FIELDS`, `DATA_COLLECTION_VALUES`, `SORT_VALUES`, `parseRoutingFieldValue`, `formatRoutingFieldValue`, `RoutingField`, `RoutingValue`, `ModelRoutingConfig` from `./config.js`. It also uses `searchableList` from the same file.
- Produces (not exported):
  - `type FieldEditResult = { action: "set"; value: RoutingValue } | { action: "delete" } | { action: "cancel" }`
  - `async function editChoiceField(ctx: ExtensionCommandContext, field: RoutingField, values: readonly string[], allowNull: boolean): Promise<FieldEditResult>`
  - `async function editRoutingField(ctx: ExtensionCommandContext, field: RoutingField, current: RoutingValue | null | undefined, allowNull: boolean): Promise<FieldEditResult>`

- [ ] **Step 1: Write the failing tests**

In `test/openrouter-ui.test.ts`, add `editRouting` to the import:

```ts
const { editLocalPreset, editLocalPresets, editRouting, editRoutingMap } = await import("../extensions/openrouter-tools/ui.ts");
```

Add this helper below the import:

```ts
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
```

Add these tests:

```ts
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
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `cd /home/joe/Projects/GitHub/pi-openrouter && npm test`
Expected: the import of `editRouting` fails, or the tests fail on the new select flows.

- [ ] **Step 3: Implement the choice editors in `extensions/openrouter-tools/ui.ts`**

Add `DATA_COLLECTION_VALUES` and `SORT_VALUES` to the config imports.

Add these items before `editRouting`:

```ts
type FieldEditResult = { action: "set"; value: RoutingValue } | { action: "delete" } | { action: "cancel" };

const BOOLEAN_FIELDS = new Set<RoutingField>([
	"allow_fallbacks",
	"require_parameters",
	"zdr",
	"enforce_distillable_text",
]);

async function editChoiceField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	values: readonly string[],
	allowNull: boolean,
): Promise<FieldEditResult> {
	const options = [...values, "Unset", ...(allowNull ? ["Removed (null)"] : [])];
	const choice = await ctx.ui.select(field, options);
	if (choice === undefined) return { action: "cancel" };
	if (choice === "Unset") return { action: "delete" };
	if (choice === "Removed (null)") return { action: "set", value: null };
	const parsed = parseRoutingFieldValue(field, choice);
	if (parsed === undefined) {
		ctx.ui.notify(`${field}: invalid value`, "warning");
		return { action: "cancel" };
	}
	return { action: "set", value: parsed };
}

async function editRoutingField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	current: RoutingValue | null | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	if (BOOLEAN_FIELDS.has(field)) return editChoiceField(ctx, field, ["true", "false"], allowNull);
	if (field === "data_collection") return editChoiceField(ctx, field, DATA_COLLECTION_VALUES, allowNull);
	if (field === "sort") return editChoiceField(ctx, field, SORT_VALUES, allowNull);
	const currentText = current === undefined || current === null ? "" : formatRoutingFieldValue(field, current);
	const input = await ctx.ui.input(field, currentText);
	if (input === undefined) return { action: "cancel" };
	const trimmed = input.trim();
	if (trimmed === "") return { action: "delete" };
	if (trimmed === "null" && allowNull) return { action: "set", value: null };
	const parsed = parseRoutingFieldValue(field, trimmed);
	if (parsed === undefined) {
		ctx.ui.notify(`${field}: invalid value`, "warning");
		return { action: "cancel" };
	}
	return { action: "set", value: parsed };
}
```

In `editRouting`, replace the block after `const field = choice as RoutingField;` through the end of the loop body with:

```ts
const result = await editRoutingField(ctx, field, next[field], allowNull);
if (result.action === "cancel") continue;
if (result.action === "delete") delete next[field];
else next[field] = result.value;
```

The other fields keep the old text input until Task 2.

- [ ] **Step 4: Run the tests and typecheck**

Run: `npm test && npm run typecheck`
Expected: all tests pass and `tsc -p .` exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/ui.ts test/openrouter-ui.test.ts
git commit -m "Add typed boolean and enum routing editors"
```

---

### Task 2: Sub-menu editors for object and list fields

**Files:**
- Modify: `extensions/openrouter-tools/ui.ts`
- Modify: `README.md`
- Test: `test/openrouter-ui.test.ts`

**Interfaces:**
- Consumes: `FieldEditResult`, `editChoiceField`, `editRoutingField` from Task 1. It uses `MAX_PRICE_KEYS`, `PERCENTILE_KEYS`, `RoutingField`, `RoutingValue` from `./config.js`. It also uses `searchableList` and `ListRow` from the same file.
- Produces (not exported):
  - `type NumericInput = { kind: "value"; value: number } | { kind: "blank" } | { kind: "cancel" } | { kind: "invalid" }`
  - `async function readNumber(ctx: ExtensionCommandContext, title: string, current: number | undefined): Promise<NumericInput>`
  - `function numberMap(value: RoutingValue | null | undefined, keys: readonly string[]): Record<string, number> | undefined`
  - `async function editNumberMapField(ctx: ExtensionCommandContext, field: RoutingField, keys: readonly string[], initial: Record<string, number> | undefined, allowNull: boolean): Promise<FieldEditResult>`
  - `async function editListField(ctx: ExtensionCommandContext, field: RoutingField, current: string[] | undefined, allowNull: boolean): Promise<FieldEditResult>`
  - `async function editLimitField(ctx: ExtensionCommandContext, field: "preferred_min_throughput" | "preferred_max_latency", current: RoutingValue | null | undefined, allowNull: boolean): Promise<FieldEditResult>`

- [ ] **Step 1: Write the failing tests**

Add these tests to `test/openrouter-ui.test.ts`:

```ts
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

test("editRouting discards a max_price draft on escape", async () => {
	const ctx = makeUiCtx(["max_price: (unset)", "prompt: (unset)"], ["0.4"]);
	const result = await editRouting(ctx as any, "Routing", {}, false);
	assert.deepEqual(result, {});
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
```

Update the two existing tests that use `max_price`:

- In `test("editRoutingMap Add keeps the existing entry fields")`, modify the selects to `["Add…", "vendor/model", "max_price: (unset)", "prompt: (unset)", "Back", "Back", "Back"]` and the inputs to `["0.3"]`.
- In `test("editLocalPreset edits suffix, tier, and routing rows")`, modify the selects to `["Suffix: (global default)", ":nitro", "Service tier: (global default)", "priority", "Routing fields: (none)", "max_price: (unset)", "prompt: (unset)", "completion: (unset)", "Back", "Back", "Back"]` and the inputs to `["0.4", "1.5"]`.

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test`
Expected: the new tests fail because object and list fields still open a text input.

- [ ] **Step 3: Implement the sub-menu editors**

Add `MAX_PRICE_KEYS` and `PERCENTILE_KEYS` to the config imports.

Add this code before `editRoutingField`:

```ts
type NumericInput = { kind: "value"; value: number } | { kind: "blank" } | { kind: "cancel" } | { kind: "invalid" };

async function readNumber(
	ctx: ExtensionCommandContext,
	title: string,
	current: number | undefined,
): Promise<NumericInput> {
	const input = await ctx.ui.input(title, current === undefined ? "" : String(current));
	if (input === undefined) return { kind: "cancel" };
	const trimmed = input.trim();
	if (trimmed === "") return { kind: "blank" };
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed) || parsed < 0) return { kind: "invalid" };
	return { kind: "value", value: parsed };
}

function numberMap(value: RoutingValue | null | undefined, keys: readonly string[]): Record<string, number> | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const source = value as Record<string, unknown>;
	const result: Record<string, number> = {};
	for (const key of keys) {
		const amount = source[key];
		if (typeof amount === "number") result[key] = amount;
	}
	return result;
}

async function editNumberMapField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	keys: readonly string[],
	initial: Record<string, number> | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	const draft: Record<string, number> = { ...(initial ?? {}) };
	while (true) {
		const rows: ListRow[] = keys.map((key) => ({
			value: key,
			label: `${key}: ${draft[key] === undefined ? "(unset)" : String(draft[key])}`,
		}));
		rows.push({ value: "__map_unset__", label: "Unset field" });
		if (allowNull) rows.push({ value: "__map_null__", label: "Removed (null)" });
		rows.push({ value: "__map_back__", label: "Back" });
		const choice = await searchableList(ctx, field, rows);
		if (choice === undefined) return { action: "cancel" };
		if (choice === "__map_back__") {
			return Object.keys(draft).length > 0
				? { action: "set", value: draft as unknown as RoutingValue }
				: { action: "delete" };
		}
		if (choice === "__map_unset__") return { action: "delete" };
		if (choice === "__map_null__") return { action: "set", value: null };
		const result = await readNumber(ctx, choice, draft[choice]);
		if (result.kind === "cancel") return { action: "cancel" };
		if (result.kind === "blank") delete draft[choice];
		else if (result.kind === "invalid") ctx.ui.notify(`${field}: invalid value`, "warning");
		else draft[choice] = result.value;
	}
}

async function editListField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	current: string[] | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	const draft = [...(current ?? [])];
	while (true) {
		const rows: ListRow[] = draft.map((item, index) => ({ value: `item:${index}`, label: item }));
		rows.push({ value: "__list_add__", label: "Add…" });
		rows.push({ value: "__list_remove__", label: "Remove…" });
		rows.push({ value: "__list_unset__", label: "Unset field" });
		if (allowNull) rows.push({ value: "__list_null__", label: "Removed (null)" });
		rows.push({ value: "__list_back__", label: "Back" });
		const choice = await searchableList(ctx, field, rows);
		if (choice === undefined) return { action: "cancel" };
		if (choice === "__list_back__") {
			return draft.length > 0
				? { action: "set", value: [...draft] }
				: { action: "delete" };
		}
		if (choice === "__list_unset__") return { action: "delete" };
		if (choice === "__list_null__") return { action: "set", value: null };
		if (choice === "__list_add__") {
			const input = await ctx.ui.input(`${field} item`, "");
			if (input === undefined) return { action: "cancel" };
			const value = input.trim();
			if (!value) {
				ctx.ui.notify(`${field}: invalid value`, "warning");
				continue;
			}
			if (draft.includes(value)) {
				ctx.ui.notify(`${field}: value already exists`, "warning");
				continue;
			}
			draft.push(value);
			continue;
		}
		if (choice === "__list_remove__") {
			if (draft.length === 0) continue;
			const picked = await ctx.ui.select(`Remove ${field} item`, draft);
			if (picked === undefined) continue;
			const index = draft.indexOf(picked);
			if (index >= 0) draft.splice(index, 1);
			continue;
		}
		const index = Number(choice.slice("item:".length));
		if (Number.isInteger(index) && index >= 0 && index < draft.length) draft.splice(index, 1);
	}
}

async function editLimitField(
	ctx: ExtensionCommandContext,
	field: "preferred_min_throughput" | "preferred_max_latency",
	current: RoutingValue | null | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	while (true) {
		const options = ["Single value", "Percentiles", "Unset", ...(allowNull ? ["Removed (null)"] : [])];
		const choice = await ctx.ui.select(field, options);
		if (choice === undefined) return { action: "cancel" };
		if (choice === "Unset") return { action: "delete" };
		if (choice === "Removed (null)") return { action: "set", value: null };
		if (choice === "Single value") {
			const result = await readNumber(ctx, field, typeof current === "number" ? current : undefined);
			if (result.kind === "cancel") return { action: "cancel" };
			if (result.kind === "blank") return { action: "delete" };
			if (result.kind === "invalid") {
				ctx.ui.notify(`${field}: invalid value`, "warning");
				continue;
			}
			return { action: "set", value: result.value };
		}
		return editNumberMapField(ctx, field, PERCENTILE_KEYS, numberMap(current, PERCENTILE_KEYS), allowNull);
	}
}
```

Replace the remaining text-input branch in `editRoutingField` with the full dispatcher:

```ts
const LIST_FIELDS = new Set<RoutingField>(["order", "only", "ignore", "quantizations"]);

async function editRoutingField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	current: RoutingValue | null | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	if (BOOLEAN_FIELDS.has(field)) return editChoiceField(ctx, field, ["true", "false"], allowNull);
	if (field === "data_collection") return editChoiceField(ctx, field, DATA_COLLECTION_VALUES, allowNull);
	if (field === "sort") return editChoiceField(ctx, field, SORT_VALUES, allowNull);
	if (field === "max_price") {
		return editNumberMapField(ctx, field, MAX_PRICE_KEYS, numberMap(current, MAX_PRICE_KEYS), allowNull);
	}
	if (LIST_FIELDS.has(field)) {
		return editListField(ctx, field, Array.isArray(current) ? current : undefined, allowNull);
	}
	if (field === "preferred_min_throughput" || field === "preferred_max_latency") {
		return editLimitField(ctx, field, current, allowNull);
	}
	return { action: "cancel" };
}
```

- [ ] **Step 4: Update the README**

In `README.md`, replace the routing table rows for lists, `max_price`, and the two `preferred_*` fields with these rows. Keep the other rows and the Example column:

| Field | Value | Example |
| --- | --- | --- |
| `order`, `only`, `ignore`, `quantizations` | Item list. The menu adds and deletes one item at a time. | `modal, fireworks/us` |
| `max_price` | One row per price key in the menu. Keys: `prompt`, `completion`, `image`, `audio`, `request`. | `prompt=0.38,completion=1.5` |
| `preferred_min_throughput` | One number, or percentiles with `p50`, `p75`, `p90`, `p99`. The menu offers both forms. | `120` or `p50=100,p90=50` |
| `preferred_max_latency` | One number, or percentiles with `p50`, `p75`, `p90`, `p99`. The menu offers both forms. | `0.5` or `p50=0.5,p90=1.5` |

Add one paragraph after the table:

> In the menu, each field opens an editor for its type. Boolean and enum fields show a select list. `max_price` shows one row per price key. `order`, `only`, `ignore`, and `quantizations` show an item list with `Add…` and `Remove…`. `preferred_min_throughput` and `preferred_max_latency` offer a single value or percentiles.

- [ ] **Step 5: Run the tests, typecheck, and README lint**

Run: `npm test && npm run typecheck`
Expected: all tests pass and `tsc -p .` exits 0.
Run `ste_lint` on `README.md`.
Expected: 0 violations.

- [ ] **Step 6: Commit**

```bash
git add extensions/openrouter-tools/ui.ts test/openrouter-ui.test.ts README.md
git commit -m "Add sub-menu editors for routing objects and lists"
```
