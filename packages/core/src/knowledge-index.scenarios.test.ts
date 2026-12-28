/**
 * SD1.1 (docs/RUST_TASKS.md): the recorded hits of the knowledge search. `tools/identity/fixtures/knowledge-index.ts`
 * plays the searches (its header lists the host calls) and `knowledge-index.jsonl` is what they gave; here the
 * TypeScript must still do the same. After an intended change, run the generator and commit the file. Made-up data only.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const lf = (s: string) => s.replaceAll("\r\n", "\n");

test("the knowledge search still finds the same, in the same order", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "knowledge-recording-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "knowledge-index.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/knowledge-index.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "knowledge-index.jsonl"), "utf8"), lf(committed));
});
