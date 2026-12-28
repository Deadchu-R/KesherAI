/**
 * SD6.1 (docs/RUST_TASKS.md): the recorded travel price watches and exchange rates. `tools/identity/fixtures/travel.ts` plays them (its header lists
 * the host calls) and `travel.jsonl` is what happened; here the TypeScript must still do the same. After an intended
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

test("travel watches and rates come out as recorded from saved answers", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "travel-recording-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "travel.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/travel.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "travel.jsonl"), "utf8"), lf(committed));
});
