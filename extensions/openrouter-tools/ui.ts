/**
 * Interactive list widgets and the /openrouter configuration screens.
 */
import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { DynamicBorder } from "@earendil-works/pi-coding-agent";
import {
	Container,
	Input,
	SelectList,
	Spacer,
	Text,
	fuzzyFilter,
	getKeybindings,
	type SelectItem,
	type SelectListTheme,
	type TUI,
} from "@earendil-works/pi-tui";
import {
	BASE_URL,
	DATA_COLLECTION_VALUES,
	DEFAULT_SORT_TOKENS,
	DEFAULT_SPEED_WEIGHT,
	LOCAL_PRESET_PREFIX,
	MAX_PRICE_KEYS,
	METRIC_PERCENTILE_VALUES,
	PERCENTILE_KEYS,
	PROVIDER,
	REQUEST_TIMEOUT_MS,
	ROUTING_FIELDS,
	ROUTING_SUFFIXES,
	SERVICE_TIERS,
	SORT_VALUES,
	formatRoutingFieldValue,
	isValidPresetName,
	normalizeSuffix,
	parseLocalSort,
	parseRoutingFieldValue,
	stripRoutingSuffixes,
	type LocalPreset,
	type ModelRoutingConfig,
	type RoutingField,
	type RoutingValue,
	type ServiceTier,
} from "./config.js";
import { requestJson } from "./http.js";

export interface ListRow {
	value: string;
	label: string;
	detail?: string;
}

const LIST_VISIBLE_ROWS = 12;
export const CUSTOM_VALUE = "__custom_value__";
const CUSTOM_PROVIDER_VALUE = "__custom_provider__";

function selectListTheme(theme: Theme): SelectListTheme {
	return {
		selectedPrefix: (text) => theme.fg("accent", text),
		selectedText: (text) => theme.fg("accent", text),
		description: (text) => theme.fg("muted", text),
		scrollInfo: (text) => theme.fg("muted", text),
		noMatch: (text) => theme.fg("warning", text),
	};
}

class FuzzySelectList extends SelectList {
	setFilter(filter: string): void {
		const self = this as unknown as {
			items: SelectItem[];
			filteredItems: SelectItem[];
			selectedIndex: number;
		};
		const trimmed = filter.trim();
		const text = (item: SelectItem, withDetail: boolean) =>
			`${item.value} ${item.label}${withDetail ? ` ${item.description ?? ""}` : ""}`;
		if (!trimmed) {
			self.filteredItems = [...self.items];
		} else {
			const primary = fuzzyFilter(self.items, trimmed, (item) => text(item, false));
			self.filteredItems = primary.length > 0
				? primary
				: fuzzyFilter(self.items, trimmed, (item) => text(item, true));
		}
		self.selectedIndex = 0;
	}
}

class SearchableListComponent extends Container {
	capturesViewportInput = true;
	private listTui: TUI;
	private list: FuzzySelectList;
	private searchInput: Input;
	private listFocused = false;

	constructor(
		tui: TUI,
		theme: Theme,
		title: string,
		rows: ListRow[],
		done: (value: string | undefined) => void,
		footer = "type to search · ↑↓ navigate · enter select · esc cancel",
	) {
		super();
		this.listTui = tui;
		this.searchInput = new Input({ placeholder: "Type to search…" });
		this.list = new FuzzySelectList(
			rows.map((row) => ({ value: row.value, label: row.label, description: row.detail })),
			LIST_VISIBLE_ROWS,
			selectListTheme(theme),
			{ minPrimaryColumnWidth: 24, maxPrimaryColumnWidth: 72 },
		);
		this.list.onSelect = (item) => done(item.value);
		this.list.onCancel = () => done(undefined);

		this.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
		this.addChild(new Text(theme.fg("accent", theme.bold(title)), 0, 0));
		this.addChild(new Spacer(1));
		this.addChild(this.searchInput);
		this.addChild(new Spacer(1));
		this.addChild(this.list);
		this.addChild(new Spacer(1));
		this.addChild(new Text(theme.fg("dim", `  ${footer}`), 0, 0));
		this.addChild(new DynamicBorder((text) => theme.fg("accent", text)));
		this.list.setFilter("");
	}

	get focused(): boolean {
		return this.listFocused;
	}

	set focused(value: boolean) {
		this.listFocused = value;
		this.searchInput.focused = value;
	}

	handleInput(keyData: string): void {
		const keybindings = getKeybindings();
		const navigation =
			keybindings.matches(keyData, "tui.select.up") ||
			keybindings.matches(keyData, "tui.select.down") ||
			keybindings.matches(keyData, "tui.select.pageUp") ||
			keybindings.matches(keyData, "tui.select.pageDown") ||
			keybindings.matches(keyData, "tui.select.confirm") ||
			keybindings.matches(keyData, "tui.select.cancel");
		if (navigation) {
			this.list.handleInput(keyData);
		} else {
			this.searchInput.handleInput(keyData);
			this.list.setFilter(this.searchInput.getValue());
		}
		this.listTui.requestRender();
	}
}

/** Run the bounded searchable list and return the chosen value, or undefined. */
export async function searchableList(
	ctx: ExtensionCommandContext,
	title: string,
	rows: readonly ListRow[],
	footer?: string,
): Promise<string | undefined> {
	if (ctx.mode !== "tui") {
		const options = rows.map((row) => row.label);
		const picked = await ctx.ui.select(title, options);
		if (picked === undefined) return undefined;
		const index = options.indexOf(picked);
		return index < 0 ? picked : rows[index].value;
	}
	return ctx.ui.custom<string | undefined>(
		(tui, theme, _keybindings, done) =>
			new SearchableListComponent(tui, theme, title, rows as ListRow[], done, footer),
	);
}

/** Plain rows for literal option values. */
export function valueRows(values: readonly string[]): ListRow[] {
	return values.map((value) => ({ value, label: value }));
}

/** Show the canonical model picker and return the selected model ID. */
export async function selectCanonicalModel(
	ctx: ExtensionCommandContext,
	title: string,
): Promise<string | undefined> {
	const ids = new Set<string>();
	for (const model of ctx.modelRegistry.getModelsOfType("chat", PROVIDER)) {
		if (model.id.startsWith("@preset/") || model.id.startsWith(LOCAL_PRESET_PREFIX)) continue;
		ids.add(stripRoutingSuffixes(model.id));
	}
	const rows: ListRow[] = [...ids].sort().map((id) => ({ value: id, label: id }));
	if (rows.length === 0) rows.push({ value: CUSTOM_VALUE, label: "Custom ID…", detail: "enter a model ID manually" });
	const picked = await searchableList(ctx, title, rows);
	if (picked === undefined) return undefined;
	if (picked === CUSTOM_VALUE) {
		const entered = await ctx.ui.input("Model ID");
		return entered?.trim() ? stripRoutingSuffixes(entered.trim()) : undefined;
	}
	return picked;
}

function endpointRows(payload: unknown): ListRow[] {
	if (typeof payload !== "object" || payload === null) return [];
	const data = (payload as { data?: unknown }).data;
	if (typeof data !== "object" || data === null) return [];
	const endpoints = (data as { endpoints?: unknown }).endpoints;
	if (!Array.isArray(endpoints)) return [];
	const byTag = new Map<string, string>();
	for (const endpoint of endpoints) {
		if (typeof endpoint !== "object" || endpoint === null) continue;
		const record = endpoint as { tag?: unknown; provider_name?: unknown };
		const tag = typeof record.tag === "string" ? record.tag.trim() : "";
		if (!tag || byTag.has(tag)) continue;
		byTag.set(tag, typeof record.provider_name === "string" ? record.provider_name : tag);
	}
	return [...byTag].map(([tag, provider]) => ({ value: tag, label: tag, detail: provider }));
}

/** List the provider endpoint tags that a model offers. */
export async function providerRows(
	ctx: ExtensionCommandContext,
	canonicalId: string,
): Promise<ListRow[]> {
	const custom: ListRow = { value: CUSTOM_PROVIDER_VALUE, label: "Custom provider slug…", detail: "type a provider slug manually" };
	const bare = canonicalId.startsWith(`${PROVIDER}/`) ? canonicalId.slice(PROVIDER.length + 1) : canonicalId;
	const id = stripRoutingSuffixes(bare);
	try {
		const key = await ctx.modelRegistry.getApiKeyForProvider(PROVIDER);
		const payload = await requestJson("GET", `/models/${id}/endpoints`, {
			baseUrl: BASE_URL,
			timeoutMs: REQUEST_TIMEOUT_MS,
			key,
		});
		const rows = endpointRows(payload);
		if (rows.length === 0) throw new Error(`no endpoints for ${id}`);
		return [...rows, custom];
	} catch (error) {
		ctx.ui.notify(`OpenRouter did not list providers for ${id}: ${error instanceof Error ? error.message : String(error)}`, "warning");
		return [custom];
	}
}

/** Pick one value for a key, or return undefined to cancel. */
async function pickValue(
	ctx: ExtensionCommandContext,
	key: string,
	rows: readonly ListRow[],
	title: string,
): Promise<string | undefined> {
	const picked = await searchableList(ctx, `${title} for ${key}`, rows);
	if (picked === undefined) return undefined;
	if (picked === CUSTOM_VALUE || picked === CUSTOM_PROVIDER_VALUE) {
		const entered = await ctx.ui.input("Value", "");
		if (entered === undefined) return undefined;
		return entered.trim() ? entered.trim() : undefined;
	}
	return picked;
}

function configMapKey(map: Record<string, unknown>, modelId: string): string {
	const bare = modelId.startsWith(`${PROVIDER}/`) ? modelId.slice(PROVIDER.length + 1) : modelId;
	const stripped = stripRoutingSuffixes(bare);
	for (const variant of [stripped, `${PROVIDER}/${stripped}`]) {
		if (variant in map) return variant;
	}
	return modelId.startsWith(`${PROVIDER}/`) ? modelId : `${PROVIDER}/${modelId}`;
}

/**
 * Edit a model-to-value map. The editor lists entries and offers Add, Edit,
 * Remove, and Back. An empty picked value removes the entry. A blank custom
 * value does not save.
 */
export async function editStringMap(
	ctx: ExtensionCommandContext,
	title: string,
	entries: Record<string, string>,
	valueRowFactory: (key: string) => Promise<ListRow[]> | ListRow[],
): Promise<Record<string, string>> {
	const map: Record<string, string> = { ...entries };
	const addValue = "__list_add__";
	const backValue = "__list_done__";
	while (true) {
		const rows: ListRow[] = [
			...Object.entries(map).map(([key, value]) => ({
				value: key,
				label: `${key} = ${value}`,
				detail: "select to edit or remove",
			})),
			{ value: addValue, label: "Add…", detail: "pick a model and a value" },
			{ value: backValue, label: "Back", detail: "close this list" },
		];
		const choice = await searchableList(ctx, title, rows);
		if (choice === undefined || choice === backValue) return map;
		if (choice === addValue) {
			const modelId = await selectCanonicalModel(ctx, "Select OpenRouter model");
			if (!modelId) continue;
			const key = configMapKey(map, modelId);
			const rowsForKey = await valueRowFactory(key);
			const value = await pickValue(ctx, key, rowsForKey, title);
			if (value === undefined) continue;
			if (value === "") delete map[key];
			else map[key] = value;
			continue;
		}
		const action = await ctx.ui.select(`${choice} (${map[choice]})`, ["Edit", "Remove", "Back"]);
		if (action === undefined || action === "Back") continue;
		if (action === "Remove") {
			delete map[choice];
			continue;
		}
		const rowsForKey = await valueRowFactory(choice);
		const value = await pickValue(ctx, choice, rowsForKey, "Edit value");
		if (value === undefined) continue;
		if (value === "") delete map[choice];
		else map[choice] = value;
	}
}

/** Describe one routing entry for a map row. */
export function describeRoutingEntry(entry: ModelRoutingConfig): string {
	const parts = Object.entries(entry).map(([field, value]) =>
		`${field}=${value === null ? "null" : formatRoutingFieldValue(field as RoutingField, value as RoutingValue)}`,
	);
	return parts.length > 0 ? parts.join(", ") : "(none)";
}

type FieldEditResult = { action: "set"; value: RoutingValue | null } | { action: "delete" } | { action: "cancel" };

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
	escapeSaves = false,
): Promise<FieldEditResult> {
	const initialValues = initial ?? {};
	const draft: Record<string, number> = { ...initialValues };
	while (true) {
		const rows: ListRow[] = keys.map((key) => ({
			value: key,
			label: `${key}: ${draft[key] === undefined ? "(unset)" : String(draft[key])}`,
		}));
		rows.push({ value: "__map_unset__", label: "Unset field" });
		if (allowNull) rows.push({ value: "__map_null__", label: "Removed (null)" });
		rows.push({ value: "__map_back__", label: "Back" });
		const choice = await searchableList(ctx, field, rows);
		if (choice === undefined && !escapeSaves) return { action: "cancel" };
		if (choice === "__map_back__" || choice === undefined) {
			const draftKeys = Object.keys(draft);
			const initialKeys = Object.keys(initialValues);
			const unchanged =
				draftKeys.length === initialKeys.length &&
				draftKeys.every((key) => draft[key] === initialValues[key]);
			if (unchanged) return { action: "cancel" };
			return draftKeys.length > 0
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
	escapeSaves = false,
): Promise<FieldEditResult> {
	const initial = current ?? [];
	const draft = [...initial];
	while (true) {
		const rows: ListRow[] = draft.map((item, index) => ({ value: `item:${index}`, label: item }));
		rows.push({ value: "__list_add__", label: "Add…" });
		rows.push({ value: "__list_remove__", label: "Remove…" });
		rows.push({ value: "__list_unset__", label: "Unset field" });
		if (allowNull) rows.push({ value: "__list_null__", label: "Removed (null)" });
		rows.push({ value: "__list_back__", label: "Back" });
		const choice = await searchableList(ctx, field, rows);
		if (choice === undefined && !escapeSaves) return { action: "cancel" };
		if (choice === "__list_back__" || choice === undefined) {
			const unchanged = draft.length === initial.length && draft.every((item, index) => item === initial[index]);
			if (unchanged) return { action: "cancel" };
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
	escapeSaves = false,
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
		return editNumberMapField(ctx, field, PERCENTILE_KEYS, numberMap(current, PERCENTILE_KEYS), allowNull, escapeSaves);
	}
}

const LIST_FIELDS = new Set<RoutingField>(["order", "only", "ignore", "quantizations"]);

async function editSortField(
	ctx: ExtensionCommandContext,
	current: RoutingValue | null | undefined,
	allowNull: boolean,
): Promise<FieldEditResult> {
	const options = [...SORT_VALUES, "Unset", ...(allowNull ? ["Removed (null)"] : [])];
	const choice = await ctx.ui.select("sort", options);
	if (choice === undefined) return { action: "cancel" };
	if (choice === "Unset") return { action: "delete" };
	if (choice === "Removed (null)") return { action: "set", value: null };
	if (choice === "speed" || choice === "efficiency" || choice === "speedy-efficiency") {
		const currentLocal = parseLocalSort(typeof current === "string" ? current : undefined);
		const defaultTokens = currentLocal?.tokens ?? DEFAULT_SORT_TOKENS;
		const input = await ctx.ui.input(
			`tokens per message (default ${defaultTokens})`,
			String(defaultTokens),
		);
		if (input === undefined) return { action: "cancel" };
		const trimmed = input.trim();
		const tokens = trimmed === "" ? DEFAULT_SORT_TOKENS : Number(trimmed);
		if (!Number.isSafeInteger(tokens) || tokens <= 0) {
			ctx.ui.notify("sort: invalid tokens per message", "warning");
			return { action: "cancel" };
		}
		if (choice !== "speedy-efficiency") return { action: "set", value: `${choice}:${tokens}` };
		const defaultWeight = currentLocal?.speedWeight ?? DEFAULT_SPEED_WEIGHT;
		const weightInput = await ctx.ui.input(
			`speed weight 0 to 1 (default ${defaultWeight})`,
			String(defaultWeight),
		);
		if (weightInput === undefined) return { action: "cancel" };
		const weightTrimmed = weightInput.trim();
		const speedWeight = weightTrimmed === "" ? DEFAULT_SPEED_WEIGHT : Number(weightTrimmed);
		if (!Number.isFinite(speedWeight) || speedWeight < 0 || speedWeight > 1) {
			ctx.ui.notify("sort: invalid speed weight", "warning");
			return { action: "cancel" };
		}
		return { action: "set", value: `${choice}:${tokens}:${speedWeight}` };
	}
	const parsed = parseRoutingFieldValue("sort", choice);
	if (parsed === undefined) {
		ctx.ui.notify("sort: invalid value", "warning");
		return { action: "cancel" };
	}
	return { action: "set", value: parsed };
}

async function editRoutingField(
	ctx: ExtensionCommandContext,
	field: RoutingField,
	current: RoutingValue | null | undefined,
	allowNull: boolean,
	escapeSaves = false,
): Promise<FieldEditResult> {
	if (BOOLEAN_FIELDS.has(field)) return editChoiceField(ctx, field, ["true", "false"], allowNull);
	if (field === "data_collection") return editChoiceField(ctx, field, DATA_COLLECTION_VALUES, allowNull);
	if (field === "metric_percentile") return editChoiceField(ctx, field, METRIC_PERCENTILE_VALUES, allowNull);
	if (field === "sort") return editSortField(ctx, current, allowNull);
	if (field === "max_price") {
		return editNumberMapField(ctx, field, MAX_PRICE_KEYS, numberMap(current, MAX_PRICE_KEYS), allowNull, escapeSaves);
	}
	if (LIST_FIELDS.has(field)) {
		return editListField(ctx, field, Array.isArray(current) ? current : undefined, allowNull, escapeSaves);
	}
	if (field === "preferred_min_throughput" || field === "preferred_max_latency") {
		return editLimitField(ctx, field, current, allowNull, escapeSaves);
	}
	return { action: "cancel" };
}

/** Edit one routing object field by field. */
export async function editRouting(
	ctx: ExtensionCommandContext,
	title: string,
	entry: ModelRoutingConfig,
	allowNull: boolean,
	escapeSaves = false,
): Promise<ModelRoutingConfig | undefined> {
	const next: Record<string, RoutingValue | null> = { ...entry };
	const backValue = "__routing_done__";
	while (true) {
		const rows: ListRow[] = [
			...ROUTING_FIELDS.map((field) => {
				const value = next[field];
				const text =
					value === undefined
						? "(unset)"
						: value === null
							? "(removed)"
							: formatRoutingFieldValue(field, value);
				return { value: field, label: `${field}: ${text}` };
			}),
			{ value: backValue, label: "Back", detail: "close this list" },
		];
		const choice = await searchableList(ctx, title, rows);
		if (choice === undefined && !escapeSaves) return undefined;
		if (choice === backValue || choice === undefined) return next as ModelRoutingConfig;
		const field = choice as RoutingField;
		const result = await editRoutingField(ctx, field, next[field], allowNull, escapeSaves);
		if (result.action === "cancel") continue;
		if (result.action === "delete") delete next[field];
		else next[field] = result.value;
	}
}

/** Edit a per-model routing map. */
export async function editRoutingMap(
	ctx: ExtensionCommandContext,
	title: string,
	entries: Record<string, ModelRoutingConfig>,
): Promise<Record<string, ModelRoutingConfig>> {
	const map: Record<string, ModelRoutingConfig> = { ...entries };
	const addValue = "__routing_add__";
	const backValue = "__routing_done__";
	while (true) {
		const rows: ListRow[] = [
			...Object.entries(map).map(([key, entry]) => ({
				value: key,
				label: key,
				detail: describeRoutingEntry(entry),
			})),
			{ value: addValue, label: "Add…", detail: "pick a model and set routing fields" },
			{ value: backValue, label: "Back", detail: "close this list" },
		];
		const choice = await searchableList(ctx, title, rows);
		if (choice === undefined || choice === backValue) return map;
		if (choice === addValue) {
			const modelId = await selectCanonicalModel(ctx, "Select OpenRouter model");
			if (!modelId) continue;
			const key = configMapKey(map, modelId);
			const routing = await editRouting(ctx, title, map[key] ?? {}, true);
			if (routing === undefined || Object.keys(routing).length === 0) continue;
			map[key] = routing;
			continue;
		}
		const action = await ctx.ui.select(choice, ["Edit", "Remove", "Back"]);
		if (action === undefined || action === "Back") continue;
		if (action === "Remove") {
			delete map[choice];
			continue;
		}
		const routing = await editRouting(ctx, title, map[choice] ?? {}, true);
		if (routing === undefined) continue;
		if (Object.keys(routing).length === 0) delete map[choice];
		else map[choice] = routing;
	}
}

/** Return a one-line summary of a local preset. */
export function describeLocalPreset(preset: LocalPreset): string {
	const parts = [preset.model];
	if (preset.suffix) parts.push(`suffix=${preset.suffix}`);
	if (preset.serviceTier) parts.push(`tier=${preset.serviceTier}`);
	const routing = describeRoutingEntry(preset.routing ?? {});
	if (routing !== "(none)") parts.push(routing);
	if (preset.strictTools !== undefined) parts.push(`strictTools=${preset.strictTools}`);
	return parts.join(", ");
}

/** Rows for one strict tool value. An empty value defers to the global setting. */
export function strictRows(): ListRow[] {
	return [
		{ value: "", label: "(global default)" },
		{ value: "false", label: "false" },
		{ value: "true", label: "true" },
	];
}

function presetSuffixRows(): ListRow[] {
	return [
		{ value: "", label: "(global default)" },
		...ROUTING_SUFFIXES.map((value) => ({ value, label: value })),
		{ value: ":free", label: ":free" },
	];
}

function presetTierRows(): ListRow[] {
	return [
		{ value: "", label: "(global default)" },
		...SERVICE_TIERS.map((tier) => ({ value: tier, label: tier })),
	];
}

/** Edit one local preset. Return undefined when the user cancels. */
export async function editLocalPreset(
	ctx: ExtensionCommandContext,
	title: string,
	name: string,
	preset: LocalPreset,
): Promise<LocalPreset | undefined> {
	const current: LocalPreset = { ...preset };
	const backValue = "__preset_done__";
	while (true) {
		const rows: ListRow[] = [
			{ value: "model", label: `Model: ${current.model}` },
			{ value: "suffix", label: `Suffix: ${current.suffix ?? "(global default)"}` },
			{ value: "tier", label: `Service tier: ${current.serviceTier ?? "(global default)"}` },
			{
				value: "strict",
				label: `Strict tools: ${current.strictTools === undefined ? "(global default)" : String(current.strictTools)}`,
			},
			{ value: "routing", label: `Routing fields: ${describeRoutingEntry(current.routing ?? {})}` },
			{ value: backValue, label: "Back", detail: "close this preset" },
		];
		const choice = await searchableList(ctx, `${title}: ${name}`, rows);
		if (choice === undefined || choice === backValue) return current;
		if (choice === "model") {
			const next = await selectCanonicalModel(ctx, "Select target model");
			if (next) current.model = next;
			continue;
		}
		if (choice === "suffix") {
			const picked = await searchableList(ctx, "Suffix", presetSuffixRows());
			if (picked === undefined) continue;
			if (picked === "") delete current.suffix;
			else {
				const suffix = normalizeSuffix(picked);
				if (suffix) current.suffix = suffix;
			}
			continue;
		}
		if (choice === "tier") {
			const picked = await searchableList(ctx, "Service tier", presetTierRows());
			if (picked === undefined) continue;
			if (picked === "") delete current.serviceTier;
			else current.serviceTier = picked as ServiceTier;
			continue;
		}
		if (choice === "strict") {
			const picked = await searchableList(ctx, "Strict tools", strictRows());
			if (picked === undefined) continue;
			if (picked === "") delete current.strictTools;
			else current.strictTools = picked === "true";
			continue;
		}
		if (choice === "routing") {
			const edited = await editRouting(ctx, `Routing fields: ${name}`, current.routing ?? {}, true, true);
			if (edited === undefined) continue;
			if (Object.keys(edited).length > 0) current.routing = edited;
			else delete current.routing;
			continue;
		}
	}
}

/** Add, edit, or remove local presets. */
export async function editLocalPresets(
	ctx: ExtensionCommandContext,
	title: string,
	entries: Record<string, LocalPreset>,
): Promise<Record<string, LocalPreset>> {
	const map: Record<string, LocalPreset> = { ...entries };
	const addValue = "__preset_add__";
	const backValue = "__preset_done__";
	while (true) {
		const rows: ListRow[] = [
			...Object.entries(map).map(([name, preset]) => ({
				value: name,
				label: name,
				detail: describeLocalPreset(preset),
			})),
			{ value: addValue, label: "Add…", detail: "create a new local preset" },
			{ value: backValue, label: "Back", detail: "close this list" },
		];
		const choice = await searchableList(ctx, title, rows);
		if (choice === undefined || choice === backValue) return map;
		if (choice === addValue) {
			const entered = await ctx.ui.input("Preset name");
			if (entered === undefined) continue;
			const name = entered.trim();
			if (!isValidPresetName(name)) {
				ctx.ui.notify("A preset name must be non-empty and must not contain whitespace or a slash.", "warning");
				continue;
			}
			if (map[name]) {
				ctx.ui.notify(`Preset ${name} already exists.`, "warning");
				continue;
			}
			const modelId = await selectCanonicalModel(ctx, "Select target model");
			if (!modelId) continue;
			const edited = await editLocalPreset(ctx, title, name, { model: modelId });
			if (!edited) continue;
			map[name] = edited;
			continue;
		}
		const action = await ctx.ui.select(choice, ["Edit", "Remove", "Back"]);
		if (action === undefined || action === "Back") continue;
		if (action === "Remove") {
			delete map[choice];
			continue;
		}
		const edited = await editLocalPreset(ctx, title, choice, map[choice]);
		if (edited) map[choice] = edited;
	}
}
