/** Custom session entry that stores the rotated sticky generation and route. */
export const StickyEntryType = "pi-openrouter-sticky";

/** Maximum session_id length OpenRouter accepts. */
export const STICKY_KEY_MAX_LENGTH = 256;

/** One provider pin selected by /reroute or automatic reroute. */
export interface StickyRoute {
	slug: string;
	model: string;
	provider?: string;
	preset?: string;
	tier?: string;
}

export interface StickyState {
	generation: number;
	route?: StickyRoute;
}

/** Return the sticky key for one generation. Generation 0 keeps the session id. */
export function stickyKey(sessionId: string, generation: number): string {
	if (!Number.isInteger(generation) || generation <= 0) return sessionId;
	const suffix = `-u${generation}`;
	const base = sessionId.slice(0, Math.max(0, STICKY_KEY_MAX_LENGTH - suffix.length));
	return `${base}${suffix}`;
}

export interface StickyEntryLike {
	type?: string;
	customType?: string;
	data?: unknown;
}

function readRoute(data: unknown): StickyRoute | undefined {
	if (typeof data !== "object" || data === null) return undefined;
	const raw = (data as { route?: unknown }).route;
	if (typeof raw !== "object" || raw === null) return undefined;
	const slug = (raw as { slug?: unknown }).slug;
	const model = (raw as { model?: unknown }).model;
	const provider = (raw as { provider?: unknown }).provider;
	const preset = (raw as { preset?: unknown }).preset;
	const tier = (raw as { tier?: unknown }).tier;
	if (typeof slug !== "string" || !slug.trim()) return undefined;
	if (typeof model !== "string" || !model.trim()) return undefined;
	return {
		slug: slug.trim(),
		model: model.trim(),
		...(typeof provider === "string" && provider.trim() ? { provider: provider.trim() } : {}),
		...(typeof preset === "string" && preset.trim() ? { preset: preset.trim() } : {}),
		...(typeof tier === "string" && tier.trim() ? { tier: tier.trim() } : {}),
	};
}

/** Return the newest valid sticky state on the branch. */
export function readStickyState(entries: readonly StickyEntryLike[]): StickyState {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== StickyEntryType) continue;
		const data = entry.data as { generation?: unknown; route?: unknown } | undefined;
		const generation = data?.generation;
		if (typeof generation !== "number" || !Number.isInteger(generation) || generation <= 0) continue;
		const route = readRoute(data);
		return route ? { generation, route } : { generation };
	}
	return { generation: 0 };
}

/** Return the newest valid sticky generation on the branch, or 0 when none exists. */
export function readStickyGeneration(entries: readonly StickyEntryLike[]): number {
	return readStickyState(entries).generation;
}

/** Replace an existing x-session-id header, or add it when allowAdd is true. */
export function applyStickyHeader(
	headers: Record<string, string | null>,
	key: string,
	allowAdd: boolean,
): boolean {
	const name = Object.keys(headers).find((header) => header.toLowerCase() === "x-session-id");
	if (name) {
		headers[name] = key;
		return true;
	}
	if (!allowAdd) return false;
	headers["x-session-id"] = key;
	return true;
}

/** Return the pinned endpoint slug when the payload model matches the route. */
export function routeSlugForPayload(route: StickyRoute | undefined, payloadModel: string): string | undefined {
	if (!route) return undefined;
	const routeModel = route.model.replace(/^openrouter\//, "");
	const payload = payloadModel.replace(/^openrouter\//, "").replace(/:(nitro|floor|exacto|online)$/i, "");
	if (payload === routeModel) return route.slug;
	if (!routeModel.endsWith(":free") && payload === `${routeModel}:free`) return route.slug;
	return undefined;
}

const NO_ALLOWED_PROVIDERS_PATTERN = /(?:No allowed providers are available|provider\.only preference permits only)/i;

/** True when an assistant error is OpenRouter's no-allowed-providers rejection. */
export function isNoAllowedProvidersError(message: unknown): boolean {
	return typeof message === "string" && NO_ALLOWED_PROVIDERS_PATTERN.test(message);
}
