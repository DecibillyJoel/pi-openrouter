# OpenRouter Provider Routing Options Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose every OpenRouter provider routing field in pi-openrouter as global defaults and per-model overrides, with menu rows for each field.

**Architecture:** One `routing` object stores global defaults keyed by OpenRouter `provider` field names, and a `modelRouting` map stores per-model overrides. `routingFor()` merges the two per model. `applyModelSettings()` puts the merged object into `compat.openRouterRouting` verbatim, so pi-ai sends it as the request `provider` object. Legacy `allowFallbacks` and `modelProviderPins` migrate into the new shape.

**Tech Stack:** TypeScript (strict, NodeNext), pi extension API, pi-tui, `node --test` with `node:assert/strict`, npm scripts `test` and `typecheck`.

**Spec:** `docs/superpowers/specs/2026-12-17-openrouter-routing-design.md`

## Global Constraints

- No new dependencies.
- Settings shape: `openrouter: { defaultSuffix, modelSuffixes, serviceTier, modelServiceTiers, routing, modelRouting }`. The legacy keys `allowFallbacks` and `modelProviderPins` do not appear after normalization.
- Routing field names and value forms match the spec field table exactly. `sort` accepts only `price`, `throughput`, and `latency`. Percentile keys are only `p50`, `p75`, `p90`, `p99`.
- An empty merged routing object sends no `provider` object at all.
- A `null` value in a `modelRouting` entry removes the inherited global field.
- Preset models (`@preset/<slug>`) receive the routing from settings.
- README text follows the ASD-STE100 rules and passes `ste_lint` with 0 violations.
- Commit as `DecibillyJoel <joe@joeofsometrades.com>`. The global git config holds the identity.
- Never print an API key.

## Review Focus

1. A model key with the `openrouter/` prefix or a routing suffix (`vendor/model:nitro`) must match the same override as the bare id. Test: Task 2, `routingFor merges global and model fields`.
2. A malformed value in `routing` (typo field name, non-numeric price, negative number, unknown `sort`) must be dropped, not sent to OpenRouter. Test: Task 1, `normalizeRouting keeps valid fields and drops unknown or invalid values`.
3. A model entry with only `null` removals can make the merged routing empty. In that case the request sends no `provider` object. Test: Task 2 and Task 3.
4. Old settings with `allowFallbacks: false` and pins must load, migrate, and never write the legacy keys back. Test: Task 2, `normalizeConfig migrates allowFallbacks and modelProviderPins`.
5. An invalid menu input must keep the previous value and must not remove the field. Manual step: Task 4, Step 5.

---

## File Structure

- `extensions/openrouter-tools/config.ts` — routing types, normalization, text parse and format helpers, `routingFor`, migration, `applyModelSettings`, preset application.
- `extensions/openrouter-tools/ui.ts` — `editRouting` and `editRoutingMap` menu loops.
- `extensions/openrouter-tools/index.ts` — `/openrouter` menu rows, summary text, command description.
- `test/openrouter-config.test.ts` — updated and new tests.
- `README.md` — settings block, key table, routing field table, menu rows, notes.

---

### Task 1: Routing types, normalization, and text helpers

**Files:**
- Modify: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: existing `isRecord(value)` helper in config.ts.
- Produces:
  - `ROUTING_FIELDS` (13 names), `RoutingField`
  - `DATA_COLLECTION_VALUES = ["allow", "deny"]`, `SORT_VALUES = ["price", "throughput", "latency"]`, `MAX_PRICE_KEYS = ["prompt", "completion", "image", "audio", "request"]`, `PERCENTILE_KEYS = ["p50", "p75", "p90", "p99"]`
  - `interface MaxPrice`, `interface LatencyPercentiles`, `interface RoutingConfig`, `type ModelRoutingConfig`, `type RoutingValue = boolean | string | number | string[] | MaxPrice | LatencyPercentiles`
  - `normalizeRoutingValue(field: RoutingField, value: unknown): RoutingValue | undefined`
  - `normalizeRouting(raw: unknown): RoutingConfig`
  - `normalizeModelRouting(raw: unknown): Record<string, ModelRoutingConfig>`
  - `parseRoutingFieldValue(field: RoutingField, text: string): RoutingValue | undefined`
  - `formatRoutingFieldValue(field: RoutingField, value: RoutingValue): string`

- [ ] **Step 1: Write the failing tests**

Append these four tests to `test/openrouter-config.test.ts`, and add the new names to its import from `../extensions/openrouter-tools/config.ts`: `formatRoutingFieldValue`, `normalizeModelRouting`, `normalizeRouting`, `parseRoutingFieldValue`.

```ts
test("normalizeRouting keeps valid fields and drops unknown or invalid values", () => {
	const routed = normalizeRouting({
		data_collection: "deny",
		sort: "throughput",
		order: ["modal", "fireworks/us"],
		only: "reka, fireworks",
		max_price: { prompt: "0.38", completion: 1.5, bogus: 1 },
		preferred_min_throughput: { p50: 100, p90: "50", nope: 1 },
		preferred_max_latency: 2,
		zdr: true,
		unknown_field: true,
		require_parameters: "yes",
	});
	assert.deepEqual(routed, {
		data_collection: "deny",
		sort: "throughput",
		order: ["modal", "fireworks/us"],
		only: ["reka", "fireworks"],
		max_price: { prompt: 0.38, completion: 1.5 },
		preferred_min_throughput: { p50: 100, p90: 50 },
		preferred_max_latency: 2,
		zdr: true,
	});
	assert.deepEqual(normalizeRouting(null), {});
});

test("normalizeModelRouting keeps null removals and drops empty entries", () => {
	const modelRouting = normalizeModelRouting({
		"vendor/model": { sort: null, max_price: { prompt: 0.3 }, bogus: 1 },
		"vendor/empty": { sort: "sideways" },
	});
	assert.deepEqual(modelRouting, {
		"vendor/model": { sort: null, max_price: { prompt: 0.3 } },
	});
	assert.deepEqual(normalizeModelRouting(null), {});
});

test("parseRoutingFieldValue parses text forms", () => {
	assert.equal(parseRoutingFieldValue("zdr", "true"), true);
	assert.equal(parseRoutingFieldValue("zdr", "yes"), undefined);
	assert.equal(parseRoutingFieldValue("zdr", ""), undefined);
	assert.equal(parseRoutingFieldValue("data_collection", "deny"), "deny");
	assert.equal(parseRoutingFieldValue("data_collection", "maybe"), undefined);
	assert.equal(parseRoutingFieldValue("sort", "throughput"), "throughput");
	assert.deepEqual(parseRoutingFieldValue("order", "modal, fireworks/us "), ["modal", "fireworks/us"]);
	assert.equal(parseRoutingFieldValue("order", "  "), undefined);
	assert.deepEqual(parseRoutingFieldValue("max_price", "prompt=0.38,completion=1.5"), { prompt: 0.38, completion: 1.5 });
	assert.equal(parseRoutingFieldValue("max_price", "prompt=abc"), undefined);
	assert.equal(parseRoutingFieldValue("max_price", "bogus=1"), undefined);
	assert.equal(parseRoutingFieldValue("preferred_min_throughput", "120"), 120);
	assert.deepEqual(parseRoutingFieldValue("preferred_min_throughput", "p50=100, p90=50"), { p50: 100, p90: 50 });
	assert.equal(parseRoutingFieldValue("preferred_min_throughput", "p95=10"), undefined);
	assert.equal(parseRoutingFieldValue("preferred_max_latency", "0.5"), 0.5);
});

test("formatRoutingFieldValue renders text forms", () => {
	assert.equal(formatRoutingFieldValue("zdr", true), "true");
	assert.equal(formatRoutingFieldValue("sort", "throughput"), "throughput");
	assert.equal(formatRoutingFieldValue("order", ["modal", "fireworks/us"]), "modal,fireworks/us");
	assert.equal(formatRoutingFieldValue("max_price", { prompt: 0.38, completion: 1.5 }), "prompt=0.38,completion=1.5");
	assert.equal(formatRoutingFieldValue("preferred_min_throughput", 120), "120");
	assert.equal(formatRoutingFieldValue("preferred_min_throughput", { p50: 100, p90: 50 }), "p50=100,p90=50");
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: FAIL with import errors for the new names.

- [ ] **Step 3: Implement the types and helpers in `extensions/openrouter-tools/config.ts`**

Add these exported types and constants:

```ts
export const ROUTING_FIELDS = [
	"allow_fallbacks",
	"require_parameters",
	"zdr",
	"enforce_distillable_text",
	"data_collection",
	"sort",
	"order",
	"only",
	"ignore",
	"quantizations",
	"max_price",
	"preferred_min_throughput",
	"preferred_max_latency",
] as const;

export type RoutingField = (typeof ROUTING_FIELDS)[number];

export const DATA_COLLECTION_VALUES = ["allow", "deny"] as const;
export const SORT_VALUES = ["price", "throughput", "latency"] as const;
export const MAX_PRICE_KEYS = ["prompt", "completion", "image", "audio", "request"] as const;
export const PERCENTILE_KEYS = ["p50", "p75", "p90", "p99"] as const;

export interface MaxPrice {
	prompt?: number;
	completion?: number;
	image?: number;
	audio?: number;
	request?: number;
}

export interface LatencyPercentiles {
	p50?: number;
	p75?: number;
	p90?: number;
	p99?: number;
}

export interface RoutingConfig {
	allow_fallbacks?: boolean;
	require_parameters?: boolean;
	zdr?: boolean;
	enforce_distillable_text?: boolean;
	data_collection?: "allow" | "deny";
	sort?: "price" | "throughput" | "latency";
	order?: string[];
	only?: string[];
	ignore?: string[];
	quantizations?: string[];
	max_price?: MaxPrice;
	preferred_min_throughput?: number | LatencyPercentiles;
	preferred_max_latency?: number | LatencyPercentiles;
}

export type ModelRoutingConfig = { [K in keyof RoutingConfig]?: RoutingConfig[K] | null };

export type RoutingValue = boolean | string | number | string[] | MaxPrice | LatencyPercentiles;
```

Add private helpers `numericValue(value: unknown): number | undefined` and `stringList(value: unknown): string[] | undefined`. `numericValue` accepts a finite number or a numeric string that gives a finite number at or above 0. `stringList` accepts an array or a comma string, trims each item, drops empty items, and returns undefined when none remain.

Add `normalizeRoutingValue(field: RoutingField, value: unknown): RoutingValue | undefined`:
- `allow_fallbacks`, `require_parameters`, `zdr`, `enforce_distillable_text`: accept only a boolean.
- `data_collection`: trim and lowercase a string, then require a `DATA_COLLECTION_VALUES` member.
- `sort`: trim and lowercase a string, then require a `SORT_VALUES` member.
- `order`, `only`, `ignore`, `quantizations`: `stringList(value)`.
- `max_price`: record. For each `MAX_PRICE_KEYS` member, keep the entry when `numericValue` gives a number. Return undefined when no key remains.
- `preferred_min_throughput`, `preferred_max_latency`: a number through `numericValue`. Otherwise a record of `PERCENTILE_KEYS` members through `numericValue`. Return undefined when no key remains.
- Any other value: undefined.

Add `normalizeRouting(raw: unknown): RoutingConfig` — iterate `ROUTING_FIELDS`, keep each value `normalizeRoutingValue` returns. Return `{}` for a non-record.

Add `normalizeModelRouting(raw: unknown): Record<string, ModelRoutingConfig>` — for each own key whose value is a record, iterate `ROUTING_FIELDS`: `null` stays `null`, otherwise keep the `normalizeRoutingValue` result when defined. Keep the entry only when it has at least one key.

Add `parseRoutingFieldValue(field, text)`:
- Trim `text`. Return undefined when empty.
- Boolean fields: `"true"` and `"false"` (case-insensitive).
- `data_collection` and `sort`: lowercase the text.
- Lists: split on `,`, trim items, drop empty items.
- `max_price`: split on `,`. Each part is `key=value`. Require the key in `MAX_PRICE_KEYS` and a numeric value. Return undefined on any malformed part or unknown key.
- `preferred_min_throughput` and `preferred_max_latency`: when the text contains `=`, parse percentile pairs like `max_price` with `PERCENTILE_KEYS`. Otherwise parse one number.
- Pass the raw parsed shape to `normalizeRoutingValue(field, raw)` and return its result. This shares validation.

Add `formatRoutingFieldValue(field, value)`:
- boolean → `"true"` or `"false"`.
- string → the string.
- number → `String(value)`.
- array → `join(",")`.
- `max_price` object → `key=value` pairs over `MAX_PRICE_KEYS` in order, joined with `,`.
- percentile object → `key=value` pairs over `PERCENTILE_KEYS` in order, joined with `,`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm test`
Expected: all tests PASS, including the four new tests.

- [ ] **Step 5: Run the typecheck**

Run: `npm run typecheck`
Expected: exit code 0.

- [ ] **Step 6: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Add OpenRouter routing field types and text helpers"
```

---

### Task 2: `routingFor` merge, legacy migration, and new apply shape

**Files:**
- Modify: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: `ROUTING_FIELDS`, `normalizeRouting`, `normalizeModelRouting`, `lookupValue`, `isRecord`, `RoutingConfig`, `ModelRoutingConfig` (Task 1).
- Produces:
  - `interface OpenRouterConfig { defaultSuffix: string; modelSuffixes: Record<string, string>; serviceTier: ServiceTier; modelServiceTiers: Record<string, ServiceTier>; routing: RoutingConfig; modelRouting: Record<string, ModelRoutingConfig> }`
  - `DEFAULT_CONFIG` updated to `{ defaultSuffix: "", modelSuffixes: {}, serviceTier: "auto", modelServiceTiers: {}, routing: {}, modelRouting: {} }`
  - `routingFor(config: OpenRouterConfig, modelId: string): RoutingConfig`
  - `normalizeConfig` migration: `allowFallbacks` → `routing.allow_fallbacks`. `modelProviderPins[id]` → `modelRouting[id].order = [pin]`.
  - `applyModelSettings` sets `compat.openRouterRouting = routingFor(config, configId)` when the merged object has keys. It removes `compat.openRouterRouting` when the object is empty.
  - Drop the `providerPinFor` export.

- [ ] **Step 1: Write the failing tests**

Replace the existing test `normalizeConfig keeps valid values and drops invalid values` with:

```ts
test("normalizeConfig keeps valid values and drops invalid values", () => {
	const config = normalizeConfig({
		defaultSuffix: ":NITRO",
		modelSuffixes: { "vendor/model": ":floor", "vendor/bad": ":nope" },
		serviceTier: "priority",
		modelServiceTiers: { "vendor/model": "flex", "vendor/bad": "turbo" },
		routing: { sort: "throughput" },
		modelRouting: { "vendor/model": { zdr: true } },
	});
	assert.equal(config.defaultSuffix, ":nitro");
	assert.deepEqual(config.modelSuffixes, { "vendor/model": ":floor" });
	assert.equal(config.serviceTier, "priority");
	assert.deepEqual(config.modelServiceTiers, { "vendor/model": "flex" });
	assert.deepEqual(config.routing, { sort: "throughput" });
	assert.deepEqual(config.modelRouting, { "vendor/model": { zdr: true } });
	assert.deepEqual(normalizeConfig(null), DEFAULT_CONFIG);
});
```

Replace the existing test `per-model values win and accept a provider prefix` with:

```ts
test("per-model routing values win and accept a provider prefix", () => {
	const config = normalizeConfig({
		modelRouting: { "openrouter/vendor/model": { sort: "latency" } },
	});
	assert.equal(routingFor(config, "vendor/model").sort, "latency");
	assert.equal(routingFor(config, "openrouter/vendor/model").sort, "latency");
	assert.equal(routingFor(config, "vendor/other").sort, undefined);
});
```

Add:

```ts
test("normalizeConfig migrates allowFallbacks and modelProviderPins", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		allowFallbacks: false,
		modelProviderPins: { "vendor/model": " fireworks/us " },
		modelRouting: { "openrouter/vendor/model": { max_price: { prompt: 0.3 } } },
	});
	assert.deepEqual(config.routing, { sort: "throughput", allow_fallbacks: false });
	assert.deepEqual(config.modelRouting, {
		"openrouter/vendor/model": { max_price: { prompt: 0.3 }, order: ["fireworks/us"] },
	});
	assert.deepEqual(Object.keys(config).sort(), [
		"defaultSuffix",
		"modelRouting",
		"modelServiceTiers",
		"modelSuffixes",
		"routing",
		"serviceTier",
	]);
});

test("normalizeConfig migration keeps explicit routing fields", () => {
	const config = normalizeConfig({
		routing: { allow_fallbacks: true },
		allowFallbacks: false,
		modelProviderPins: { "vendor/model": "pin" },
		modelRouting: { "vendor/model": { order: ["other"] } },
	});
	assert.equal(config.routing.allow_fallbacks, true);
	assert.deepEqual(config.modelRouting["vendor/model"], { order: ["other"] });
});

test("routingFor merges global and model fields", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput", max_price: { prompt: 0.3, completion: 1.5 }, allow_fallbacks: true },
		modelRouting: { "openrouter/vendor/model": { max_price: { prompt: 0.5 }, allow_fallbacks: null } },
	});
	assert.deepEqual(routingFor(config, "vendor/model"), {
		sort: "throughput",
		max_price: { prompt: 0.5 },
	});
	assert.deepEqual(routingFor(config, "vendor/model:nitro"), {
		sort: "throughput",
		max_price: { prompt: 0.5 },
	});
	assert.deepEqual(routingFor(config, "vendor/other"), {
		sort: "throughput",
		max_price: { prompt: 0.3, completion: 1.5 },
		allow_fallbacks: true,
	});
});

test("routingFor can end empty after null removals", () => {
	const config = normalizeConfig({
		routing: { sort: "throughput" },
		modelRouting: { "vendor/model": { sort: null } },
	});
	assert.deepEqual(routingFor(config, "vendor/model"), {});
});
```

Also update the existing test `applyModelSettings sets model id, provider routing, and service tier`. Replace only its config input and the expected `compat.openRouterRouting` value, and keep the model literal and the other assertions:

```ts
const config = normalizeConfig({
	serviceTier: "priority",
	routing: { order: ["fireworks/us"], allow_fallbacks: false },
});
```

Expected: `assert.deepEqual((model as never as { compat: { openRouterRouting: unknown } }).compat.openRouterRouting, { order: ["fireworks/us"], allow_fallbacks: false });`.

Import `routingFor` and drop `providerPinFor` from the import list.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: FAIL. `routingFor` is not exported. `DEFAULT_CONFIG` lacks `routing`.

- [ ] **Step 3: Implement the config edits**

1. Set `OpenRouterConfig` and `DEFAULT_CONFIG` to the shape in Interfaces.
2. In `normalizeConfig`, build `routing = normalizeRouting(source.routing)` and `modelRouting = normalizeModelRouting(source.modelRouting)`.
3. Migrate `allowFallbacks`: when `isRecord(source)` holds and `typeof source.allowFallbacks === "boolean"` and `routing.allow_fallbacks === undefined`, set `routing.allow_fallbacks = source.allowFallbacks`.
4. Migrate `modelProviderPins`: when `isRecord(source.modelProviderPins)` holds, take each string pin that is non-empty after trim. Take `entry = modelRouting[key] ?? {}`. When `entry.order === undefined`, set `entry.order = [pin]`. Store `modelRouting[key] = entry`.
5. Return the object without `allowFallbacks` and `modelProviderPins`.
6. Replace `providerPinFor` with:

```ts
export function routingFor(config: OpenRouterConfig, modelId: string): RoutingConfig {
	const merged: Record<string, unknown> = { ...config.routing };
	const override = lookupValue(config.modelRouting, modelId);
	if (override) {
		for (const field of ROUTING_FIELDS) {
			const value = override[field];
			if (value === undefined) continue;
			if (value === null) delete merged[field];
			else merged[field] = value;
		}
	}
	return merged as RoutingConfig;
}
```

7. Remove the `providerPinFor` export.
8. In `applyModelSettings`, replace the pin block (`providerPinFor` and `compat.openRouterRouting = { order: [pin], allow_fallbacks: config.allowFallbacks }`) with:

```ts
const routing = routingFor(config, configId);
if (Object.keys(routing).length) compat.openRouterRouting = routing;
else delete compat.openRouterRouting;
```

Keep the `compat` and `samplingParams` cleanup logic that follows.
9. Rename the existing test `applyModelSettings clears an old pin and service tier` to `applyModelSettings clears old routing and service tier`. Keep its body.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all tests PASS and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Add routingFor merge, migrate legacy settings, and apply merged routing"
```

---

### Task 3: Apply routing to preset models

**Files:**
- Modify: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: `applyModelSettings`, `routingFor`, `OpenRouterConfig`, `RoutingConfig` (Task 2).
- Produces:
  - `synthesizeModels` applies `applyModelSettings` to every preset model.
  - `reapplyStoredModels` applies `applyModelSettings` to stored `@preset/<slug>` models too.

- [ ] **Step 1: Write the failing tests**

Add:

```ts
test("synthesizeModels applies routing to preset models", () => {
	const catalog = [/* the chat model literal used by the applyModelSettings tests, id "vendor/model" */];
	const presets = [{ slug: "fast", name: "Fast", modelId: "vendor/model" }];
	const config = normalizeConfig({
		routing: { sort: "throughput", max_price: { prompt: 0.38, completion: 1.5 } },
	});
	const preset = synthesizeModels(catalog as never, presets, config).find((model) => model.id === "@preset/fast");
	assert.deepEqual((preset as never as { compat: { openRouterRouting: unknown } }).compat.openRouterRouting, {
		sort: "throughput",
		max_price: { prompt: 0.38, completion: 1.5 },
	});
	const bare = synthesizeModels(catalog as never, presets, normalizeConfig({})).find((model) => model.id === "@preset/fast");
	assert.equal((bare as never as { compat?: { openRouterRouting?: unknown } }).compat?.openRouterRouting, undefined);
});

test("reapplyStoredModels applies routing to preset models", () => {
	const stored = [/* a chat model literal with id "@preset/fast" */];
	const models = reapplyStoredModels(stored as never, normalizeConfig({ routing: { sort: "throughput" } }));
	assert.deepEqual((models[0] as never as { compat: { openRouterRouting: unknown } }).compat.openRouterRouting, {
		sort: "throughput",
	});
});
```

Import `reapplyStoredModels` and `synthesizeModels` in the test file.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npm test`
Expected: FAIL. `synthesizeModels` leaves preset models without `compat.openRouterRouting`. `reapplyStoredModels` skips preset models.

- [ ] **Step 3: Implement the preset routing edits**

In `synthesizeModels`, push `applyModelSettings(presetModel(preset, source), config, catalogIds)` for each preset instead of `presetModel(preset, source)`. The `seen` dedupe runs before the push.

In `reapplyStoredModels`, remove the `@preset/` skip so preset models also pass through `applyModelSettings`.

- [ ] **Step 4: Run the tests and the typecheck**

Run: `npm test && npm run typecheck`
Expected: all tests PASS and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Apply routing to preset models"
```

---

### Task 4: Menu rows for global and per-model routing

**Files:**
- Modify: `extensions/openrouter-tools/ui.ts`
- Modify: `extensions/openrouter-tools/index.ts`

**Interfaces:**
- Consumes: `ROUTING_FIELDS`, `RoutingField`, `ModelRoutingConfig`, `parseRoutingFieldValue`, `formatRoutingFieldValue`, `normalizeRouting` from config.js. Also `searchableList`, `selectCanonicalModel`, and `PROVIDER` (the existing imports in ui.ts).
- Produces:
  - `editRouting(ctx: ExtensionCommandContext, title: string, entry: ModelRoutingConfig, allowNull: boolean): Promise<ModelRoutingConfig>`
  - `editRoutingMap(ctx: ExtensionCommandContext, title: string, entries: Record<string, ModelRoutingConfig>): Promise<Record<string, ModelRoutingConfig>>`

- [ ] **Step 1: Implement `editRouting` in `extensions/openrouter-tools/ui.ts`**

`editRouting` runs a loop over `searchableList`:
- Rows: one per `ROUTING_FIELDS` member with `label: "<field>: <text>"`, where text is `(unset)` for undefined, `(removed)` for null, otherwise `formatRoutingFieldValue(field, value)`. Append a `Back` row.
- On field selection, call `ctx.ui.input(field, currentText)` with the current value text or `""`.
- `undefined` (cancelled) keeps the entry.
- An empty trimmed input clears the field key.
- The literal text `null` with `allowNull` sets the field to `null`.
- Any other input goes through `parseRoutingFieldValue`. When it returns undefined, call `ctx.ui.notify("<field>: invalid value", "warning")` and keep the entry. Otherwise store the parsed value.
- Add a `describeRoutingEntry(entry: ModelRoutingConfig): string` helper for map rows: `field=value` pairs joined by `, `, with `null` rendered as `null`, or `(none)` for an empty entry.

- [ ] **Step 2: Implement `editRoutingMap` in `extensions/openrouter-tools/ui.ts`**

Follow the shape of `editStringMap`:
- Rows: one per map entry with `label: key` and `detail: describeRoutingEntry(entry)`, plus `Add…` and `Back` rows.
- `Add…` calls `selectCanonicalModel`, builds the key with the `openrouter/` prefix like `editStringMap` does, then calls `editRouting(ctx, title, {}, true)`. Store the entry only when it has at least one key.
- Selecting an entry offers `Edit`, `Remove`, and `Back`. `Remove` clears the key. `Edit` calls `editRouting`. Clear the key when the result is empty.

- [ ] **Step 3: Update `extensions/openrouter-tools/index.ts`**

- Command description: `"Configure OpenRouter suffixes, service tiers, and provider routing"`.
- Remove the `allow-fallbacks` and `model-pins` menu rows and their handlers.
- Add two rows: `Routing fields (<n>)` with value `routing`, and `Per-model routing (<n>)` with value `model-routing`.
- The `routing` handler: `const next = await editRouting(ctx, "Routing", config.routing, false); config = { ...config, routing: normalizeRouting(next) };` then save and refresh.
- The `model-routing` handler: `const next = await editRoutingMap(ctx, "Per-model routing", config.modelRouting); config = { ...config, modelRouting: next };` then save and refresh.
- `summaryText`: replace the `Allow fallbacks` line and the `Per-model provider pins` line with `Routing fields: ${countOf(config.routing)}` and `Per-model routing: ${countOf(config.modelRouting)}`.

- [ ] **Step 4: Run the typecheck and tests**

Run: `npm run typecheck && npm test`
Expected: exit code 0 and all tests PASS.

- [ ] **Step 5: Smoke-test the menu when a TUI is available**

Open `/openrouter`. Do these steps:
1. Open `Routing fields`. Set `max_price` to `prompt=0.38,completion=1.5`. Set `sort` to `throughput`. The rows show the values.
2. Enter `bogus` for `max_price`. The tool shows the warning and the old value stays.
3. Open the field again and submit an empty value. The field row shows `(unset)`.
4. Open `Per-model routing`, add one model, set `zdr` to `true`. The row shows the key.
5. `settings.json` carries `openrouter.routing` or `openrouter.modelRouting` with the saved values.

- [ ] **Step 6: Commit**

```bash
git add extensions/openrouter-tools/ui.ts extensions/openrouter-tools/index.ts
git commit -m "Add menu rows for global and per-model routing"
```

---

### Task 5: README update

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: settings shape from Tasks 1–3 and menu rows from Task 4.
- Produces: README text that matches the code.

- [ ] **Step 1: Update the README**

1. In `## What it does`, replace the bullet "Pin one OpenRouter provider for a model." with "Set OpenRouter provider routing fields, globally or for one model."
2. In `## Use`, rewrite the `/openrouter` bullet to name routing fields, service tiers, and suffixes.
3. In `## Configuration`, replace the JSON block:

```json
"openrouter": {
  "defaultSuffix": "",
  "modelSuffixes": {},
  "serviceTier": "auto",
  "modelServiceTiers": {},
  "routing": {},
  "modelRouting": {}
}
```

4. In `## OpenRouter routing`, replace the key rows `modelProviderPins` and `allowFallbacks` with:

| Key | Meaning |
| --- | --- |
| `routing` | Provider routing fields for every OpenRouter model. Default `{}`. |
| `modelRouting` | Provider routing fields for one model. A model field replaces the global field. A `null` value removes the global field. |

5. Add a field table after the suffix table:

| Field | Value | Example |
| --- | --- | --- |
| `allow_fallbacks`, `require_parameters`, `zdr`, `enforce_distillable_text` | `true` or `false` | `true` |
| `data_collection` | `allow` or `deny` | `deny` |
| `sort` | `price`, `throughput` or `latency` | `throughput` |
| `order`, `only`, `ignore`, `quantizations` | Comma-separated list | `modal, fireworks/us` |
| `max_price` | Price limits per million tokens in `key=value` pairs. Keys: `prompt`, `completion`, `image`, `audio`, `request`. | `prompt=0.38,completion=1.5` |
| `preferred_min_throughput` | Tokens per second, or percentiles with `p50`, `p75`, `p90`, `p99` | `120` or `p50=100,p90=50` |
| `preferred_max_latency` | Seconds, or percentiles with `p50`, `p75`, `p90`, `p99` | `0.5` or `p50=0.5,p90=1.5` |

6. Replace the note "A pin sets `compat.openRouterRouting` with the provider order and `allowFallbacks`." with: "The extension sets `compat.openRouterRouting` to the merged routing object. It removes the field when the merged object is empty. All `@preset/<slug>` models receive the routing from settings."
7. Replace the `/openrouter` menu row list with:

- `Default suffix: <suffix>`
- `Service tier: <tier>`
- `Routing fields (<n>)`
- `Per-model routing (<n>)`
- `Per-model suffixes (<n>)`
- `Per-model service tiers (<n>)`
- `Refresh models`
- `Done`

- [ ] **Step 2: Lint the README**

Run `ste_lint` on `README.md`.
Expected: 0 violations.

- [ ] **Step 3: Run the tests and the typecheck one last time**

Run: `npm test && npm run typecheck`
Expected: all tests PASS and typecheck exits 0.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "Document OpenRouter provider routing options"
```
