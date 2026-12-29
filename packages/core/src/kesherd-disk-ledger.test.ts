/** The identity check of the disk fix ledger read in kesherd. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { note, readLedger } from "./disk-fix.js";
import { askKesherdFor } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

test("the disk fix ledger: kesherd's answer equals the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-ledger "));
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const s = { config: { kesherd: { enabled: true } }, paths: { root: dir }, kesherd: { target: () => ({ url, token: TOKEN }) } } as never;
  const same = async (what: string) => assert.equal(await askKesherdFor("/api/pc-health/disk/log", s), JSON.stringify({ log: await readLedger(dir, 60) }), what);

  await same("no ledger yet");
  for (let i = 0; i < 70; i++) await note(dir, { id: `temp@${i}`, at: i, path: "C:\\Temp\\רועי \"x\"", rule: "temp", bytes: i * 1.5e9, mode: "quarantined", by: "person" });
  await note(dir, { id: "temp@69", event: "undone" });
  await note(dir, { id: "temp@69", event: "purged" });
  await note(dir, { id: "temp@68", event: "purged" });
  await note(dir, { id: "temp@68", at: 71, path: "again", rule: "temp", bytes: 0, mode: "deleted", by: "auto" });
  await note(dir, { id: "gone", event: "undone" });
  await same("70 entries with events");
  // A torn line: the app skips it, kesherd leaves the whole read to the app.
  await writeFile(join(dir, "disk-fix-log.jsonl"), '{"id":"a@1"}\n{"id":', "utf8");
  assert.equal(await askKesherdFor("/api/pc-health/disk/log", s), undefined);
});
