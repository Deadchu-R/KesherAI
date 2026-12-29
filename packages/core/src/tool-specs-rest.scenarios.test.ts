/**
 * TO-01 (docs/RUST_SPLIT.md): the recorded tool specs and prompt lines of the settings tool-specs-rest.jsonl lacks.
 * `tools/identity/fixtures/tool-specs-rest.ts` plays the scenarios (its header lists the host calls) and `tool-specs-rest.jsonl` is what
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

test("each further setting still gets the recorded tools, schemas and prompt lines", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "tool-specs-rest-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "tool-specs-rest.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "tool-specs-rest.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/tool-specs-rest.jsonl"), "utf8")));
});
