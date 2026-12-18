import assert from "node:assert/strict";
import { test } from "node:test";
import { classifierEntryFromDecision, classifierModels, fetchDecisionModels, mergeClassifierModels } from "../extensions/openrouter-tools/config.ts";

const row = {
	id: "google/gemini-decision-2",
	name: "Google: Gemini Decision 2",
	architecture: { input_modalities: ["text", "image", "audio"] },
	context_length: 262144,
	pricing: { prompt: "0.0000001", completion: "0" },
};

test("classifierEntryFromDecision builds a callable classifier entry", () => {
	const entry = classifierEntryFromDecision(row) as any;
	assert.equal(entry.api, "typesafe-system-one");
	assert.equal(entry.baseUrl, "https://openrouter.ai/api/v1");
	assert.equal(entry.cost.input, 0.1);
});

test("classifierEntryFromDecision skips a row with no id", () => {
	assert.equal(classifierEntryFromDecision({ name: "No id" }), undefined);
});

test("mergeClassifierModels keeps static entries the live list lacks", () => {
	const staticEntry = { type: "classifier", id: "~typesafe/jev-latest" } as any;
	const live = [{ type: "classifier", id: "google/gemini-decision-2" } as any];
	const merged = mergeClassifierModels([staticEntry], live);
	assert.deepEqual(merged.map((m) => m.id), ["google/gemini-decision-2", "~typesafe/jev-latest"]);
});

const staticJev = { type: "classifier", id: "~typesafe/jev-latest" } as any;
const staticImage = { type: "image", id: "some/image-model" } as any;
const storedGemini = { type: "classifier", id: "google/gemini-decision-2" } as any;
const liveClef = { type: "classifier", id: "cloudflare/clef" } as any;

test("classifierModels puts live entries first and keeps the static entry the live list lacks", () => {
	const result = classifierModels([staticJev, staticImage], [liveClef], []);
	assert.deepEqual(result.map((m) => m.id), ["cloudflare/clef", "~typesafe/jev-latest", "some/image-model"]);
});

test("classifierModels uses stored classifiers when the live list is empty", () => {
	const result = classifierModels([staticJev], [], [storedGemini]);
	assert.deepEqual(result.map((m) => m.id), ["google/gemini-decision-2", "~typesafe/jev-latest"]);
});

test("classifierModels falls back to the static list alone", () => {
	const result = classifierModels([staticJev], [], []);
	assert.deepEqual(result.map((m) => m.id), ["~typesafe/jev-latest"]);
});

test("fetchDecisionModels requests the decisions filter and maps rows", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: any, init: any) => {
		calls.push(String(url));
		assert.equal(init.headers.authorization, "Bearer test-key");
		return new Response(JSON.stringify({ data: [row, { id: "cloudflare/clef", name: "Clef" }] }), { status: 200 });
	}) as typeof fetch;
	try {
		const models = await fetchDecisionModels({ credential: { type: "api_key", key: "test-key" }, signal: new AbortController().signal } as any);
		assert.equal(calls.length, 1);
		assert.match(calls[0], /\/models\?output_modalities=decisions$/);
		assert.deepEqual(models.map((m) => m.id), ["google/gemini-decision-2", "cloudflare/clef"]);
	} finally {
		globalThis.fetch = original;
	}
});

test("fetchDecisionModels returns an empty list when the request fails", async () => {
	const original = globalThis.fetch;
	globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
	try {
		const models = await fetchDecisionModels({ credential: { type: "api_key", key: "k" }, signal: new AbortController().signal } as any);
		assert.deepEqual(models, []);
	} finally {
		globalThis.fetch = original;
	}
});

test("fetchDecisionModels returns an empty list without a key", async () => {
	assert.deepEqual(await fetchDecisionModels({ signal: new AbortController().signal } as any), []);
});
