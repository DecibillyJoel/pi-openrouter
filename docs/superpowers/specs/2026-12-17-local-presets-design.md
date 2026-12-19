# Local Presets In pi-openrouter

Date: 2026-12-17
Status: approved for planning

## Goal

Add local presets to the pi-openrouter extension.
A local preset is an alias for one OpenRouter model slug.
It shows in the model list as `@pi-preset/<name>`.
It carries its own suffix, service tier, and provider routing overrides.
The preset ignores the per-model overrides of its target model.

## Settings Shape

The `openrouter` settings block holds a `localPresets` map.

```json
{
  "openrouter": {
    "localPresets": {
      "fast-coder": {
        "model": "deepseek/deepseek-v4.1-flash-1214",
        "suffix": ":nitro",
        "serviceTier": "priority",
        "routing": {
          "only": ["fireworks/ultrafast"],
          "sort": "throughput"
        }
      }
    }
  }
}
```

- `localPresets` maps a preset name to one preset object.
- `model` is the target model slug, with no routing suffix.
- `suffix`, `serviceTier`, and `routing` are optional.
- A preset name is non-empty and contains no whitespace and no `/`.
- Normalization trims the name and drops an invalid entry.
- Normalization drops an invalid override field and keeps the rest.

## Resolution

The preset starts from the global settings only.
The resolver ignores `modelSuffixes`, `modelServiceTiers`, and `modelRouting` entries for the target slug.

- The suffix is the preset suffix if set, else `defaultSuffix`.
- A `:free` suffix stays only when the catalogue contains `<model>:free`.
- The service tier is the preset tier if set, else the global `serviceTier`.
- The routing object is the global `routing` merged with the preset `routing`.
- A `null` routing value in the preset removes the global field.
- The request model id is the target slug with the resolved suffix appended.

## Model Entry

`synthesizeModels()` and `offlineModels()` append one entry per local preset.
The entries come after the remote preset entries.

- The entry id and name are `@pi-preset/<name>`.
- The entry copies capability, cost, context window, and max token fields from the target catalogue model.
- When the target slug has no catalogue match, the entry uses the generic fallback shape that a remote preset uses.
- The entry stores the resolved request model id in a private `requestModelId` field.
- The entry sets `compat.openRouterRouting` from the resolved routing.
- The entry sets `samplingParams.service_tier` when the tier is not `auto`.

## Request Path

The provider wrapper replaces `model.id` with `requestModelId` for a model whose id starts with `@pi-preset/`.

- The rewrite applies to `stream`, `streamSimple`, `classify`, and `generateImages`.
- The harness continues to show and record `@pi-preset/<name>`.

## Stored Models

- `mergeStoredChatModels()` skips ids that start with `@pi-preset/`.
- `reapplyStoredModels()` returns `@pi-preset/` entries unchanged.
- `offlineModels()` removes stored `@pi-preset/` entries from the catalogue input.
- `offlineModels()` rebuilds local preset entries from the current config.
- A preset removed from config does not survive an offline refresh.

## Enabled Models

- `anchorEnabledModels()` leaves `openrouter/@pi-preset/` patterns unchanged.
- On save, the extension adds `openrouter/@pi-preset/<name>{,:*}` for each new preset name.
- On save, the extension removes exact `openrouter/@pi-preset/<name>` and `openrouter/@pi-preset/<name>{,:*}` patterns for each removed preset name.
- The extension changes `enabledModels` only when it is an array.
- A broad glob such as `openrouter/@pi-preset/*` stays unchanged.

## Menu

The `/openrouter` menu gets a `Local presets (<count>)` row.
The row opens a list with Add, Edit, Remove, and Back.

- Add asks for a name, validates the name, asks for a target model, and opens the preset editor.
- Edit opens the preset editor.
- The preset editor has rows for Model, Suffix, Service tier, Routing fields, and Back.
- The suffix row shows the global default when the preset sets no suffix.
- The tier row shows the global default when the preset sets no tier.
- The routing row uses `editRouting()` with `null` values allowed.
- The summary text shows the local preset count.
- The command description names local presets.

## Target Picker

`selectCanonicalModel()` skips both `@preset/` and `@pi-preset/` ids.
A local preset cannot target a remote preset or another local preset.

## Note

A later change replaces the `requestModelId` field and the provider wrapper rewrite. See `2026-12-19-pi-environment-design.md`, Part 4. The model list and the session keep the canonical id. The suffix applies to the request payload.
