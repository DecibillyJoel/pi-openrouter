# Local Presets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add local presets to pi-openrouter. A local preset is a configured alias for one OpenRouter model slug. It shows in the model list as `@pi-preset/<name>` and carries its own suffix, service tier, and provider routing overrides.

**Architecture:** A `localPresets` map in the `openrouter` settings block stores each preset. Resolution layers the preset overrides on the global settings only and ignores per-model overrides for the target slug. `synthesizeModels()` and `offlineModels()` build one model entry per preset with the id `@pi-preset/<name>` and a private `requestModelId` field. The provider wrapper rewrites `model.id` to `requestModelId` before it calls the base provider.

**Tech Stack:** TypeScript (strict, NodeNext), pi extension API, pi-tui, `node --test` with `node:assert/strict`, npm scripts `test` and `typecheck`.

**Spec:** `docs/superpowers/specs/2026-12-17-local-presets-design.md`

## Global Constraints

- No new dependencies.
- Settings shape: `openrouter: { defaultSuffix, modelSuffixes, serviceTier, modelServiceTiers, routing, modelRouting, localPresets }`. The `localPresets` key defaults to `{}`.
- A preset name is non-empty and contains no whitespace and no `/`.
- Resolution ignores `modelSuffixes`, `modelServiceTiers`, and `modelRouting` entries for the target slug.
- The entry id and name are `@pi-preset/<name>`. The request model id is the target slug with the resolved suffix appended.
- Existing tests keep passing. `npm test` and `npm run typecheck` both pass after every task.
- README text follows the ASD-STE100 rules and passes `ste_lint` with 0 violations.
- Commit as `DecibillyJoel <joe@joeofsometrades.com>`. The global git config holds the identity.
- Never print an API key.

## Review Focus

1. A local preset must ignore the target's per-model overrides. Test: Task 1, `local resolution ignores target per-model overrides`.
2. A removed preset must not survive an offline refresh. Test: Task 2, `offlineModels rebuilds local presets and drops removed ones`.
3. `enabledModels` must gain a pattern for a new preset and lose only exact patterns for a removed preset. Broad globs must stay. Test: Task 3, `syncLocalPresetPatterns adds and removes exact patterns`.
4. A request for a local preset must send the target slug, not `@pi-preset/<name>`. Test: Task 4, `resolveRequestModel rewrites local preset ids`.
5. A preset with no target match must still produce a usable entry. Test: Task 2, `synthesizeModels appends local presets with request ids`.

---

## File Structure

- `extensions/openrouter-tools/config.ts` — local preset types, name validation, normalization, resolution helpers, entry builder, `resolveRequestModel`, `syncLocalPresetPatterns`, synthesis and offline changes, anchoring change, save change.
- `extensions/openrouter-tools/catalog.ts` — request rewrite in `stream`, `streamSimple`, `generateImages`, and `classify`.
- `extensions/openrouter-tools/ui.ts` — `describeLocalPreset`, `editLocalPreset`, `editLocalPresets`, target picker change.
- `extensions/openrouter-tools/index.ts` — menu row, summary text, command description.
- `test/openrouter-config.test.ts` — new tests for config, resolution, synthesis, sync, and request rewrite.
- `test/openrouter-ui.test.ts` — new test for the preset editor.
- `README.md` — settings sample, local presets section, menu rows, command description.

---

### Task 1: Local preset types, normalization, and resolution

**Files:**
- Change: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: existing `isRecord(value)`, `normalizeSuffix(value)`, `normalizeTier(value)`, `normalizeRouting(raw)`, `stripRoutingSuffixes(id)`, `RoutingConfig`, `ModelRoutingConfig`, `ServiceTier`, `OpenRouterConfig`, `DEFAULT_CONFIG`, `normalizeConfig(raw)`.
- Produces:
  - `LOCAL_PRESET_PREFIX = "@pi-preset/"`
  - `interface LocalPreset { model: string; suffix?: string; serviceTier?: ServiceTier; routing?: ModelRoutingConfig }`
  - `isValidPresetName(value: string): boolean`
  - `normalizeLocalPresets(raw: unknown): Record<string, LocalPreset>`
  - `localPresetRequestModel(config: OpenRouterConfig, preset: LocalPreset, catalogIds?: ReadonlySet<string>): string`
  - `localPresetTier(config: OpenRouterConfig, preset: LocalPreset): ServiceTier`
  - `localPresetRouting(config: OpenRouterConfig, preset: LocalPreset): RoutingConfig`
  - `localPresets` key added to `OpenRouterConfig` and `DEFAULT_CONFIG`

- [ ] **Step 1: Write the failing tests**

Add these names to the import from `../extensions/openrouter-tools/config.ts` in `test/openrouter-config.test.ts`: `isValidPresetName`, `localPresetRequestModel`, `localPresetRouting`, `localPresetTier`, `normalizeLocalPresets`.

Append these two tests to the file:

```ts
test("normalizeLocalPresets drops bad names and keeps valid overrides", () => {
	const presets = normalizeLocalPresets({
		fast: {
			model: " vendor/model:nitro ",
			suffix: ":free",
			serviceTier: "priority",
			routing: { sort: "throughput", zdr: null },
		},
		"bad name": { model: "vendor/other" },
		"bad/name": { model: "vendor/other" },
		empty: {},
		invalid: { model: "vendor/model", suffix: ":bogus", serviceTier: "turbo", routing: { sort: "nope" } },
	});
	assert.deepEqual(Object.keys(presets), ["fast", "invalid"]);
	assert.deepEqual(presets.fast, {
		model: "vendor/model",
		suffix: ":free",
		serviceTier: "priority",
		routing: { sort: "throughput", zdr: null },
	});
	assert.deepEqual(presets.invalid, { model: "vendor/model" });
	assert.equal(isValidPresetName("fast"), true);
	assert.equal(isValidPresetName(""), false);
	assert.equal(isValidPresetName("bad name"), false);
	assert.equal(isValidPresetName("bad/name"), false);
});

test("local resolution ignores target per-model overrides", () => {
	const config = normalizeConfig({
		defaultSuffix: ":floor",
		serviceTier: "flex",
		routing: { sort: "price", zdr: true },
		modelSuffixes: { "vendor/model": ":nitro" },
		modelServiceTiers: { "vendor/model": "priority" },
		modelRouting: { "vendor/model": { sort: "latency" } },
		localPresets: {
			fast: {
				model: "vendor/model",
				suffix: ":nitro",
				serviceTier: "priority",
				routing: { sort: "throughput", zdr: null },
			},
			plain: { model: "vendor/model" },
			free: { model: "vendor/model", suffix: ":free" },
		},
	});
	const fast = config.localPresets.fast;
	const plain = config.localPresets.plain;
	const free = config.localPresets.free;
	assert.equal(localPresetRequestModel(config, fast), "vendor/model:nitro");
	assert.equal(localPresetTier(config, fast), "priority");
	assert.deepEqual(localPresetRouting(config, fast), { sort: "throughput" });
	assert.equal(localPresetRequestModel(config, plain), "vendor/model:floor");
	assert.equal(localPresetTier(config, plain), "flex");
	assert.deepEqual(localPresetRouting(config, plain), { sort: "price", zdr: true });
	assert.equal(localPresetRequestModel(config, free), "vendor/model");
	assert.equal(localPresetRequestModel(config, free, new Set(["vendor/model:free"])), "vendor/model:free");
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test`
Expected: the two new tests fail because the exports do not exist.

- [ ] **Step 3: Implement the types and helpers**

In `extensions/openrouter-tools/config.ts`:

1. Add the prefix constant near `PROVIDER`:

```ts
export const LOCAL_PRESET_PREFIX = "@pi-preset/";
```

2. Add the `LocalPreset` type after the routing types:

```ts
export interface LocalPreset {
	model: string;
	suffix?: string;
	serviceTier?: ServiceTier;
	routing?: ModelRoutingConfig;
}
```

3. Extract the per-entry routing loop from `normalizeModelRouting` into a private helper. Both `normalizeModelRouting` and `normalizeLocalPresets` call it:

```ts
function normalizeRoutingEntry(raw: unknown): ModelRoutingConfig | undefined {
	if (!isRecord(raw)) return undefined;
	const entry: ModelRoutingConfig = {};
	for (const field of ROUTING_FIELDS) {
		if (raw[field] === null) {
			entry[field] = null;
			continue;
		}
		if (raw[field] === undefined) continue;
		const value = normalizeRoutingValue(field, raw[field]);
		if (value !== undefined) entry[field] = value;
	}
	return Object.keys(entry).length > 0 ? entry : undefined;
}
```

Then `normalizeModelRouting` becomes:

```ts
export function normalizeModelRouting(raw: unknown): Record<string, ModelRoutingConfig> {
	const result: Record<string, ModelRoutingConfig> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		const entry = normalizeRoutingEntry(value);
		if (entry) result[key] = entry;
	}
	return result;
}
```

4. Add the local preset helpers after `normalizeModelRouting`:

```ts
/** Return true when a local preset name is valid. */
export function isValidPresetName(value: string): boolean {
	return value.length > 0 && !/[\s/]/.test(value);
}

/** Normalize the local preset map. Invalid names and empty presets drop out. */
export function normalizeLocalPresets(raw: unknown): Record<string, LocalPreset> {
	const result: Record<string, LocalPreset> = {};
	if (!isRecord(raw)) return result;
	for (const [key, value] of Object.entries(raw)) {
		const name = key.trim();
		if (!isValidPresetName(name) || !isRecord(value)) continue;
		if (typeof value.model !== "string") continue;
		const model = stripRoutingSuffixes(value.model.trim());
		if (!model) continue;
		const preset: LocalPreset = { model };
		if (typeof value.suffix === "string") {
			const suffix = normalizeSuffix(value.suffix);
			if (suffix) preset.suffix = suffix;
		}
		if (typeof value.serviceTier === "string") {
			const tier = normalizeTier(value.serviceTier);
			if (tier !== "auto") preset.serviceTier = tier;
		}
		const routing = normalizeRoutingEntry(value.routing);
		if (routing) preset.routing = routing;
		result[name] = preset;
	}
	return result;
}

/** Return the request model id for a local preset. */
export function localPresetRequestModel(
	config: OpenRouterConfig,
	preset: LocalPreset,
	catalogIds?: ReadonlySet<string>,
): string {
	const suffix = preset.suffix ?? config.defaultSuffix;
	if (suffix === ":free") return catalogIds?.has(`${preset.model}:free`) ? `${preset.model}:free` : preset.model;
	return `${preset.model}${suffix}`;
}

/** Return the service tier for a local preset. */
export function localPresetTier(config: OpenRouterConfig, preset: LocalPreset): ServiceTier {
	return preset.serviceTier ?? config.serviceTier;
}

/** Return the routing for a local preset. Global routing is the base layer. */
export function localPresetRouting(config: OpenRouterConfig, preset: LocalPreset): RoutingConfig {
	const result: RoutingConfig = { ...config.routing };
	for (const [field, value] of Object.entries(preset.routing ?? {})) {
		if (value === null) delete result[field as RoutingField];
		else result[field as RoutingField] = value;
	}
	return result;
}
```

5. Add `localPresets: Record<string, LocalPreset>` to `OpenRouterConfig`, add `localPresets: {}` to `DEFAULT_CONFIG`, and set `localPresets: normalizeLocalPresets(raw.localPresets)` in the object that `normalizeConfig` returns.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Add local preset config types and resolution"
```

---

### Task 2: Local preset model entries, synthesis, and stored models

**Files:**
- Change: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`
- Test: `test/openrouter-catalog.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers, `presetModel`, `applyModelSettings`, `synthesizeModels`, `mergeStoredChatModels`, `reapplyStoredModels`, `offlineModels`, `anchorEnabledModels`.
- Produces:
  - private `clearAliasOverrides(base)` shared by `presetModel` and `localPresetModel`
  - private `sourceFor(sourceById, modelId)` with suffix-tolerant lookup
  - private `localPresetModel(name, preset, source, config, catalogIds)`
  - `synthesizeModels()` appends local preset entries after remote preset entries
  - `mergeStoredChatModels()` skips `@pi-preset/` ids
  - `reapplyStoredModels()` returns `@pi-preset/` entries unchanged
  - `offlineModels()` drops stored `@pi-preset/` entries and rebuilds them from config
  - `anchorEnabledModels()` leaves `openrouter/@pi-preset/` patterns unchanged

- [ ] **Step 1: Write the failing tests**

Add `mergeStoredChatModels` to the import from `../extensions/openrouter-tools/config.ts` in `test/openrouter-config.test.ts`. Append these tests:

```ts
test("synthesizeModels appends local presets with request ids", () => {
	const catalog = [
		{
			id: "vendor/model",
			name: "Vendor Model",
			reasoning: true,
			input: ["text"],
			cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 1000,
			maxTokens: 100,
			compat: { thinkingFormat: "openrouter", openRouterRouting: { order: ["old"] } },
			samplingParams: { service_tier: "flex", top_p: 0.9 },
		},
	];
	const config = normalizeConfig({
		routing: { sort: "price", zdr: true },
		modelSuffixes: { "vendor/model": ":floor" },
		localPresets: {
			fast: {
				model: "vendor/model",
				suffix: ":nitro",
				serviceTier: "priority",
				routing: { sort: "throughput", zdr: null },
			},
			plain: { model: "vendor/model" },
			missing: { model: "vendor/absent" },
		},
	});
	const models = synthesizeModels(
		catalog as never,
		[{ slug: "remote", name: "Remote", modelId: "vendor/model" }],
		config,
	);
	const ids = models.map((model) => model.id);
	assert.ok(ids.indexOf("@pi-preset/fast") > ids.indexOf("@preset/remote"));
	const fast = models.find((model) => model.id === "@pi-preset/fast") as Record<string, any>;
	assert.equal(fast.name, "@pi-preset/fast");
	assert.equal(fast.requestModelId, "vendor/model:nitro");
	assert.equal(fast.contextWindow, 1000);
	assert.deepEqual(fast.compat.openRouterRouting, { sort: "throughput" });
	assert.equal(fast.compat.thinkingFormat, "openrouter");
	assert.deepEqual(fast.samplingParams, { top_p: 0.9, service_tier: "priority" });
	const plain = models.find((model) => model.id === "@pi-preset/plain") as Record<string, any>;
	assert.equal(plain.requestModelId, "vendor/model:floor");
	assert.deepEqual(plain.compat.openRouterRouting, { sort: "price", zdr: true });
	const missing = models.find((model) => model.id === "@pi-preset/missing") as Record<string, any>;
	assert.equal(missing.requestModelId, "vendor/absent");
	assert.equal(missing.reasoning, false);
	assert.equal(missing.contextWindow, 128000);
});

test("offlineModels rebuilds local presets and drops removed ones", () => {
	const config = normalizeConfig({
		localPresets: { fast: { model: "vendor/model", suffix: ":nitro" } },
	});
	const stored = [
		{ id: "vendor/model", name: "Model", compat: {}, samplingParams: { service_tier: "priority" } },
		{ id: "@pi-preset/fast", name: "@pi-preset/fast", requestModelId: "old" },
		{ id: "@pi-preset/gone", name: "@pi-preset/gone", requestModelId: "old" },
	] as never;
	const models = offlineModels(stored, [], config);
	const fast = models.find((model) => model.id === "@pi-preset/fast") as Record<string, any>;
	assert.equal(fast.requestModelId, "vendor/model:nitro");
	assert.equal(models.filter((model) => model.id === "@pi-preset/fast").length, 1);
	assert.equal(models.some((model) => model.id === "@pi-preset/gone"), false);
});

test("stored merges skip local presets and reapply leaves them unchanged", () => {
	const preset = {
		id: "@pi-preset/fast",
		name: "@pi-preset/fast",
		requestModelId: "vendor/model:nitro",
	} as never;
	assert.deepEqual(mergeStoredChatModels([], [preset]), []);
	assert.deepEqual(reapplyStoredModels([preset], normalizeConfig({ defaultSuffix: ":nitro" })), [preset]);
});

test("anchorEnabledModels leaves local preset patterns unchanged", () => {
	const [patterns, changed] = anchorEnabledModels(
		[
			"openrouter/@pi-preset/fast",
			"openrouter/@pi-preset/fast{,:*}",
			"openrouter/@pi-preset/*",
			"openrouter/vendor/model:nitro",
		],
		normalizeConfig({}),
	);
	assert.equal(changed, 1);
	assert.deepEqual(patterns, [
		"openrouter/@pi-preset/fast",
		"openrouter/@pi-preset/fast{,:*}",
		"openrouter/@pi-preset/*",
		"openrouter/vendor/model{,:*}",
	]);
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npm test`
Expected: the new tests fail.

- [ ] **Step 3: Implement the entry builder and stored-model changes**

In `extensions/openrouter-tools/config.ts`:

1. Extract a shared override clearer and use it in `presetModel` and the new `localPresetModel`:

```ts
interface AliasModel {
	id: string;
	name: string;
	requestModelId?: string;
	compat?: { openRouterRouting?: unknown; [key: string]: unknown };
	samplingParams?: { service_tier?: string; [key: string]: unknown };
}

function clearAliasOverrides(base: AliasModel): void {
	if (base.compat) {
		delete base.compat.openRouterRouting;
		if (Object.keys(base.compat).length === 0) delete base.compat;
	}
	if (base.samplingParams) {
		delete base.samplingParams.service_tier;
		if (Object.keys(base.samplingParams).length === 0) delete base.samplingParams;
	}
}
```

Update `presetModel` to call `clearAliasOverrides` at the same point where it currently removes `openRouterRouting` and `service_tier`.

2. Add the source lookup and local preset entry builder near `presetModel`:

```ts
function sourceFor(
	sourceById: Map<string, ProviderModelConfig>,
	modelId: string,
): ProviderModelConfig | undefined {
	const exact = sourceById.get(modelId);
	if (exact) return exact;
	const stripped = stripRoutingSuffixes(modelId);
	const direct = sourceById.get(stripped);
	if (direct) return direct;
	for (const model of sourceById.values()) {
		if (stripRoutingSuffixes(model.id) === stripped) return model;
	}
	return undefined;
}

function localPresetModel(
	name: string,
	preset: LocalPreset,
	source: ProviderModelConfig | undefined,
	config: OpenRouterConfig,
	catalogIds: ReadonlySet<string>,
): ProviderModelConfig {
	const id = `${LOCAL_PRESET_PREFIX}${name}`;
	const base = (
		source
			? { ...source, id, name: id }
			: {
					id,
					name: id,
					reasoning: false,
					input: ["text"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					contextWindow: 128000,
					maxTokens: 8192,
				}
	) as unknown as AliasModel;
	base.requestModelId = localPresetRequestModel(config, preset, catalogIds);
	clearAliasOverrides(base);
	const routing = localPresetRouting(config, preset);
	if (Object.keys(routing).length > 0) base.compat = { ...(base.compat ?? {}), openRouterRouting: routing };
	const tier = localPresetTier(config, preset);
	if (tier !== "auto") base.samplingParams = { ...(base.samplingParams ?? {}), service_tier: tier };
	return base as unknown as ProviderModelConfig;
}
```

3. In `synthesizeModels`, add stripped ids to `catalogIds` and append local presets after the remote preset loop:

```ts
	const catalogIds = new Set(catalog.map((model) => model.id));
	for (const id of [...catalogIds]) catalogIds.add(stripRoutingSuffixes(id));
	// ...existing remote preset loop...
	for (const [name, preset] of Object.entries(config.localPresets)) {
		const id = `${LOCAL_PRESET_PREFIX}${name}`;
		if (seen.has(id)) continue;
		const source = sourceFor(sourceById, preset.model);
		models.push(localPresetModel(name, preset, source, config, catalogIds));
		seen.add(id);
	}
```

Keep the existing remote preset source lookup as is. The local loop uses `sourceFor`.

4. In `mergeStoredChatModels`, skip both alias prefixes:

```ts
	if (model.id.startsWith("@preset/") || model.id.startsWith(LOCAL_PRESET_PREFIX)) continue;
```

5. In `reapplyStoredModels`, return local preset entries unchanged before the `@preset/` branch:

```ts
		if (model.id.startsWith(LOCAL_PRESET_PREFIX)) {
			result.push(model);
			continue;
		}
```

6. In `offlineModels`, exclude local preset entries from `storedChat`:

```ts
	const storedChat = stored.filter(
		(model) =>
			!model.id.startsWith("@preset/") && !model.id.startsWith(LOCAL_PRESET_PREFIX) && model.type === undefined,
	);
```

Match the existing chat filter condition in the function when you edit it. The stored-chat exclusion is the required change.

7. In `anchorEnabledModels`, skip local preset patterns:

```ts
		if (rest.startsWith("@preset/") || rest.startsWith(LOCAL_PRESET_PREFIX)) return pattern;
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Build local preset model entries and rebuild them offline"
```

---

### Task 3: Keep enabledModels in step with local presets

**Files:**
- Change: `extensions/openrouter-tools/config.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: `normalizeConfig`, `saveConfig`.
- Produces:
  - `syncLocalPresetPatterns(patterns: unknown, names: readonly string[]): [unknown, number]`
  - `saveConfig()` runs `anchorEnabledModels()` and then `syncLocalPresetPatterns()` with the local preset names.

- [ ] **Step 1: Write the failing tests**

Add `syncLocalPresetPatterns` to the import in `test/openrouter-config.test.ts`. Append this test:

```ts
test("syncLocalPresetPatterns adds and removes exact patterns", () => {
	const patterns = [
		"openrouter/@pi-preset/keep{,:*}",
		"openrouter/@pi-preset/drop",
		"openrouter/@pi-preset/drop{,:*}",
		"openrouter/@pi-preset/*",
		"openrouter/other/model{,:*}",
	];
	const [next, changed] = syncLocalPresetPatterns(patterns, ["keep", "new"]);
	assert.equal(changed, 3);
	assert.deepEqual(next, [
		"openrouter/@pi-preset/keep{,:*}",
		"openrouter/@pi-preset/*",
		"openrouter/other/model{,:*}",
		"openrouter/@pi-preset/new{,:*}",
	]);
	const [same, none] = syncLocalPresetPatterns(next, ["keep", "new"]);
	assert.equal(none, 0);
	assert.deepEqual(same, next);
	const [passthrough, count] = syncLocalPresetPatterns(undefined, ["keep"]);
	assert.equal(passthrough, undefined);
	assert.equal(count, 0);
});
```

- [ ] **Step 2: Run the tests and confirm it fails**

Run: `npm test`
Expected: the new test fails because `syncLocalPresetPatterns` does not exist.

- [ ] **Step 3: Implement the sync helper and call it from saveConfig**

Add this helper after `anchorEnabledModels` in `extensions/openrouter-tools/config.ts`:

```ts
/** Add a pattern for each new local preset and drop exact patterns for removed presets. */
export function syncLocalPresetPatterns(patterns: unknown, names: readonly string[]): [unknown, number] {
	if (!Array.isArray(patterns)) return [patterns, 0];
	const known = new Set(names);
	const forms = (name: string) => [
		`${PROVIDER}/${LOCAL_PRESET_PREFIX}${name}`,
		`${PROVIDER}/${LOCAL_PRESET_PREFIX}${name}{,:*}`,
	];
	let changed = 0;
	const next: unknown[] = [];
	for (const pattern of patterns) {
		const prefix = `${PROVIDER}/${LOCAL_PRESET_PREFIX}`;
		if (typeof pattern === "string" && pattern.startsWith(prefix)) {
			const rest = pattern.slice(prefix.length);
			const exact = rest.endsWith("{,:*}") ? rest.slice(0, -"{,:*}".length) : rest;
			const narrow = !rest.includes("*") && !rest.includes("?") && !rest.includes("[") && !exact.includes("{");
			if (narrow && !known.has(exact)) {
				changed++;
				continue;
			}
		}
		next.push(pattern);
	}
	for (const name of names) {
		const wanted = forms(name);
		if (wanted.some((form) => next.includes(form))) continue;
		next.push(wanted[1]);
		changed++;
	}
	return [next, changed];
}
```

In `saveConfig`, after `anchorEnabledModels`, run `syncLocalPresetPatterns`:

```ts
	if (Array.isArray(settings.enabledModels)) {
		const [anchored] = anchorEnabledModels(settings.enabledModels, normalized);
		const [synced] = syncLocalPresetPatterns(anchored, Object.keys(normalized.localPresets));
		settings.enabledModels = synced;
	}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts test/openrouter-config.test.ts
git commit -m "Sync enabledModels with local preset names on save"
```

---

### Task 4: Rewrite the request model id in the provider wrapper

**Files:**
- Change: `extensions/openrouter-tools/config.ts`
- Change: `extensions/openrouter-tools/catalog.ts`
- Test: `test/openrouter-config.test.ts`

**Interfaces:**
- Consumes: `LOCAL_PRESET_PREFIX`.
- Produces:
  - `resolveRequestModel<T extends { id: string }>(model: T): T`
  - `createOpenRouterProvider()` wraps `stream`, `streamSimple`, `generateImages`, and `classify` with `resolveRequestModel()`.

- [ ] **Step 1: Write the failing test**

Add `resolveRequestModel` to the import in `test/openrouter-config.test.ts`. Append this test:

```ts
test("resolveRequestModel rewrites local preset ids", () => {
	const preset = { id: "@pi-preset/fast", name: "@pi-preset/fast", requestModelId: "vendor/model:nitro" };
	const resolved = resolveRequestModel(preset) as Record<string, any>;
	assert.equal(resolved.id, "vendor/model:nitro");
	assert.equal(resolved.requestModelId, "vendor/model:nitro");
	assert.notEqual(resolved, preset);
	const plain = { id: "vendor/model", name: "Vendor" };
	assert.equal(resolveRequestModel(plain), plain);
	const broken = { id: "@pi-preset/fast", name: "@pi-preset/fast" };
	assert.equal(resolveRequestModel(broken), broken);
});
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `npm test`
Expected: the new test fails because `resolveRequestModel` does not exist.

- [ ] **Step 3: Implement the rewrite**

Add this helper to `extensions/openrouter-tools/config.ts`:

```ts
/** Return the model that a request must send. Local presets map to their target model id. */
export function resolveRequestModel<T extends { id: string }>(model: T): T {
	if (!model.id.startsWith(LOCAL_PRESET_PREFIX)) return model;
	const requestModelId = (model as T & { requestModelId?: unknown }).requestModelId;
	if (typeof requestModelId !== "string" || requestModelId.length === 0) return model;
	return { ...model, id: requestModelId };
}
```

In `extensions/openrouter-tools/catalog.ts`:

1. Add `resolveRequestModel` to the import from `./config.js`.
2. Wrap the four delegations inside `createOpenRouterProvider()`:

```ts
		stream: (model, context, options) => base.stream(resolveRequestModel(model) as never, context, options as never),
		streamSimple: (model, context, options) =>
			base.streamSimple(resolveRequestModel(model) as never, context, options as never),
		generateImages: base.generateImages
			? (model, context, options) =>
					base.generateImages!(resolveRequestModel(model) as never, context, options)
			: undefined,
		classify: base.classify
			? (model, context, options) => base.classify!(resolveRequestModel(model) as never, context, options)
			: undefined,
```

Keep the existing `fetchDeferred` and `cancelDeferred` delegations unchanged.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass and typecheck exits 0.

- [ ] **Step 5: Commit**

```bash
git add extensions/openrouter-tools/config.ts extensions/openrouter-tools/catalog.ts test/openrouter-config.test.ts
git commit -m "Send local preset requests to the target model id"
```

---

### Task 5: Local presets in the menu

**Files:**
- Change: `extensions/openrouter-tools/ui.ts`
- Change: `extensions/openrouter-tools/index.ts`
- Test: `test/openrouter-ui.test.ts`

**Interfaces:**
- Consumes: `ROUTING_SUFFIXES`, `SERVICE_TIERS`, `LOCAL_PRESET_PREFIX`, `isValidPresetName`, `normalizeLocalPresets`, `editRouting`, `selectCanonicalModel`, `searchableList`, `valueRows`, `ListRow`.
- Produces:
  - `describeLocalPreset(preset: LocalPreset): string`
  - `editLocalPreset(ctx, title: string, name: string, preset: LocalPreset): Promise<LocalPreset | undefined>`
  - `editLocalPresets(ctx, title: string, entries: Record<string, LocalPreset>): Promise<Record<string, LocalPreset> | undefined>`
  - `selectCanonicalModel()` skips `@pi-preset/` ids
  - `/openrouter` menu row `Local presets (<count>)`
  - `summaryText()` includes a local preset count line
  - command description names local presets

- [ ] **Step 1: Write the failing test**

Append this test to `test/openrouter-ui.test.ts`. Import `editLocalPreset` beside the existing `editRoutingMap` import.

```ts
test("editLocalPreset edits suffix, tier, and routing rows", async () => {
	const { editLocalPreset } = await import("../extensions/openrouter-tools/ui.ts");
	const selects: string[][] = [];
	const inputs: string[] = [];
	const ctx = {
		mode: "print",
		ui: {
			async select(_title: string, options: string[]) {
				selects.push(options);
				return options[0];
			},
			async input() {
				return inputs.shift() ?? "";
			},
			notify() {},
		},
		modelRegistry: { getModelsOfType: () => [{ id: "vendor/model" }] },
	};
	const script = ["Model", "Suffix", ":nitro", "Service tier", "priority", "Routing fields", "Back"];
	const result = await editLocalPreset(ctx as never, "Edit preset", "fast", { model: "vendor/model" });
	assert.equal(result, undefined);
	assert.ok(selects.some((options) => options.some((label) => label.includes("Suffix"))));
});
```

Adjust this test after you read the existing `test/openrouter-ui.test.ts` helpers. Keep the assertion that the preset editor shows a Suffix row and a Service tier row.

- [ ] **Step 2: Run the test and confirm it fails**

Run: `npm test`
Expected: the new test fails because `editLocalPreset` does not exist.

- [ ] **Step 3: Implement the menu functions**

In `extensions/openrouter-tools/ui.ts`:

1. Add imports from `./config.js`: `LOCAL_PRESET_PREFIX`, `SERVICE_TIERS`, `normalizeSuffix`, `isValidPresetName`, and types `LocalPreset`, `ServiceTier`.
2. In `selectCanonicalModel`, skip local preset ids:

```ts
		if (model.id.startsWith("@preset/") || model.id.startsWith(LOCAL_PRESET_PREFIX)) continue;
```

3. Add the preset summary and editor:

```ts
/** Return a one-line summary of a local preset. */
export function describeLocalPreset(preset: LocalPreset): string {
	const parts = [preset.model];
	if (preset.suffix) parts.push(`suffix=${preset.suffix}`);
	if (preset.serviceTier) parts.push(`tier=${preset.serviceTier}`);
	const routing = describeRoutingEntry(preset.routing ?? {});
	if (routing) parts.push(routing);
	return parts.join(", ");
}

/** Edit one local preset. Return undefined when the user makes no change. */
export async function editLocalPreset(
	ctx: ExtensionContext,
	title: string,
	name: string,
	preset: LocalPreset,
): Promise<LocalPreset | undefined> {
	const current: LocalPreset = { ...preset };
	for (;;) {
		const routingText = describeRoutingEntry(current.routing ?? {}) || "(none)";
		const rows: ListRow[] = [
			{ value: "model", label: `Model: ${current.model}` },
			{ value: "suffix", label: `Suffix: ${current.suffix ?? "(global default)"}` },
			{ value: "tier", label: `Service tier: ${current.serviceTier ?? "(global default)"}` },
			{ value: "routing", label: `Routing fields: ${routingText}` },
		];
		const choice = await searchableList(ctx, title, rows);
		if (choice === undefined || choice === "back") return current;
		if (choice === "model") {
			const next = await selectCanonicalModel(ctx, "Select target model");
			if (next) current.model = next;
		} else if (choice === "suffix") {
			const picked = await pickValue(
				ctx,
				"Suffix",
				valueRows(["", ...ROUTING_SUFFIXES, ":free"]),
				"",
				"Enter suffix",
			);
			if (picked === "") delete current.suffix;
			else if (picked) {
				const suffix = normalizeSuffix(picked);
				if (suffix) current.suffix = suffix;
			}
		} else if (choice === "tier") {
			const picked = await pickValue(
				ctx,
				"Service tier",
				valueRows(["", ...SERVICE_TIERS]),
				"",
				"Enter service tier",
			);
			if (picked === "") delete current.serviceTier;
			else if (picked) current.serviceTier = picked as ServiceTier;
		} else if (choice === "routing") {
			const edited = await editRouting(ctx, `Routing fields: ${name}`, current.routing ?? {}, true);
			if (edited && Object.keys(edited).length > 0) current.routing = edited;
			else delete current.routing;
		}
	}
}
```

Adapt the call shape to the existing `searchableList`, `pickValue`, and `editRouting` signatures. Add a `Back` row if the existing menu loops use one rather than a `"back"` value. Match the local pattern in `editRoutingMap`.

4. Add `editLocalPresets` with the existing map editor pattern (`editRoutingMap` is the model):

```ts
/** Add, edit, or remove local presets. Return undefined when the user makes no change. */
export async function editLocalPresets(
	ctx: ExtensionContext,
	title: string,
	entries: Record<string, LocalPreset>,
): Promise<Record<string, LocalPreset> | undefined> {
	// List rows show each preset name with describeLocalPreset().
	// Add: ask for a name, reject an invalid name or duplicate, pick a target model, add the entry.
	// Edit: run editLocalPreset() and replace the entry.
	// Remove: delete the entry.
	// Return the updated map. Return undefined when nothing changed.
}
```

Implement this function fully with the same loop shape as `editRoutingMap`.

In `extensions/openrouter-tools/index.ts`:

1. Import `editLocalPresets` from `./ui.js`, and `normalizeLocalPresets` from `./config.js` if it is not already imported.
2. Add a `local-presets` menu row after `model-routing`:

```ts
{
	value: "local-presets",
	label: `Local presets (${countOf(config.localPresets)})`,
},
```

3. Add the handler:

```ts
if (choice === "local-presets") {
	const next = await editLocalPresets(ctx, "Local presets", config.localPresets);
	if (next && JSON.stringify(next) !== JSON.stringify(config.localPresets)) {
		const updated = normalizeConfig({ ...config, localPresets: normalizeLocalPresets(next) });
		await saveConfig(updated);
		await refreshModels(ctx);
		return "changed";
	}
	continue;
}
```

Match the existing handler style and loop returns in `runOpenRouterCommand`.

4. Add a summary line to `summaryText`:

```ts
	`Local presets: ${countOf(config.localPresets)}`,
```

5. Update the command description to `"Configure OpenRouter suffixes, service tiers, provider routing, and local presets"`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npm test && npm run typecheck`
Expected: all tests pass and typecheck exits 0.

- [ ] **Step 5: Manual menu test**

Run the extension in an interactive pi session. Open `/openrouter`. Confirm that these operations work:

1. Create a preset named `fast` that targets `deepseek/deepseek-v4.1-flash-1214` with the suffix `:nitro`.
2. Select `@pi-preset/fast` in the model picker.
3. Send one prompt and confirm the request succeeds.
4. Confirm `~/.pi/agent/settings.json` for the `localPresets` entry and the `openrouter/@pi-preset/fast{,:*}` pattern in `enabledModels`.
5. Remove the preset and confirm the pattern is gone.

- [ ] **Step 6: Commit**

```bash
git add extensions/openrouter-tools/ui.ts extensions/openrouter-tools/index.ts test/openrouter-ui.test.ts
git commit -m "Add local preset editor to the OpenRouter menu"
```

---

### Task 6: README

**Files:**
- Change: `README.md`

**Interfaces:**
- Consumes: the completed feature from Tasks 1 to 5.
- Produces: README documentation for local presets.

- [ ] **Step 1: Add the settings sample key**

In the settings sample block, add a `localPresets` entry with one example preset.

- [ ] **Step 2: Document the keys and behaviour**

Add a short Local presets section that covers these points:

- A local preset is an alias for one model slug and appears as `@pi-preset/<name>`.
- The preset sets its own suffix, service tier, and routing fields.
- The preset ignores the per-model overrides of the target model.
- The menu row creates, edits, and removes presets.
- The extension adds and removes the matching `enabledModels` pattern on save.

Add the `Local presets (<count>)` menu row and the new command description to the menu list.

- [ ] **Step 3: Lint the README**

Run: `ste_lint` with the file path `README.md`.
Expected: 0 violations.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "Document local presets in the README"
```

---

## Final Verification

- [ ] Run `npm test && npm run typecheck` and confirm all tests pass and typecheck exits 0.
- [ ] Run the manual menu test in Task 5, Step 5.
