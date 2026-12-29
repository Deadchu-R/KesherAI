/**
 * CP8.1 (docs/RUST_TASKS.md): what the OpenAI and Anthropic routes answer.
 * `tools/identity/fixtures/compat-routes.ts` asks them with a made-up model and `compat-routes.jsonl` is what happened;
 * here the TypeScript must still do the same. After an intended change, run the generator and commit the file.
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

test("the OpenAI and Anthropic routes still answer as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "compat-routes-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "compat-routes.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "compat-routes.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/compat-routes.jsonl"), "utf8")));
});
