/**
 * JSH-04 (docs/RUST_SPLIT.md): the recorded hook calls. `tools/identity/fixtures/plugin-hooks.ts` plays them and
 * `plugin-hooks.jsonl` is what happened; here the TypeScript must still do the same. After an intended change, run the
 * generator and commit the file. Made-up data only.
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

test("plugin hooks still answer as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "plugin-hooks-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "plugin-hooks.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "plugin-hooks.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/plugin-hooks.jsonl"), "utf8")));
});
