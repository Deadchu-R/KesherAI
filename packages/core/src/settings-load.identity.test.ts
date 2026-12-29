/**
 * KS-02 (docs/RUST_SPLIT.md): kesherd's one-time changes of a load are held to what `loadConfig` did with made-up old
 * files. `tools/identity/fixtures/settings-load.ts` records that; here the TypeScript must still do the same. After an
 * intended change, run the generator and commit the file.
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

test("old settings files still load as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "settings-load-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "settings-load.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "settings-load.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/settings-load.jsonl"), "utf8")));
});
