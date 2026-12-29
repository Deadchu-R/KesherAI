/**
 * MD5.1 (docs/RUST_SPLIT.md, MD-01): the recorded resume, repair, file checks and owner's tap of the download queue.
 * `tools/identity/fixtures/downloads.ts` plays the scenarios (its header lists the host calls) and `downloads.jsonl`
 * is what happened; here the TypeScript must still do the same. After an intended change, run the generator and commit
 * the file. Made-up data only.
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

test("downloads still resume, repair, check and wait for the owner as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "downloads-recording-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "downloads.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/downloads.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "downloads.jsonl"), "utf8"), lf(committed));
});
