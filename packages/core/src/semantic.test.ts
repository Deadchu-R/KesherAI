import { test } from "node:test";
import assert from "node:assert/strict";
import { EMBED_RAM_CACHE_MIB, embedCacheArgs } from "./semantic.js";

test("embedding engine: a small host-RAM cache by default, the setting when set, none on builds without the flag", () => {
  assert.deepEqual(embedCacheArgs(undefined, "b12110"), ["--cache-ram", String(EMBED_RAM_CACHE_MIB)]);
  assert.ok(EMBED_RAM_CACHE_MIB <= 2048);
  assert.deepEqual(embedCacheArgs(0, "b12110"), ["--cache-ram", "0"]);
  assert.deepEqual(embedCacheArgs(2048), ["--cache-ram", "2048"]);
  assert.deepEqual(embedCacheArgs(undefined, "b6710"), []);
});
