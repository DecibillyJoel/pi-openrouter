import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import { normalizeSuffix, stripRoutingSuffixes } from "../extensions/openrouter-tools/config.ts";

test("normalizeSuffix is idempotent", () => {
	fc.assert(
		fc.property(fc.string(), (value) => {
			const once = normalizeSuffix(value);
			assert.equal(normalizeSuffix(once), once);
			assert.ok(once === "" || once.startsWith(":"));
		}),
	);
});

test("stripRoutingSuffixes is idempotent", () => {
	fc.assert(
		fc.property(fc.string(), (value) => {
			const once = stripRoutingSuffixes(value);
			assert.equal(stripRoutingSuffixes(once), once);
			assert.ok(once.length <= value.length);
		}),
	);
});
