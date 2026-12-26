/**
 * The run records written by kesherd (docs/KESHERD.md, slice 3.7.2): the same files as the app's own, and never a
 * second writer after a command without an answer. The kesherd tests need KESHERD_BIN.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { RunFiles, UndoStore } from "@kesher/agent";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { kesherdRunRecords, RunRecordError } from "./kesherd-undo.js";
import { kesherdData } from "./test-utils.js";
import { fileUndoStore } from "./undo-store.js";

const TOKEN = "test-token-0123456789";
const BIN = process.env.KESHERD_BIN;

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd undo "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** kesherd of the app whose data folder is `dir`; `sent` lists what it was asked. */
async function kesherd(t: TestContext, dir: string, roots: string[] = []) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = spawn(BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, roots)) }, stdio: "ignore" });
  t.after(() => void child.kill());
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${url}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const sent: string[] = [];
  const counted: typeof fetch = async (input, init) => {
    const r = await fetch(input, init);
    sent.push(`${init?.method ?? "GET"} ${new URL(String(input)).pathname} ${r.status}`);
    return r;
  };
  return { sent, options: (): KesherdPortOptions => ({ enabled: true, target: { url, token: TOKEN }, fetch: counted }) };
}

const RECORD: RunFiles = { files: [{ path: "/p/א.txt", before: "שלום \u2028 \"x\"\r\n😀\ud800", after: "a".repeat(40) }, { path: "/p/new", before: null, after: "none" }] };

async function script(store: UndoStore, root: string) {
  const out: unknown[] = [];
  await store.save("0a0a0a0a", RECORD);
  await store.save("0b0b0b0b", { files: [RECORD.files[1]!] });
  out.push(await readFile(join(root, "c_1", "0a0a0a0a.json"), "utf8"), await store.load("0a0a0a0a"));
  await store.remove("0b0b0b0b");
  await store.remove("0c0c0c0c");
  out.push((await readdir(join(root, "c_1"))).sort());
  return out;
}

test("kesherd writes the run records the app would, byte for byte", { skip: !BIN }, async (t) => {
  const [mine, theirs] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  const records = kesherdRunRecords(join(theirs, "undo"), k.options);
  assert.deepEqual(await script(records.storeFor("c.1"), join(theirs, "undo")), await script(fileUndoStore(join(mine, "undo"), "c.1"), join(mine, "undo")));
  assert.equal(k.sent.filter((s) => s.startsWith("POST /store/run-record/c_1/") && s.endsWith(" 200")).length, 2);
  assert.equal(k.sent.filter((s) => s.startsWith("DELETE ") && s.endsWith(" 200")).length, 2);
});

/** A kesherd that answers the probe, then each command by `commands`. */
function fake(commands: Array<number | "none">): () => KesherdPortOptions {
  const answer: typeof fetch = async (input) => {
    if (new URL(String(input)).pathname === "/store/run-record") return new Response("{}");
    const next = commands.shift();
    if (next === undefined || next === "none") throw new Error("no answer");
    return new Response("{}", { status: next });
  };
  // Port 9: nothing there, so the probe of the address is answered by this fetch only.
  return () => ({ enabled: true, target: { url: "http://127.0.0.1:9", token: TOKEN }, fetch: answer });
}

test("after a command without an answer the app does not write that record", async (t) => {
  const root = join(await folder(t), "undo");
  const file = (run: string) => join(root, "c", `${run}.json`);
  const store = kesherdRunRecords(root, fake([503, "none", 503, 503])).storeFor("c");
  // Declined: nothing was written there, so the app writes it.
  await store.save("0a0a0a0a", RECORD);
  assert.ok(existsSync(file("0a0a0a0a")));
  await assert.rejects(store.save("0b0b0b0b", RECORD), RunRecordError);
  await assert.rejects(store.save("0b0b0b0b", RECORD), RunRecordError);
  assert.ok(!existsSync(file("0b0b0b0b")));
  await store.save("0c0c0c0c", RECORD);
  assert.ok(existsSync(file("0c0c0c0c")));
});

test("the app writes the records while kesherd is off or does not answer the probe", async (t) => {
  const root = join(await folder(t), "undo");
  await kesherdRunRecords(root, () => undefined).storeFor("c").save("0a0a0a0a", RECORD);
  const none: typeof fetch = async () => new Response("", { status: 404 });
  await kesherdRunRecords(root, () => ({ enabled: true, target: { url: "http://127.0.0.1:9", token: TOKEN }, fetch: none })).storeFor("c").save("0b0b0b0b", RECORD);
  assert.equal((await readdir(join(root, "c"))).length, 2);
});
