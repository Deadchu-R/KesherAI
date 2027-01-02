/**
 * The recorded age rule of a phone command (tools/identity/fixtures/hub-command-time.ts): the TypeScript must still answer the
 * same. After an intended change, run the generator and commit the file. Made-up data only.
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

test("old phone commands are still refused as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "hub-command-time-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "hub-command-time.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 120_000 });
  assert.equal(await readFile(join(out, "hub-command-time.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/hub-command-time.jsonl"), "utf8")));
});
