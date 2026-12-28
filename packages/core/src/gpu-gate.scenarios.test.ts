/**
 * MD1.1 (docs/RUST_TASKS.md): the recorded choices of who may take the graphics card, with stand-in engines. `tools/identity/fixtures/gpu-gate.ts` plays them (its header lists
 * the host calls) and `gpu-gate.jsonl` is what happened; here the TypeScript must still do the same. After an intended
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

test("the card is still given out as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "gpu-gate-recording-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "gpu-gate.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const committed = await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/gpu-gate.jsonl"), "utf8");
  assert.equal(await readFile(join(out, "gpu-gate.jsonl"), "utf8"), lf(committed));
});
