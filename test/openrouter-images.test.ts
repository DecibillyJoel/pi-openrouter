import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier.startsWith(".") && specifier.endsWith(".js")) {
			try {
				return nextResolve(specifier, context);
			} catch {
				return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
			}
		}
		return nextResolve(specifier, context);
	},
});

const dir = mkdtempSync(join(tmpdir(), "pi-openrouter-images-"));
process.env.PI_CODING_AGENT_DIR = dir;

after(() => {
	rmSync(dir, { recursive: true, force: true });
});

const { imageEntryFromImage, mergeImageModels, fetchImageModels } = await import(
	"../extensions/openrouter-tools/config.ts"
);
const { createOpenRouterProvider } = await import("../extensions/openrouter-tools/catalog.ts");

function jsonResponse(body: unknown): Response {
	return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

const imageRow = {
	id: "vendor/plain-image",
	name: "Vendor: Plain Image",
	architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] },
};

const chatImageRow = {
	id: "vendor/chat-image",
	name: "Vendor: Chat Image",
	architecture: { input_modalities: ["text", "image"], output_modalities: ["image", "text"] },
};

test("imageEntryFromImage maps an image-only row to the openrouter-images api", () => {
	const entry = imageEntryFromImage(imageRow) as any;
	assert.equal(entry.type, "image");
	assert.equal(entry.api, "openrouter-images");
	assert.equal(entry.provider, "openrouter");
	assert.equal(entry.baseUrl, "https://openrouter.ai/api/v1");
	assert.deepEqual(entry.input, ["text", "image"]);
	assert.deepEqual(entry.output, ["image"]);
	assert.equal(entry.cost.imageOutput, 0);
});

test("imageEntryFromImage maps a text output row to the openrouter-chat-images api", () => {
	const entry = imageEntryFromImage(chatImageRow) as any;
	assert.equal(entry.api, "openrouter-chat-images");
	assert.deepEqual(entry.output, ["image", "text"]);
});

test("imageEntryFromImage drops modalities other than text and image", () => {
	const entry = imageEntryFromImage({
		id: "vendor/odd",
		architecture: { input_modalities: ["text", "audio"], output_modalities: ["file"] },
	}) as any;
	assert.deepEqual(entry.input, ["text"]);
	assert.deepEqual(entry.output, ["image"]);
});

test("imageEntryFromImage skips a row with no id", () => {
	assert.equal(imageEntryFromImage({ name: "No id" }), undefined);
});

const staticImage = {
	type: "image",
	id: "vendor/plain-image",
	api: "openrouter-images",
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, imageOutput: 3.5 },
	inputLimits: { images: { resize: { maxWidth: 2000 } } },
} as any;
const staticOnly = { type: "image", id: "vendor/static-only", api: "openrouter-images" } as any;
const livePlain = { type: "image", id: "vendor/plain-image", api: "openrouter-images", cost: { imageOutput: 0 } } as any;

test("mergeImageModels lets the live row win and keeps static cost and inputLimits", () => {
	const merged = mergeImageModels([staticImage, staticOnly], [livePlain]);
	const live = merged.find((model) => model.id === "vendor/plain-image") as any;
	assert.equal(live.inputLimits.images.resize.maxWidth, 2000);
	assert.equal(live.cost.imageOutput, 3.5);
	assert.deepEqual(
		merged.map((model) => model.id),
		["vendor/plain-image", "vendor/static-only"],
	);
});

test("mergeImageModels takes cost from a stored entry when no static entry matches", () => {
	const stored = {
		type: "image",
		id: "vendor/live-only",
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, imageOutput: 7 },
	} as any;
	const live = { type: "image", id: "vendor/live-only", cost: { imageOutput: 0 } } as any;
	const merged = mergeImageModels([], [live], [stored]);
	assert.equal((merged[0] as any).cost.imageOutput, 7);
});

test("a live-only image model appears in getAllModels after a refresh", async () => {
	const provider = createOpenRouterProvider();
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: unknown) => {
		const url = String(input);
		if (url.endsWith("/images/models")) return jsonResponse({ data: [imageRow] });
		if (url.endsWith("/presets")) return jsonResponse({ data: [] });
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	try {
		await provider.refreshModels!({
			allowNetwork: true,
			stored: { models: [] },
			publish: async (publication: { update?: () => void }) => {
				publication.update?.();
				return true;
			},
			credential: { type: "api_key", key: "test-key" },
			force: true,
			signal: new AbortController().signal,
			baseUrl: undefined,
		} as never);
	} finally {
		globalThis.fetch = original;
	}
	const ids = ((provider.getAllModels?.() ?? provider.getModels()) as unknown as Record<string, any>[]).map(
		(model) => model.id,
	);
	assert.ok(ids.includes("vendor/plain-image"), "the live image model is in getAllModels");
});

test("a live-only image model keeps the stored price in getAllModels", async () => {
	const storedImage = {
		type: "image",
		id: "vendor/live-priced",
		name: "Live Priced",
		api: "openrouter-images",
		baseUrl: "https://openrouter.ai/api/v1",
		input: ["text"],
		output: ["image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, imageOutput: 7 },
	};
	const liveRow = {
		id: "vendor/live-priced",
		name: "Live Priced",
		architecture: { input_modalities: ["text"], output_modalities: ["image"] },
	};
	const provider = createOpenRouterProvider();
	const original = globalThis.fetch;
	globalThis.fetch = (async (input: unknown) => {
		const url = String(input);
		if (url.endsWith("/images/models")) return jsonResponse({ data: [liveRow] });
		if (url.endsWith("/presets")) return jsonResponse({ data: [] });
		return new Response("not found", { status: 404 });
	}) as typeof fetch;
	try {
		await provider.refreshModels!({
			allowNetwork: true,
			stored: { models: [storedImage] },
			publish: async (publication: { update?: () => void }) => {
				publication.update?.();
				return true;
			},
			credential: { type: "api_key", key: "test-key" },
			force: true,
			signal: new AbortController().signal,
			baseUrl: undefined,
		} as never);
	} finally {
		globalThis.fetch = original;
	}
	const all = (provider.getAllModels?.() ?? provider.getModels()) as unknown as Array<Record<string, any>>;
	const priced = all.find((model) => model.id === "vendor/live-priced");
	assert.ok(priced, "the live-only image model is in getAllModels");
	assert.equal(priced.cost.imageOutput, 7);
});

test("fetchImageModels requests the images list with the key and maps rows", async () => {
	const calls: string[] = [];
	const original = globalThis.fetch;
	globalThis.fetch = (async (url: any, init: any) => {
		calls.push(String(url));
		assert.equal(init.headers.authorization, "Bearer test-key");
		return jsonResponse({ data: [imageRow, chatImageRow] });
	}) as typeof fetch;
	try {
		const models = await fetchImageModels({
			credential: { type: "api_key", key: "test-key" },
			signal: new AbortController().signal,
		} as any);
		assert.equal(calls.length, 1);
		assert.match(calls[0], /\/images\/models$/);
		assert.deepEqual(
			models.map((m) => m.id),
			["vendor/plain-image", "vendor/chat-image"],
		);
	} finally {
		globalThis.fetch = original;
	}
});

test("fetchImageModels returns an empty list when the request fails", async () => {
	const original = globalThis.fetch;
	globalThis.fetch = (async () => new Response("nope", { status: 500 })) as typeof fetch;
	try {
		const models = await fetchImageModels({
			credential: { type: "api_key", key: "k" },
			signal: new AbortController().signal,
		} as any);
		assert.deepEqual(models, []);
	} finally {
		globalThis.fetch = original;
	}
});

test("fetchImageModels returns an empty list without a key", async () => {
	assert.deepEqual(await fetchImageModels({ signal: new AbortController().signal } as any), []);
});
