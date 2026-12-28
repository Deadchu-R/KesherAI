/**
 * DH1.1 (docs/RUST_TASKS.md): the recorded refusals of auth.ts. `tools/identity/fixtures/auth-refusals.ts` sends the
 * requests (its header lists the host calls) and `auth-refusals.jsonl` is what came back; here the TypeScript must
 * still answer the same, and every refusal written in auth.ts must be in the recording. After an intended change, run
 * the generator and commit the file. Made-up data only.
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
const committed = async () => lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/auth-refusals.jsonl"), "utf8"));

test("auth.ts still refuses as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "auth-refusals-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "auth-refusals.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 120_000 });
  assert.equal(await readFile(join(out, "auth-refusals.jsonl"), "utf8"), await committed());
});

test("every refusal written in auth.ts is in the recording", async () => {
  const written = [...(await readFile(join(root, "packages/core/src/auth.ts"), "utf8")).matchAll(/code\((\d{3})\)\.send\(\{ error: ["`]([^"`]+)["`]/g)];
  assert.ok(written.length >= 7, "the pattern no longer finds the refusals");
  const recorded = (await committed())
    .trim()
    .split("\n")
    .flatMap((line) => (JSON.parse(line) as { requests?: Array<{ status: number; error: string }> }).requests ?? []);
  for (const [, status, message] of written) {
    // A template's `${…}` is a number in the answer.
    const start = message!.split("${")[0]!;
    assert.ok(recorded.some((r) => r.status === Number(status) && r.error.startsWith(start)), `not recorded: ${status} ${message}`);
  }
});
