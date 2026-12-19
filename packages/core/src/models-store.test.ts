import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { modelStoreFor, STORE_DIR } from "./models-store.js";

const models = join("/data", "KesherAI", "models");
const heavy = join("/heavy");

test("each models folder has its own store; other places have none", () => {
  assert.equal(modelStoreFor(join(models, "chat", "o", "r", "m.gguf"), models)?.root, join(models, STORE_DIR));
  assert.equal(modelStoreFor(join(heavy, "models", "chat", "o", "r", "m.gguf"), models, heavy)?.root, join(heavy, "models", STORE_DIR));
  assert.equal(modelStoreFor(join(heavy, "models", "m.gguf"), models), undefined);
  assert.equal(modelStoreFor(join("/comfy", "checkpoints", "x.safetensors"), models, heavy), undefined);
  // Never a store for a file inside a store.
  assert.equal(modelStoreFor(join(models, STORE_DIR, "sha256", "a"), models), undefined);
  // The same store object each time (one per folder).
  assert.equal(modelStoreFor(join(models, "a.gguf"), models), modelStoreFor(join(models, "b.gguf"), models));
});

test("a heavy folder inside the download folder: the nearer one wins", () => {
  const inner = join(models, "big");
  assert.equal(modelStoreFor(join(inner, "models", "x.gguf"), models, inner)?.root, join(inner, "models", STORE_DIR));
});
