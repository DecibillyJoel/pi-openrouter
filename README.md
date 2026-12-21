# pi-openrouter

An OpenRouter provider wrapper for the pi coding agent, with routing controls and a REST request tool.

## What it does

The package has one extension:

| Part | Path | What it does |
| --- | --- | --- |
| OpenRouter tools | `extensions/openrouter-tools/index.ts` | Wraps the `openrouter` provider, adds the `/openrouter` command and registers the `openrouter_request` tool. |

With this package you can:

- Set an OpenRouter routing suffix or a service tier per model.
- Set OpenRouter provider routing fields, globally or for one model.
- Use a local preset to save a model slug with its own suffix, service tier and routing fields.
- Turn strict tool schemas off, globally, for one model or for one local preset.
- Use the OpenRouter presets on your account as models.
- Call any OpenRouter REST route from a tool.
- Rotate the OpenRouter sticky routing key for a session with `/unstick`.
- List the top eligible provider endpoints and pin one with `/reroute`.
- Reroute automatically on session load and on `/unstick` with `autoReroute`.

## Install

```sh
pi install git:github.com/DecibillyJoel/pi-openrouter
```

pi loads the entry point declared under the `pi` key in `package.json`: `extensions/openrouter-tools/index.ts`. To install by hand instead, copy or link this repository into the pi extension search path.

## Use

The extension adds three commands and one tool:

- `/openrouter` opens the menu to configure OpenRouter suffixes, service tiers, provider routing, strict tools, local presets, and auto reroute.
- `/unstick` rotates the OpenRouter sticky routing key for this session. With `autoReroute` enabled, it also pins the top provider endpoint.
- `/reroute` lists the top 10 eligible provider endpoints and pins the chosen one for the rest of the session.
- `openrouter_request` calls any route under `https://openrouter.ai/api/v1`.

## Configuration

The extension reads and writes the `openrouter` key in `~/.pi/agent/settings.json`.

The default block:

```json
"openrouter": {
  "defaultSuffix": "",
  "modelSuffixes": {},
  "serviceTier": "auto",
  "modelServiceTiers": {},
  "routing": {},
  "modelRouting": {},
  "strictTools": false,
  "modelStrictTools": {},
  "localPresets": {},
  "autoReroute": true
}
```

The `strictTools` key is absent by default. The block above shows it set to `false`.

## OpenRouter routing

The extension wraps the built-in `openrouter` provider. It applies the `openrouter` settings to every OpenRouter chat model. The extension switches a model to the `openai-completions` API when routing, service tier or strict tool settings apply to it.

| Key | Meaning |
| --- | --- |
| `defaultSuffix` | Suffix for every OpenRouter request model id. Empty by default. |
| `modelSuffixes` | Suffix for one model. |
| `serviceTier` | Service tier for every OpenRouter request. One of `auto`, `default`, `flex`, `priority`, `ultrafast`. Default `auto`. |
| `modelServiceTiers` | Service tier for one model. |
| `routing` | Provider routing fields for every OpenRouter model. Default `{}`. |
| `modelRouting` | Provider routing fields for one model. A model field replaces the global field. A `null` value removes the global field. |
| `strictTools` | Strict tool schemas for every OpenRouter request. `false` turns them off, `true` turns them on. Absent keeps the catalog value. |
| `modelStrictTools` | Strict tool schemas for one model. The value replaces the global value in both directions. |

| Suffix | Meaning |
| --- | --- |
| `:nitro` | OpenRouter sorts the model providers by throughput. `/reroute` and auto reroute use the throughput sort. |
| `:floor` | OpenRouter sorts the model providers by price. `/reroute` and auto reroute use the price sort. |
| `:exacto` | OpenRouter prefers providers with strong tool-call quality. No local sort is inferred. |
| `:free` | Uses the free variant. The suffix applies only when the catalog lists the free variant. `/reroute` and auto reroute use the throughput sort. |
| `:online` | The extension strips the suffix from a model id. |

The model list and the session keep the canonical model id. The extension appends the suffix to the request payload only. A suffix change applies to the next request in an existing session. The user does not select the model again.

| Field | Value | Example |
| --- | --- | --- |
| `allow_fallbacks`, `require_parameters`, `zdr`, `enforce_distillable_text` | `true` or `false` | `true` |
| `data_collection` | `allow` or `deny` | `deny` |
| `sort` | `price`, `throughput`, `latency`, `balanced`, `speed`, `efficiency`, or `speedy-efficiency`. The `speed`, `efficiency`, and `speedy-efficiency` values store the token count. The `speedy-efficiency` value also stores the speed weight. | `throughput` or `speed:700` |
| `order`, `only`, `ignore`, `quantizations` | List of values. You add or remove one item at a time. | `modal, fireworks/us` |
| `max_price` | Price limits per million tokens. One row for each key: `prompt`, `completion`, `image`, `audio`, `request`. | `prompt=0.38,completion=1.5` |
| `preferred_min_throughput` | Tokens per second as one value, or percentiles `p50`, `p75`, `p90`, `p99`. | `120` or `p50=100,p90=50` |
| `preferred_max_latency` | Seconds as one value, or percentiles `p50`, `p75`, `p90`, `p99`. | `0.5` or `p50=0.5,p90=1.5` |
| `metric_percentile` | `p50`, `p75`, `p90`, or `p99`. Default `p75`. The extension removes this field before the request. | `p75` |

In the menu, each field opens an editor for its type. Boolean and enum fields show a select list. `max_price` shows one row for each price key. The list fields show the items with `Add…` and `Remove…`. `preferred_min_throughput` and `preferred_max_latency` offer a single value or percentiles.

Per-model keys accept the full model id, the id without a suffix and the `openrouter/` form.

The extension sets `compat.openRouterRouting` to the merged routing object. It removes the field when the merged object is empty. It removes the extension-only sort values (`balanced`, `speed`, `efficiency`, and `speedy-efficiency`) and `metric_percentile` from this object before the request. All `@preset/<slug>` models receive the routing from settings.

When you select `speed`, `efficiency`, or `speedy-efficiency` in the sort menu, the menu asks for tokens per message. The default is 700. The sort value stores the count, for example `speed:700` or `speedy-efficiency:700:0.5`. The three sorts share the stored count. A change to another sort removes the token count. When you select `speedy-efficiency`, the menu also asks for a speed weight from 0 to 1. The default is 0.5. The sort value stores the weight as the third part.

The extension sets `compat.supportsStrictMode` from `strictTools` and `modelStrictTools`. A model value wins over the global value in both directions. When no level sets a value, the extension keeps the catalog value. All `@preset/<slug>` models receive the value from settings.

A tier other than `auto` sets `samplingParams.service_tier`. The `auto` tier removes the field.

`/openrouter` opens a menu with these rows:

- `Default suffix: <suffix>`
- `Service tier: <tier>`
- `Routing fields (<n>)`
- `Per-model routing (<n>)`
- `Per-model suffixes (<n>)`
- `Per-model service tiers (<n>)`
- `Strict tools: <default|on|off>`
- `Per-model strict tools (<n>)`
- `Local presets (<count>)`
- `Refresh models`
- `Done`

Each change saves the settings and refreshes the OpenRouter catalog. Without a UI, the command prints a summary.

On session start, the extension rewrites each `openrouter/<model>` entry in `enabledModels` to `openrouter/<model>{,:*}`. It skips `@preset/` and `@pi-preset/` ids and patterns with `{`. On session start, the extension also reads the newest `model_change` entry. For an `openrouter` model with a routing suffix, it strips the suffix and selects the canonical model when the registry finds it.

## Unstick sticky routing

OpenRouter sticky routing keys on `session_id`. The pi-ai request builder sends the session id as the `x-session-id` header. Sticky routing keeps requests on the same provider endpoint, and it takes priority over `provider.sort`.

`/unstick` rotates the sticky key for the rest of the session. The extension:

- Appends one `custom` session entry with customType `pi-openrouter-sticky` and data `{ "generation": n }`.
- Reads the newest sticky entry on the active branch. Generation 0 keeps the original session id.
- Sets the `x-session-id` header to `<sessionId>-u<n>` on every later request. Generation 0 adds no header override.
- Keeps the rotated key across a session reload.
- Caps the key at 256 characters, the OpenRouter `session_id` limit.

`/unstick` changes no settings file and no request payload. The next request lets OpenRouter choose a provider with the configured routing fields. The route can still select the same provider. OpenRouter Logs group the requests under the new `session_id`. The warm cache on the old provider is not used.

## Reroute and auto reroute

The extension reads the OpenRouter endpoint list for the selected model. It removes endpoints that the routing settings exclude, then sorts the rest with the configured `sort` field. When `sort` is unset, the suffix selects a sort: `:nitro` and `:free` use throughput, and `:floor` uses price. When no sort or suffix is set, manual `/reroute` uses the `balanced` score. `/reroute` shows the top 10:

- Provider name and endpoint tag.
- Input, output and cache-read price per million tokens.
- Latency and throughput at the configured metric percentile, and 30-minute uptime.

A selected endpoint becomes the only entry of `provider.only` on later requests. The extension uses `only` because a priority endpoint outranks a default endpoint when `service_tier` is set, so `provider.order` alone does not pin a default endpoint. The pin also rotates the sticky key, so OpenRouter routes to the chosen endpoint. The pin stays until the next `/reroute`, the next `/unstick`, a change to another model, preset, or effective service tier, or a session reload with `autoReroute` on. Other providers stay out of the route while the pin is active. A model or preset change clears the pin and shows a message. With `autoReroute` on, the change also reroutes to the top endpoint for the new target when a sort is configured or implied.

Filters:

- `status` below 0: a degraded endpoint stays out of the list.
- `only`, `ignore` and `quantizations`.
- `max_price` for `prompt`, `completion` and `request`.
- Service tier: `auto`, `priority` and `ultrafast` include default and priority endpoints. `ultrafast` also includes ultrafast endpoints. `flex` includes flex endpoints only. `default` includes default endpoints only.
- `context_length` at least the current context token count.
- `require_parameters` requires `tools`, and `reasoning_effort` for reasoning models.
- `order` ranks the listed endpoints first.
- `preferred_min_throughput` and `preferred_max_latency` move endpoints that meet the thresholds ahead of endpoints that do not. All specified percentiles must pass. `preferred_max_latency` uses seconds, and the endpoint latency is divided by 1000 from milliseconds.

All metric-based sorts and calculations use the endpoint latency and throughput at the configured metric percentile. The default is `p75`. Set `metric_percentile` in the global routing, in `modelRouting` for one model, or in local preset routing for one preset. The closest override wins. A `null` override removes an inherited value.

The `balanced` score is arithmetic from the endpoint fields. It uses the eligible endpoint medians:

- `price = (1.898547 * cacheRead + 0.12448 * prompt + 0.282764 * completion) ^ 1.036763`
- `score = price + 0.106254 * medianPrice * (latencyMetric / medianLatency) + 0.401775 * medianPrice * ((medianThroughput / throughputMetric) ^ 1.81637)`
- When `requestCount` is positive, subtract `0.177386 * medianPrice * min(log(requestCount / medianRequests), log(10))`. When `requestCount` is missing, add `0.324235 * medianPrice`.
- When 30-minute uptime is missing, add `0.038339 * medianPrice`.

Lower scores win. An endpoint without latency or throughput data goes last. The request count comes from `perf_last_30m_by_workload.text_generation.request_count` in the endpoints payload.

The `speed` sort uses the selected endpoint metrics to find the time to emit the token count:

- `time = latencyMetric / 1000 + tokensPerMessage / throughputMetric` seconds.

Lower times win. An endpoint without latency or throughput data goes last. The default token count is 700.

The `efficiency` sort balances the same time-to-token value with the `balanced` price term:

- `ratio = (tokensPerMessage / time) / balancedPrice`.

Higher ratios win. An endpoint without latency or throughput data goes last. An endpoint with zero balanced price has an infinite ratio.

The `speedy-efficiency` sort blends normalized speed and efficiency with a speed weight. The default speed weight is 0.5. It uses eligible endpoint medians:

- `score = speedWeight * (time / medianTime) + (1 - speedWeight) * (medianRatio / ratio)`.

Lower scores win. A speed weight of 1 ranks endpoints like `speed`. A speed weight of 0 ranks endpoints like `efficiency`. An endpoint without latency or throughput data goes last. An endpoint with an infinite ratio has an efficiency term of 0.

`autoReroute` defaults to `true`. When it is on, the extension pins the top endpoint on session load or reload, and on `/unstick`, only when a sort is configured or implied by the suffix. When no sort can be inferred, it rotates the key and clears the pin without choosing a provider. A reload with `autoReroute` on replaces an earlier manual pin. When `/unstick` runs with `autoReroute` off, it rotates the key and clears the provider pin. An endpoint fetch failure keeps the current routing and shows a warning.

After `/openrouter` saves settings, the extension checks the active route pin against the saved routing and service tier. If the pinned endpoint is no longer eligible, the extension runs `/unstick` automatically. A fetch failure keeps the pin and shows a warning.

When a request fails with OpenRouter's `No allowed providers are available for the selected model` error, the extension runs `/unstick` automatically and retries the request. The extension limits automatic unsticks to three per turn.

The sticky entry data holds the pin: `{ "generation": n, "route": { "slug": "<endpoint tag>", "model": "<canonical model>", "provider": "<name>" } }`. An entry without `route` clears the pin.

## Local presets

In the local preset editor, `Back` and Escape both keep staged edits. In the global routing and per-model routing editors, Escape discards a staged draft; use `Back` to keep it.

A local preset is a virtual model for one model slug. The model list shows it as `@pi-preset/<name>` under the provider `openrouter-presets`. The preset sets its own suffix, service tier and routing fields. The resolver applies the global settings and the preset overrides only. It ignores per-model overrides for the target model.

| Key | Meaning |
| --- | --- |
| `model` | Target model slug, without a routing suffix. |
| `suffix` | Optional suffix for the preset. Default: `defaultSuffix`. |
| `serviceTier` | Optional service tier for the preset. Default: `serviceTier`. |
| `routing` | Optional routing fields for the preset. A `null` value removes a global field. |
| `strictTools` | Optional strict tool value for the preset. Default: `strictTools`. |

Example preset:

```json
{
  "localPresets": {
    "fast": {
      "model": "vendor/model",
      "suffix": ":nitro",
      "serviceTier": "priority",
      "routing": { "sort": "throughput" },
      "strictTools": false
    }
  }
}
```

A preset name is non-empty and contains no whitespace and no `/`. The target picker skips `@preset/` and `@pi-preset/` ids.

The `Local presets (<count>)` menu row creates, edits and removes presets. On save, the extension adds the pattern `openrouter-presets/@pi-preset/<name>{,:*}` to `enabledModels` for each new name. It also rewrites an earlier `openrouter/@pi-preset/<name>` pattern to the new provider. On removal, the extension removes the exact base pattern and the exact braced pattern for that name. The extension keeps a pattern that contains glob characters.

The extension registers one virtual model for each preset on load, after each catalog refresh, after each settings refresh and on session start. The virtual model routes to a hidden target entry on the `openrouter` provider. That target entry carries the preset service tier, routing fields and strict tool value, and the picker hides it. The preset suffix applies to the request payload. The context window, max tokens, input kinds and thinking levels come from the target entry in the live catalog. The extension registers the virtual model again when those values change, and skips the registration when they stay the same. The model list and the session keep the canonical `@pi-preset/<name>` id, so a resumed session restores the preset itself. A session that recorded the old `openrouter/@pi-preset/<name>` id warns once on resume and falls back to the default model.

## Strict tools

Some OpenRouter endpoints accept the `strict` field in a tool definition. An endpoint that does not accept it leaves the routing pool when the request contains a strict tool.

pi marks the `bash`, `read`, `edit` and `write` tools as strict. The OpenRouter catalog sets `compat.supportsStrictMode: true`, so pi sends strict schemas by default. A `strictTools: false` value removes the `strict` field and sends the plain schema.

| Level | Key | Meaning |
| --- | --- | --- |
| Global | `strictTools` | Value for every OpenRouter model. Absent keeps the catalog value. |
| Model | `modelStrictTools` | Value for one model. It replaces the global value in both directions. |
| Preset | `localPresets.<name>.strictTools` | Value for one local preset. It replaces the global value and ignores `modelStrictTools`. |

The resolution order is the preset value, then the model value, then the global value. When no level sets a value, the extension keeps the catalog value.

The `Strict tools` menu row sets the global value. The `Per-model strict tools` row sets one model value. The `Strict tools` row of a local preset editor sets the preset value.

## OpenRouter catalog

The extension refreshes the OpenRouter catalog through the provider wrapper. It fetches `GET /models/user` with your account key. That route lists the chat models your account can use.

When that request succeeds, the extension keeps only the chat models that the account can use. A live-only chat model becomes a catalog entry, and a live chat entry wins on the same id. The answer fills the context window, the max tokens and the price per million tokens. When the request returns `401`, `403` or `404`, or when no key exists, the extension keeps the full catalog and joins the stored chat models.

Then the extension fetches `GET /presets` and `GET /presets/<slug>`. Each preset becomes a model with the id `@preset/<slug>`. When the source model is missing, the preset has 128 000 context, 8 192 max tokens and zero cost. If the detail request fails, the extension keeps the stored preset model.

When the account list is unavailable, the extension keeps a stored chat model that the live catalog lacks. Without a network, the extension applies the settings to the stored models. When no stored chat model exists, the extension keeps the seeded chat catalog. Non-chat models pass through unchanged. At startup, the provider exposes the stored chat models and classifiers before the first refresh.

The extension also fetches `GET /models?output_modalities=decisions` with the same key. That route is the documented Decisions model list. Each answer row becomes a classifier entry with `type: "classifier"`, the price per million input tokens, the context window and the input modalities.

The live list unions with the 48 static classifier entries in the pi-ai catalog. A live entry wins on the same id, so a new model appears without a pi-ai release. A model that the route drops stays in the list. When the request fails or no key exists, the extension keeps the stored classifier list. When no stored list exists, the static entries remain.

The extension also fetches `GET /images/models` with the same key. Each answer row becomes an image entry with `type: "image"`. A row with a `text` output modality uses the `openrouter-chat-images` api. All other rows use the `openrouter-images` api. The list gives no price, so a new image entry starts with zero cost. When a static or stored entry has the same id, the live row keeps the cost and the input limits of that entry.

The live image list unions with the static image entries in the pi-ai catalog. A live entry wins on the same id. A static entry that the live list lacks stays in the list. When the request fails or no key exists, the extension keeps the stored image list. When no stored list exists, the static entries remain.

On session start the extension runs a forced refresh of the OpenRouter catalog. The forced refresh fetches the model lists, the decisions list and the images list again. A failed refresh keeps the stored catalog. The offline pass also seeds the classifier list and the image list from the stored models. Stored classifiers and image models then appear before the network answer.

## OpenRouter request tool

`openrouter_request` sends one request to `https://openrouter.ai/api/v1`.

| Parameter | Meaning |
| --- | --- |
| `method` | `GET` or `POST`. |
| `path` | The route after `/api/v1`. |
| `body` | Optional JSON body. A `GET` request has no body. |

The path must stay under `/api/v1`. The tool rejects a path that leaves `/api/v1`.

The tool prints the answer as JSON. An empty answer prints `(empty response body)`. A failed answer prints the status code and the answer text. The tool does not retry.

The key comes from the `openrouter` provider in pi's model registry. When that key is absent, the tool reads `OPENROUTER_API_KEY` from the environment. When that variable is absent, the tool reads `OPENROUTER_API_KEY` from `~/.pi/agent/api.env`. The timeout is 90 seconds.

## Behaviour notes

1. The extension anchors `enabledModels` on each session start. A saved menu change anchors it again.
2. The `:free` suffix applies only when the catalog lists the free variant. The `:online` suffix leaves the model id.

## Uninstall

```sh
pi uninstall git:github.com/DecibillyJoel/pi-openrouter
```

Then remove the `openrouter` key from `~/.pi/agent/settings.json` if you no longer want the settings.

## Development

No build step. The files are plain TypeScript sources that pi loads directly.

Typecheck against the pi types that the dev dependencies install:

```sh
npm install
npm run typecheck
```

Run the tests:

```sh
npm test
```

`npm install` fetches the pi packages that `tsconfig.json` needs to resolve the types.

## License

MIT.
