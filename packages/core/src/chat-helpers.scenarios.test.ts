/**
 * CP1.7 (docs/RUST_TASKS.md): the recorded helper runs, checks, background commands and coach of a chat.
 * `tools/identity/fixtures/chat-helpers.ts` plays the scenarios (its header lists the host calls) and `chat-helpers.jsonl` is
 * what happened; here the TypeScript must still do the same. After an intended change, run the generator and commit
 * the file. Made-up data only.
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

test("helpers, checks, background commands and the coach still go as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "chat-helpers-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "chat-helpers.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "chat-helpers.jsonl"), "utf8"), lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/chat-helpers.jsonl"), "utf8")));
});
