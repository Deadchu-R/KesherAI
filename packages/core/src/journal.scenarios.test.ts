/**
 * SD2.1 (docs/RUST_TASKS.md): the recorded journal captures and analyses, idea analyses and chat timers. `tools/identity/fixtures/journal.ts` plays them (its header lists
 * the host calls) and `journal.jsonl` is what happened; here the TypeScript must still do the same. After an intended
 * change, run the generator and commit the file. Made-up data only.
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

test("the journal, ideas and timers still do what was recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "journal-recording-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "journal.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/journal.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "journal.jsonl"), "utf8"), lf(committed));
});
