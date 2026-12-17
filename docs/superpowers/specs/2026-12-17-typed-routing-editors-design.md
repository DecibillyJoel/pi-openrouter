# Typed Routing Field Editors

## Problem

The `/openrouter` routing editor asks for one text value per field. The operator must remember the type, the allowed values, and the syntax. A wrong value fails only after input.

## Design

The routing field list keeps its current rows and summary text. Selecting a field opens an editor for the field type. The editor uses the validation functions in `config.ts`.

### Booleans

Fields: `allow_fallbacks`, `require_parameters`, `zdr`, `enforce_distillable_text`.

The editor shows a select list:

- `true`
- `false`
- `Unset` — delete the field from the entry.
- `Removed (null)` — only when `allowNull` is true.

Escape keeps the field unchanged.

### Enums

Fields: `data_collection` (`allow`, `deny`) and `sort` (`price`, `throughput`, `latency`).

The editor shows the allowed values, then `Unset`, then `Removed (null)` when `allowNull` is true.

### max_price

The editor shows a sub-menu. Each row holds one key from `MAX_PRICE_KEYS` and the current number or `(unset)`. The menu ends with these rows:

- `Unset field`
- `Removed (null)` — only when `allowNull` is true.
- `Back`

Selecting a key opens a number input with the current value. A blank input deletes the key. A value that fails `normalizeRoutingValue` shows the warning `max_price: invalid value` and returns to the sub-menu. `Back` saves the draft and returns to the field list. An empty draft deletes the field.

Escape in the sub-menu discards the draft.

### Throughput and latency limits

Fields: `preferred_min_throughput` and `preferred_max_latency`.

The editor shows a select list:

- `Single value`
- `Percentiles`
- `Unset`
- `Removed (null)` — only when `allowNull` is true.

`Single value` opens a number input. A blank input deletes the field. An invalid value shows the warning `<field>: invalid value` and repeats the select list.

`Percentiles` opens a sub-menu like `max_price`. The rows are the keys from `PERCENTILE_KEYS` (`p50`, `p75`, `p90`, `p99`), then `Unset field`, `Removed (null)` when `allowNull` is true, and `Back`. Each percentile row opens a number input. A blank input deletes the percentile. An invalid value shows `<field>: invalid value` and returns to the sub-menu. An empty draft deletes the field.

### Lists

Fields: `order`, `only`, `ignore`, `quantizations`.

The editor shows a sub-menu with these rows:

- one row per current item
- `Add…`
- `Remove…`
- `Unset field`
- `Removed (null)` — only when `allowNull` is true.
- `Back`

`Add…` opens a text input. The trimmed value must be non-empty and new. A valid value appends to the draft. An invalid value shows the warning `<field>: invalid value` and returns to the sub-menu. A duplicate value shows `<field>: value already exists` and returns to the sub-menu.

Selecting an item row deletes that item from the draft.

`Remove…` shows the current items. The selected item leaves the draft. Escape in the `Remove…` picker returns to the list sub-menu.

`Back` saves the draft and returns to the field list. An empty draft deletes the field.

## Escape and cancel

Escape in the field list closes the editor with the current entry. Escape in a sub-menu or input discards the draft for that field. `Back` saves the draft.

## Scope

Only these files change:

- `extensions/openrouter-tools/ui.ts`
- `test/openrouter-ui.test.ts`
- `README.md`

`extensions/openrouter-tools/config.ts` stays unchanged.
