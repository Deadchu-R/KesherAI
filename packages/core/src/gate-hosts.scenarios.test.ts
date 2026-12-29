/**
 * TO-07 (docs/RUST_SPLIT.md): the recorded hosts of the gate.
 * `tools/identity/fixtures/gate-hosts.ts` plays the cases and `gate-hosts.jsonl` is what happened; here the TypeScript
 * must still do the same. After an intended change, run the generator and commit the file. Made-up data only.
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

test("the gate's hosts still do as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "gate-hosts-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "gate-hosts.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "gate-hosts.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/gate-hosts.jsonl"), "utf8")));
});
