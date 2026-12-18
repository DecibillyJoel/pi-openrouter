import assert from "node:assert/strict";
import { test } from "node:test";

const { requestJson } = await import("../extensions/openrouter-tools/http.ts");

const options = {
	baseUrl: "https://openrouter.ai/api/v1",
	timeoutMs: 1000,
	key: "test-key",
};

test("requestJson sends a route under /api/v1 with the key", async () => {
	const calls: Array<{ url: string; auth: string | null }> = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: unknown, init: unknown) => {
		const request = init as { headers: Record<string, string> };
		calls.push({ url: String(url), auth: request.headers.authorization });
		return new Response(JSON.stringify({ data: [] }), { status: 200 });
	}) as typeof fetch;
	try {
		const result = await requestJson<{ data: unknown[] }>("GET", "models", options);
		assert.deepEqual(result, { data: [] });
		assert.deepEqual(calls, [{ url: "https://openrouter.ai/api/v1/models", auth: "Bearer test-key" }]);
	} finally {
		globalThis.fetch = original;
	}
});

test("requestJson rejects a path that escapes /api/v1", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: unknown) => {
		calls.push(String(url));
		return new Response("{}", { status: 200 });
	}) as typeof fetch;
	try {
		for (const path of [
			"../admin",
			"/../../admin",
			"models/../../other",
			"%2e%2e/admin",
			"..%2fadmin",
			"%2e%2e%2fadmin",
			"%23%2f..%2f..%2fadmin",
			"%3f%2f..%2f..%2fadmin",
			"%252e%252e%252fadmin",
		]) {
			await assert.rejects(requestJson("GET", path, options), /must stay under/);
		}
		assert.deepEqual(calls, []);
	} finally {
		globalThis.fetch = original;
	}
});

test("requestJson rejects an encoded root-relative path that shifts the origin", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: unknown) => {
		calls.push(String(url));
		return new Response("{}", { status: 200 });
	}) as typeof fetch;
	try {
		const root = { ...options, baseUrl: "https://openrouter.ai" };
		for (const path of ["%2fevil.com/admin", "%2f%2fevil.com/admin"]) {
			await assert.rejects(requestJson("GET", path, root), /must stay under/);
		}
		assert.deepEqual(calls, []);
	} finally {
		globalThis.fetch = original;
	}
});

test("requestJson drops a query string from the base URL", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: unknown) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ data: [] }), { status: 200 });
	}) as typeof fetch;
	try {
		const custom = { ...options, baseUrl: "https://proxy.example.com/api/v1?token=old" };
		const result = await requestJson<{ data: unknown[] }>("GET", "models", custom);
		assert.deepEqual(result, { data: [] });
		assert.deepEqual(calls, ["https://proxy.example.com/api/v1/models"]);
	} finally {
		globalThis.fetch = original;
	}
});

test("requestJson keeps routes under a custom base URL prefix", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: unknown) => {
		calls.push(String(url));
		return new Response(JSON.stringify({ data: [] }), { status: 200 });
	}) as typeof fetch;
	try {
		const custom = { ...options, baseUrl: "https://proxy.example.com/v1" };
		const result = await requestJson<{ data: unknown[] }>("GET", "models", custom);
		assert.deepEqual(result, { data: [] });
		await assert.rejects(requestJson("GET", "../admin", custom), /must stay under/);
		assert.deepEqual(calls, ["https://proxy.example.com/v1/models"]);
	} finally {
		globalThis.fetch = original;
	}
});
