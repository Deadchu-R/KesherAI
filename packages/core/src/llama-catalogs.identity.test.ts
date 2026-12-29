/**
 * The catalogs the Rust replay of the llama.cpp routes is given (tools/identity/fixtures/llama-catalogs.ts) must be the
 * app's own. After an intended change, run the generator and commit the file.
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

test("the model catalogs given to kesherd are the app's", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "llama-catalogs-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "llama-catalogs.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "llama-catalogs.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/llama-catalogs.jsonl"), "utf8")));
});
