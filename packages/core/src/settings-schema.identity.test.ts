/**
 * KS-01 (docs/RUST_SPLIT.md): kesherd reads the settings schema as data (`settings_schema.json`) and is held to
 * recorded cases. Both are written by `tools/identity/fixtures/settings-schema.ts`; here they must still be what the
 * TypeScript gives. After an intended change to `KesherConfigSchema`, run the generator and commit both. Made-up data only.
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
const crate = join(root, "apps/kesherd/crates/kesher-core");
const lf = (s: string) => s.replaceAll("\r\n", "\n");

test("the settings schema and its cases are still what kesherd reads", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "settings-schema-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "settings-schema.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  for (const [made, held] of [["settings_schema.json", "src/settings_schema.json"], ["settings-schema.jsonl", "tests/fixtures/settings-schema.jsonl"]] as const) {
    assert.equal(await readFile(join(out, made), "utf8"), lf(await readFile(join(crate, held), "utf8")), held);
  }
});
