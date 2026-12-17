# Strict Tool Mode Settings Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add tri-state strict tool mode settings to pi-openrouter at global, per-model, and per-preset level.

**Architecture:** One pure resolver, `strictToolsFor(config, modelId, override?)`, returns a boolean or `undefined`. `applyModelSettings` writes `compat.supportsStrictMode` from it. `localPresetModel` calls it with the preset value after `clearAliasOverrides`. Three settings keys hold the values.

**Tech Stack:** TypeScript, pi extension UI (`ctx.ui.select`, `searchableList`), `node --test` with type stripping.

**Spec:** `docs/superpowers/specs/2026-12-17-strict-tools-design.md`

## Global Constraints

- `undefined` leaves `compat.supportsStrictMode` unchanged.
- `true` writes `compat.supportsStrictMode: true`.
- `false` writes `compat.supportsStrictMode: false`.
- A preset value beats a per-model value and the global value.
- A local preset ignores the per-model value of its target model.
- A remote preset uses the global and per-model values only.
- Use British spelling in documentation.
- `npm test` and `npm run typecheck` must pass after each task.

## Review Focus

- An absent value must not add a `strictTools` key to `compat`.
- `false` must survive normalization. Do not write `if (value)` on a boolean.
- Removal of an entry in the per-model map must delete the key, not set it to `undefined`.
- The menu row labels must match the spec text exactly.

---

### Task 1: Config types, resolver, and normalization

**Files:**
- Modify: `extensions/openrouter-tools/config.ts` (types, `DEFAULT_CONFIG`, `normalizeLocalPresets`, `normalizeConfig`, new `strictToolsFor`)
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Produces: `OpenRouterConfig.strictTools?: boolean`, `OpenRouterConfig.modelStrictTools: Record<string, boolean>`, `LocalPreset.strictTools?: boolean`, `strictToolsFor(config: OpenRouterConfig, modelId: string, override?: boolean): boolean | undefined`.

- [ ] **Step 1: Write the failing tests**

Add to `test/openrouter-config.test.ts`:

```ts
test("normalizeConfig keeps strict tool values at all three levels", () => {
	const config = normalizeConfig({
		strictTools: false,
		modelStrictTools: { "vendor/model": true, bad: "no" },
		localPresets: { fast: { model: "vendor/model", strictTools: false } },
	});
	assert.equal(config.strictTools, false);
	assert.deepEqual(config.modelStrictTools, { "vendor/model": true });
	assert.equal(config.localPresets.fast.strictTools, false);
});

test("strictToolsFor resolves preset, model, and global values", () => {
	const config = { ...DEFAULT_CONFIG, strictTools: true, modelStrictTools: { "vendor/model": false } };
	assert.equal(strictToolsFor(config, "vendor/model"), false);
	assert.equal(strictToolsFor(config, "vendor/model", true), true);
	assert.equal(strictToolsFor(config, "vendor/other"), true);
	assert.equal(strictToolsFor(DEFAULT_CONFIG, "vendor/model"), undefined);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail))"`
Expected: fail on the missing export and the missing `strictTools` field.

- [ ] **Step 3: Implement**

Add to `OpenRouterConfig` and to `DEFAULT_CONFIG` (`modelStrictTools: {}`).
Add `strictTools?: boolean` to `LocalPreset`.
In `normalizeLocalPresets`, after `model`:
```ts
if (typeof value.strictTools === "boolean") preset.strictTools = value.strictTools;
```
Add a helper `normalizeModelStrictTools(raw)` next to `normalizeModelRouting`:
```ts
function normalizeModelStrictTools(raw: unknown): Record<string, boolean> {
	const result: Record<string, boolean> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value !== "boolean") continue;
		result[key] = value;
	}
	return result;
}

export function strictToolsFor(config: OpenRouterConfig, modelId: string, override?: boolean): boolean | undefined {
	if (typeof override === "boolean") return override;
	const found = lookupValue(config.modelStrictTools, modelId);
	if (typeof found === "boolean") return found;
	return typeof config.strictTools === "boolean" ? config.strictTools : undefined;
}
```
In `normalizeConfig`, add to the returned object:
```ts
strictTools: typeof source.strictTools === "boolean" ? source.strictTools : undefined,
modelStrictTools: normalizeModelStrictTools(source.modelStrictTools),
```
Optionally add `strictTools` to `normalizeConfig` only when it is a boolean, so the saved JSON stays clean.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test 2>&1 | grep -E "^(✖|ℹ (tests|pass|fail))"` and `npm run typecheck`.

- [ ] **Step 5: Commit**

`git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts && git commit -m "Add strict tool settings to OpenRouter config"`

---

### Task 2: Apply the value to model entries

**Files:**
- Modify: `extensions/openrouter-tools/config.ts` (`applyModelSettings`, `localPresetModel`)
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: `strictToolsFor` from Task 1.

- [ ] **Step 1: Write the failing tests**

```ts
test("applyModelSettings writes strict mode from the global value", () => {
	const model = { id: "vendor/model", compat: { supportsStrictMode: true } } as never;
	const off = applyModelSettings(model, { ...DEFAULT_CONFIG, strictTools: false });
	assert.equal((off.compat as { supportsStrictMode?: boolean }).supportsStrictMode, false);
	const dflt = applyModelSettings(model, DEFAULT_CONFIG);
	assert.equal((dflt.compat as { supportsStrictMode?: boolean }).supportsStrictMode, true);
});

test("a local preset strict value beats the model and global values", () => {
	const config = {
		...DEFAULT_CONFIG,
		strictTools: true,
		modelStrictTools: { "vendor/model": true },
		localPresets: { p: { model: "vendor/model", strictTools: false } },
	};
	const models = synthesizeModels([{ id: "vendor/model", compat: { supportsStrictMode: true } } as never], [], config);
	const preset = models.find((m) => m.id === "@pi-preset/p");
	assert.equal((preset?.compat as { supportsStrictMode?: boolean }).supportsStrictMode, false);
});
```

- [ ] **Step 2: Run the tests to verify they fail**

- [ ] **Step 3: Implement**

In `applyModelSettings`, after the `openRouterRouting` block:
```ts
const strict = strictToolsFor(config, configId);
if (strict === undefined) delete compat.supportsStrictMode;
else compat.supportsStrictMode = strict;
```
In `localPresetModel`, after `clearAliasOverrides`:
```ts
const strict = strictToolsFor(config, preset.model, preset.strictTools);
if (strict !== undefined) base.compat = { ...(base.compat ?? {}), supportsStrictMode: strict };
```

- [ ] **Step 4: Run the tests to verify they pass**

- [ ] **Step 5: Commit**

`git commit -m "Apply strict tool settings to model entries"`

---

### Task 3: Menu rows and preset editor

**Files:**
- Modify: `extensions/openrouter-tools/ui.ts` (preset editor), `extensions/openrouter-tools/index.ts` (rows, summary, description)
- Test: `test/openrouter-ui.test.ts`

- [ ] **Step 1: Write the failing tests**

Add a UI test that drives the preset editor to the `strictTools` row and selects `false`. Expect the saved preset to hold `strictTools: false`. Add a second test that opens the main menu and expects the labels `Strict tools: default` and `Per-model strict tools (0)`.

- [ ] **Step 2: Run the tests to verify they fail**

- [ ] **Step 3: Implement**

Add a shared `strictRows()` helper with rows `{value:"", label:"(global default)"}`, `{value:"false", label:"false"}`, `{value:"true", label:"true"}`.
In `index.ts`:
- Add the `strict-tools` row after `model-tiers` with label `Strict tools: ${strictLabel(config.strictTools)}`.
- Add the `model-strict-tools` row after `model-routing` with label `Per-model strict tools (${countOf(config.modelStrictTools)})`.
- Add the handlers. The per-model one uses a map editor over the model list and deletes a key when the user picks `(global default)`.
- Add `Strict tools: ...` to `summaryText`.
- Update the command description.
In `ui.ts`:
- Add a `strictTools` row to `editLocalPreset` after the tier row, using `strictRows()`.
- Map `""` to no key and `"true"`/`"false"` to the boolean.

- [ ] **Step 4: Run the tests to verify they pass**

- [ ] **Step 5: Commit**

`git commit -m "Add strict tool settings to the OpenRouter menu"`

---

### Task 4: Documentation

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Document the three settings keys, the resolution order, and the menu rows.**

- [ ] **Step 2: Run `ste_lint` on `README.md`. Fix violations until the count is 0.**

- [ ] **Step 3: Commit**

`git commit -m "Document strict tool settings"`
