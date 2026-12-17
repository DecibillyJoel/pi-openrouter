# Strict Tool Mode Settings In pi-openrouter

Date: 2026-12-17
Status: approved for planning

## Goal

Let the user control the `compat.supportsStrictMode` field on OpenRouter model entries.
pi sets `strict: true` on the four built-in tools when this field is not `false`.
OpenRouter then drops every endpoint that lacks `strict_tool_schemas`.
Fireworks ultrafast is one of those endpoints.
The setting exists at three levels: global, per model, and per local preset.

## Settings Shape

The `openrouter` block holds two new keys, and a local preset holds one new key.

```json
{
  "openrouter": {
    "strictTools": false,
    "modelStrictTools": {
      "deepseek/deepseek-v4.1-flash-1214": true
    },
    "localPresets": {
      "deepseek-1214-ultrafast": {
        "model": "deepseek/deepseek-v4.1-flash-1214",
        "strictTools": false
      }
    }
  }
}
```

- Each key is a tri-state boolean: absent, `true`, or `false`.
- `strictTools` is the global value.
- `modelStrictTools` maps a model id to one value.
- `strictTools` on a preset is the value for that preset only.
- Normalization drops a non-boolean value.
- `DEFAULT_CONFIG` holds no `strictTools` value and an empty `modelStrictTools` map.
- `summaryText` reports the global value as `off`, `on`, or `default`.

## Resolution

Add one helper, `strictToolsFor(config, modelId, override?)`.

1. Use `override` when it is a boolean. This is the preset value.
2. Else use `lookupValue(config.modelStrictTools, modelId)`.
3. Else use `config.strictTools`.
4. Else return `undefined`.

`undefined` means "leave the catalog value alone".
`true` writes `compat.supportsStrictMode: true`.
`false` writes `compat.supportsStrictMode: false`.
A per-model or per-preset value beats the global value in both directions.

## Application

- `applyModelSettings` calls `strictToolsFor(config, configId)` and writes or deletes `compat.supportsStrictMode`.
- A local preset calls `strictToolsFor(config, configId, preset.strictTools)` inside `localPresetModel` after `clearAliasOverrides`.
- A local preset ignores the `modelStrictTools` entry of its target model.
- A remote preset (`@preset/<slug>`) uses the global and per-model values only.

## Menu

- The main menu gains a row `strict-tools` after `model-tiers`, labelled `Strict tools: <value>`.
  The choices are `(global default)`, `false`, and `true`.
- The main menu gains a row `model-strict-tools` after `model-routing`, labelled `Per-model strict tools (<n>)`.
  It uses a per-model map editor with the same tri-state choices.
- The local preset editor gains a `strictTools` row after `serviceTier`, labelled `Strict tools: <value>`.
  The choices are `(global default)`, `false`, and `true`.

## Behaviour Notes

- An absent value changes nothing on the model entry.
- A `false` value deletes `strict: true` from the four built-in tool definitions.
- A `true` value keeps the present behaviour.
- The setting does not change the tool schemas that pi generates for models that do not support strict mode.
- The command description becomes "Configure OpenRouter suffixes, service tiers, provider routing, strict tools, and local presets".

## Tests

1. A global `false` sets `compat.supportsStrictMode: false` for every catalog model.
2. A per-model value overrides the global value.
3. A preset value overrides the global and per-model values.
4. An absent value leaves `compat.supportsStrictMode` unchanged.
5. Normalization drops a non-boolean value at all three levels.
6. The menu rows show the right label and write the right value.
