/** The identity check of the asset bank's file hashes made by kesherd (K53). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("bank hashes: kesherd's SHA-256 equals Node's, only inside the allowed folders", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-bank-hash "));
  const chats = join(dir, "chats צ'אט");
  await mkdir(chats);
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [chats])) }, stdio: "ignore" });
  t.after(async () => {
    await stopChild(child);
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = async (file: string) => {
    const text = await askKesherdRoute("/api/bank/hash", dir, options, {}, { method: "POST", body: { file } });
    return text === undefined ? undefined : (JSON.parse(text) as { sha256: string }).sha256;
  };
  const inside = join(chats, "תמונה 1.png");
  const data = randomBytes(3 * 1024 * 1024 + 17);
  await writeFile(inside, data);
  for (let i = 0; i < 100 && (await ask(inside)) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(await ask(inside), createHash("sha256").update(data).digest("hex"));
  const empty = join(chats, "empty.png");
  await writeFile(empty, "");
  assert.equal(await ask(empty), createHash("sha256").digest("hex"));
  const outside = join(dir, "outside.png");
  await writeFile(outside, "x");
  for (const left of [outside, chats, join(chats, "none.png")]) assert.equal(await ask(left), undefined, left);
});
