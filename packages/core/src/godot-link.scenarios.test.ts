/**
 * GE3.1 (docs/RUST_TASKS.md): the recorded messages with the Godot editor and its pictures.
 * `tools/identity/fixtures/godot-link.ts` plays the scenarios (its header lists the host calls) and `godot-link.jsonl` is what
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

test("Godot editor messages and pictures still go as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "godot-link-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "godot-link.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  const fixtures = join(root, "apps/kesherd/crates/kesher-core/tests/fixtures");
  // The recording holds the hash of the addon's script from before it sent the editors' token; only that differs.
  const addon = JSON.parse(await readFile(join(fixtures, "godot-link-addon.jsonl"), "utf8")) as { before: string; now: string };
  const recorded = lf(await readFile(join(fixtures, "godot-link.jsonl"), "utf8")).replace(addon.before, addon.now);
  assert.equal(await readFile(join(out, "godot-link.jsonl"), "utf8"), recorded);
});
