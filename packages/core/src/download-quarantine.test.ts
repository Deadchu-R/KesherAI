import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { QUARANTINE_DIR, quarantineDirFor } from "./download-quarantine.js";

const models = join("/data", "KesherAI", "models");
const heavy = join("/heavy");

test("a model download's quarantine is in the models folder it goes to; other downloads have none", () => {
  assert.equal(quarantineDirFor(join(models, "chat", "o", "r", "m.gguf"), models), join(models, QUARANTINE_DIR));
  assert.equal(quarantineDirFor(join(heavy, "models", "chat", "m.gguf"), models, heavy), join(heavy, "models", QUARANTINE_DIR));
  assert.equal(quarantineDirFor(join("/data", "KesherAI", "engines", "downloads", "llama.zip"), models, heavy), undefined);
  assert.equal(quarantineDirFor(join(heavy, "models", "m.gguf"), models), undefined);
});
