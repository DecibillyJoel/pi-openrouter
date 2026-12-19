/** Custom session entry that stores the rotated sticky generation. */
export const StickyEntryType = "pi-openrouter-sticky";

/** Maximum session_id length OpenRouter accepts. */
export const STICKY_KEY_MAX_LENGTH = 256;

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

/** Return the newest valid sticky generation on the branch, or 0 when none exists. */
export function readStickyGeneration(entries: readonly StickyEntryLike[]): number {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type !== "custom" || entry.customType !== StickyEntryType) continue;
		const generation = (entry.data as { generation?: unknown } | undefined)?.generation;
		if (typeof generation === "number" && Number.isInteger(generation) && generation > 0) return generation;
	}
	return 0;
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
