import assert from "node:assert/strict";
import { test } from "node:test";
import { EMBED_CACHE_MIB, embeddingArgs } from "./semantic.js";

test("the embedding engine gets a small RAM prompt cache from the setting, not the chat engine's 20 GB", () => {
  const ram = (a: string[]) => a.slice(a.indexOf("--cache-ram"));
  assert.deepEqual(ram(embeddingArgs(undefined, "b12110")), ["--cache-ram", String(EMBED_CACHE_MIB)]);
  assert.ok(EMBED_CACHE_MIB <= 2048);
  assert.deepEqual(ram(embeddingArgs(2048)), ["--cache-ram", "2048"]);
  assert.deepEqual(ram(embeddingArgs(0)), ["--cache-ram", "0"]);
  assert.deepEqual(ram(embeddingArgs(99_999)), ["--cache-ram", "20480"]);
  // A known build without --cache-ram does not get it (the engine would refuse to start).
  assert.equal(embeddingArgs(1024, "b6710").includes("--cache-ram"), false);
  assert.ok(embeddingArgs(1024).includes("--embedding"));
});
