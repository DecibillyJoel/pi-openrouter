/**
 * Repair request output limits when a session holds stale model metadata.
 * The limits mirror the context-window clamp in pi-ai.
 */
export interface ModelTokenLimits {
	contextWindow?: number;
	maxTokens?: number;
}

const CHARS_PER_TOKEN = 3.5;
const ESTIMATED_IMAGE_CHARS = 4800;
const CONTEXT_SAFETY_TOKENS = 4096;
const CONTEXT_SAFETY_RATIO = 0.15;
const MIN_OUTPUT_WITH_RATIO_MARGIN = 32768;

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function positiveNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

function contentChars(content: unknown): number {
	if (typeof content === "string") return content.length;
	if (!Array.isArray(content)) return 0;
	let chars = 0;
	for (const raw of content) {
		if (typeof raw === "string") {
			chars += raw.length;
			continue;
		}
		const part = asRecord(raw);
		if (!part) continue;
		if (part.type === "text" && typeof part.text === "string") {
			chars += part.text.length;
		} else if (part.type === "thinking" && typeof part.thinking === "string") {
			chars += part.thinking.length;
		} else if (part.type === "image_url" || part.type === "image" || part.type === "input_audio" || part.type === "audio") {
			chars += ESTIMATED_IMAGE_CHARS;
		} else {
			const encoded = JSON.stringify(part)?.length ?? 0;
			chars += Math.min(encoded, ESTIMATED_IMAGE_CHARS);
		}
	}
	return chars;
}

function toolCallChars(raw: unknown): number {
	const call = asRecord(raw);
	if (!call) return 0;
	const fn = asRecord(call.function);
	if (!fn) return 0;
	let chars = typeof fn.name === "string" ? fn.name.length : 0;
	if (typeof fn.arguments === "string") chars += fn.arguments.length;
	else if (fn.arguments !== undefined) chars += JSON.stringify(fn.arguments)?.length ?? 0;
	return chars;
}

/** Estimate the input token count for an OpenAI-completions payload. */
export function estimatePayloadInputTokens(payload: Record<string, unknown>): number {
	let chars = 0;
	const messages = payload.messages;
	if (Array.isArray(messages)) {
		for (const raw of messages) {
			const message = asRecord(raw);
			if (!message) continue;
			chars += contentChars(message.content);
			if (typeof message.reasoning_content === "string") chars += message.reasoning_content.length;
			if (typeof message.reasoning === "string") chars += message.reasoning.length;
			if (Array.isArray(message.tool_calls)) {
				for (const call of message.tool_calls) chars += toolCallChars(call);
			}
			if (message.function_call !== undefined) chars += toolCallChars({ function: message.function_call });
		}
	}
	if (payload.tools !== undefined) {
		chars += JSON.stringify(payload.tools)?.length ?? 0;
	}
	return Math.ceil(chars / CHARS_PER_TOKEN);
}

/** Fit the model output limit into its context window, as pi-ai does. */
export function clampOutputTokens(limits: ModelTokenLimits, inputTokens: number): number | undefined {
	const maxTokens = positiveNumber(limits.maxTokens);
	if (maxTokens === undefined) return undefined;
	const contextWindow = positiveNumber(limits.contextWindow);
	if (contextWindow === undefined) return maxTokens;
	const margin = Math.max(CONTEXT_SAFETY_TOKENS, Math.ceil(inputTokens * CONTEXT_SAFETY_RATIO));
	let room = contextWindow - inputTokens - margin;
	if (room < MIN_OUTPUT_WITH_RATIO_MARGIN) {
		room = Math.min(MIN_OUTPUT_WITH_RATIO_MARGIN, contextWindow - inputTokens - CONTEXT_SAFETY_TOKENS);
	}
	return Math.min(maxTokens, Math.max(1, room));
}

/**
 * Return the corrected output limit when the payload cap came from stale model metadata.
 * A cap that does not match the stale model limit is an explicit cap and stays unchanged.
 */
export function correctedOutputLimit(
	payload: Record<string, unknown>,
	stale: ModelTokenLimits,
	fresh: ModelTokenLimits,
): { key: string; value: number } | undefined {
	const key = Object.hasOwn(payload, "max_completion_tokens")
		? "max_completion_tokens"
		: Object.hasOwn(payload, "max_tokens")
			? "max_tokens"
			: undefined;
	if (!key) return undefined;
	const current = positiveNumber(payload[key]);
	if (current === undefined) return undefined;
	const inputTokens = estimatePayloadInputTokens(payload);
	const staleCap = clampOutputTokens(stale, inputTokens);
	if (staleCap === undefined || current !== staleCap) return undefined;
	const freshCap = clampOutputTokens(fresh, inputTokens);
	if (freshCap === undefined || freshCap === current) return undefined;
	return { key, value: freshCap };
}
