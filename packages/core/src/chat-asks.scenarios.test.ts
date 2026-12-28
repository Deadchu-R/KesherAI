/**
 * CP1.3 (docs/RUST_TASKS.md): the recorded approval cards, grants, number match and timeouts of a chat.
 * `tools/identity/fixtures/chat-asks.ts` plays the scenarios (its header lists the host calls) and `chat-asks.jsonl` is
 * what happened; here the TypeScript must still do the same, and every refusal of the answer route must be in the
 * recording. After an intended change, run the generator and commit the file. Made-up data only.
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
const committed = async () => lf(await readFile(join(root, "apps/kesherd/crates/kesher-core/tests/fixtures/chat-asks.jsonl"), "utf8"));

test("a chat's asks still go as recorded", async (t) => {
  const out = await mkdtemp(join(tmpdir(), "chat-asks-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await promisify(execFile)(process.execPath, ["--conditions=source", "--import", "tsx", join("tools", "identity", "fixtures", "chat-asks.ts")], { cwd: root, env: { ...process.env, KESHER_GOLDEN_DIR: out }, timeout: 180_000 });
  assert.equal(await readFile(join(out, "chat-asks.jsonl"), "utf8"), await committed());
});

test("every refusal of the approval answer route is in the recording", async () => {
  const source = await readFile(join(root, "packages/core/src/routes/library.ts"), "utf8");
  const from = source.indexOf('"/api/conversations/:id/approvals/:requestId",');
  const route = source.slice(from, source.indexOf("/answers/:questionId", from));
  assert.ok(from > 0 && route.length > 0, "the answer route moved");
  const part = (await committed())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { part: string; scenarios?: Array<{ steps?: Array<{ status: number; reply: { error?: string } }> }> })
    .find((p) => p.part === "route")!;
  const steps = part.scenarios!.flatMap((s) => s.steps ?? []);
  const statuses = [...route.matchAll(/code\(([^()]*(?:\([^()]*\))?[^()]*)\)\.send/g)].flatMap((m) => m[1]!.match(/\b\d{3}\b/g) ?? []);
  for (const status of statuses) assert.ok(steps.some((s) => s.status === Number(status)), `no recorded answer with ${status}`);
  const messages = [...route.matchAll(/send\(\{ error: "([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(messages.length >= 6, "the pattern no longer finds the refusals");
  for (const message of messages) assert.ok(steps.some((s) => s.reply.error === message), `not recorded: ${message}`);
});
