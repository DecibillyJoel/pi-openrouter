# OpenRouter routing options in pi-openrouter

Date: 2026-12-17. Status: draft for approval.

## Goal

Expose every OpenRouter provider routing field in the pi-openrouter settings.
Global defaults apply to every model. Per-model entries override the global defaults.
A configured routing value replaces the routing from a preset.

## Settings shape

```json
{
  "openrouter": {
    "defaultSuffix": "",
    "modelSuffixes": {},
    "serviceTier": "auto",
    "modelServiceTiers": {},
    "routing": {},
    "modelRouting": {}
  }
}
```

- `routing` holds the global defaults. Each key is one OpenRouter `provider` field.
- `modelRouting` maps a model id to the routing fields for that model.
- An empty effective routing removes the `provider` object from the request.
- Keys look up a model the same way `modelSuffixes` does. The lookup accepts `openrouter/` prefixes and routing suffixes.

## Fields

| Field | Type | Input form |
| --- | --- | --- |
| `allow_fallbacks` | boolean | true or false |
| `require_parameters` | boolean | true or false |
| `zdr` | boolean | true or false |
| `enforce_distillable_text` | boolean | true or false |
| `data_collection` | `allow` or `deny` | picker |
| `sort` | `price`, `throughput`, or `latency` | picker |
| `order` | string list | comma-separated |
| `only` | string list | comma-separated |
| `ignore` | string list | comma-separated |
| `quantizations` | string list | comma-separated |
| `max_price` | object | `prompt=0.38,completion=1.5` |
| `preferred_min_throughput` | number or percentiles | a number, or `p50=100,p90=50` |
| `preferred_max_latency` | number or percentiles | a number, or `p50=0.5,p90=1.5` |

Notes:

- `max_price` accepts the keys `prompt`, `completion`, `image`, `audio`, and `request`. Values are US dollars per million tokens.
- `preferred_min_throughput` is in tokens per second. `preferred_max_latency` is in seconds. Percentile keys are `p50`, `p75`, `p90`, and `p99`.
- `sort` takes the three names only. The `partition` sub-field applies to multi-model requests and pi sends one model.
Normalization drops an unknown key and an invalid value.

## Merge and precedence

- `routingFor(config, modelId)` merges `config.routing` with the model entry from `config.modelRouting`.
- The merge works field by field. A field in the model entry replaces the global field.
- A `null` value in a model entry removes the inherited global field.
- A model entry wins for every field that it names.

## Apply

- `applyModelSettings` sets `compat.openRouterRouting` to the effective routing object when the object has keys.
- `applyModelSettings` removes `compat.openRouterRouting` when the effective routing is empty.
- `@preset/<slug>` models now pass through `applyModelSettings` too.
- The `serviceTier` value follows the old rule. `auto` removes `samplingParams.service_tier`. Any other value sets it.
- With an empty routing and `serviceTier: "auto"`, the request carries no `provider` object and no `service_tier` field. The preset routing then applies.
- With a routing value or a service tier set, the request overrides the preset. OpenRouter gives the request body priority over the preset.

## Migration

`normalizeConfig` migrates the two old keys:

- `allowFallbacks` becomes `routing.allow_fallbacks` when that field is not set.
- Each non-empty `modelProviderPins[id]` becomes `modelRouting[id].order = [pin]` when that model has no `order`.
- The normalized config drops `allowFallbacks` and `modelProviderPins`.

## UI

The `/openrouter` menu keeps the suffix and service tier rows and adds two rows:

- `Routing…` opens a submenu with one row per field. A row shows the field name and the current value. Selecting a row asks for a new value. A blank value removes the field.
- `Per-model routing…` lists the models that have an entry. It adds a model from the catalog, then opens the same field submenu for that model.
- The old `Allow fallbacks` row and `Per-model provider pins` row go away. Their values live in `routing` and `modelRouting`.

## Files to change

- `extensions/openrouter-tools/config.ts`: the `RoutingConfig` type, defaults, normalization, migration, `routingFor`, and the parse helpers.
- `extensions/openrouter-tools/ui.ts`: the field rows and the value parsers.
- `extensions/openrouter-tools/index.ts`: the new menu rows and the summary text.
- `README.md`: the settings keys and the field table.
- `test/openrouter-config.test.ts`: tests for migration, merge, parse, and apply.

## Acceptance

- The new tests pass and `npm run typecheck` is clean.
- A settings file with the old keys loads, migrates, and saves with the new shape.
- The `/openrouter` menu sets, shows, and removes each field for the global level and for one model.
- A request for a model with `max_price` and `sort` sends both fields in the `provider` object.
