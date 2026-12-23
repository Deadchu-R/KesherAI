/** The Hebrew voice's worker kesherd carries (K131) is the app's: run tools/identity/fixtures/engine-voice.ts after a change. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("kesherd's Hebrew voice worker is the app's", async () => {
  const source = await readFile(new URL("./hebrew-tts.ts", import.meta.url), "utf8");
  const template = /const WORKER = `([\s\S]*?)`;\n/.exec(source.replace(/\r\n/g, "\n"))?.[1];
  assert.ok(template);
  const saved = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/src/engines/f5_worker.py", import.meta.url), "utf8");
  assert.equal(saved.replace(/\r\n/g, "\n"), template.replace(/\\(.)/g, "$1"));
});
