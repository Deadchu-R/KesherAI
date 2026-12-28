/**
 * TO2.1 (docs/RUST_TASKS.md): the recorded results and refusals of the file, web and agent tools.
 * `tools/identity/fixtures/tool-results.ts` plays the scenarios (its header lists the host calls) and `tool-results.jsonl` is what
 * happened; here the TypeScript must still do the same. After an intended change, run the generator and commit the
 * file. Made-up data only.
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

test("the file, web and agent tools still answer and refuse as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "tool-results-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "tool-results.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "tool-results.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/tool-results.jsonl"), "utf8")));
});
