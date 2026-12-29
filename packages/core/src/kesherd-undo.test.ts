/**
 * The run records written by kesherd (docs/KESHERD.md, slice 3.7.2): the same files as the app's own, and never a
 * second writer after a command without an answer. The kesherd tests need KESHERD_BIN.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { AgentSession, type AgentSessionOptions, type RunFiles, type UndoStore } from "@kesher/agent";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { kesherdRunRecords, RunRecordError } from "./kesherd-undo.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";
import { fileUndoStore } from "./undo-store.js";

const TOKEN = "test-token-0123456789";
const BIN = process.env.KESHERD_BIN;

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd undo "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

/** kesherd of the app whose data folder is `dir`; `sent` lists what it was asked. */
async function kesherd(t: TestContext, dir: string, roots: string[] = []) {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  const child = kesherdChild(spawn(BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, roots)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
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

const sha = (text: string) => createHash("sha1").update(text).digest("hex");

/** A run over three files of `work`, and a fourth outside the roots; then every undo, and what each left. */
async function undoScript(dir: string, work: string, outside: string, k: (() => KesherdPortOptions) | undefined) {
  await mkdir(work, { recursive: true });
  const at = (name: string) => join(work, name);
  const root = join(dir, "undo");
  const before = Array.from({ length: 30 }, (_, i) => `line ${i} שלום`).join("\r\n");
  const now = before.replace("line 2 ", "LINE 2 ").replace("line 20 ", "LINE 20 ");
  const files = [
    { path: at("a.txt"), before, after: sha(now) },
    { path: at("made.txt"), before: null, after: sha("made 😀") },
    { path: at("gone.txt"), before: "was here", after: "none" },
    { path: at("edited.txt"), before: "old", after: sha("new") },
  ];
  await writeFile(at("a.txt"), now);
  await writeFile(at("made.txt"), "made 😀");
  await writeFile(at("edited.txt"), "the user's own");
  await writeFile(outside, "after");
  const records = kesherdRunRecords(root, k ?? (() => undefined));
  const store = records.storeFor("c");
  await store.save("0a0a0a0a", { files });
  await store.save("0b0b0b0b", { files: [{ path: outside, before: "before", after: sha("after") }] });
  const session = new AgentSession({ id: "c", modelId: "m", mode: "ask", workspace: work, tools: [], systemPrompt: "", model: undefined as never, undoStore: store, runUndo: records.undoFor("c") } as unknown as AgentSessionOptions);
  const out: unknown[] = [];
  const state = async () => [
    ...(await Promise.all([...files.map((f) => f.path), outside].map((f) => readFile(f, "utf8").catch(() => null)))),
    ...(await Promise.all(["0a0a0a0a", "0b0b0b0b"].map(async (r) => (await readFile(join(root, "c", `${r}.json`), "utf8").catch(() => "")).replaceAll(JSON.stringify(dir).slice(1, -1), "D")))),
  ];
  const step = async (name: string, run: () => Promise<unknown>) => out.push([name, await run().catch((e: unknown) => (e as Error).message), await state()]);
  await step("hunk", () => session.undoRunHunk("0a0a0a0a", "a.txt", 1));
  await step("no such hunk", () => session.undoRunHunk("0a0a0a0a", "a.txt", 7));
  await step("new file's hunk", () => session.undoRunHunk("0a0a0a0a", "made.txt", 0));
  await step("last hunk", () => session.undoRunHunk("0a0a0a0a", "a.txt", 0));
  await step("one file", () => session.undoRun("0a0a0a0a", false, "made.txt"));
  await step("conflict", () => session.undoRun("0a0a0a0a"));
  await step("forced", () => session.undoRun("0a0a0a0a", true));
  await step("again", () => session.undoRun("0a0a0a0a"));
  await step("outside the roots", () => session.undoRun("0b0b0b0b"));
  out.push(session.events.map((e) => ({ ...e, at: 0, seq: 0 })));
  return out;
}

test("kesherd puts a run's files back as the session does", { skip: !BIN }, async (t) => {
  const [mine, theirs] = [await folder(t), await folder(t)];
  // The work folder is beside the data folder: kesherd takes no root that holds the app's data.
  const work = join(theirs, "work");
  const data = join(theirs, "data");
  const k = await kesherd(t, data, [work]);
  const outside = join(theirs, "outside.txt");
  const app = await undoScript(join(mine, "data"), join(mine, "work"), join(mine, "outside.txt"), undefined);
  const viaKesherd = await undoScript(data, work, outside, k.options);
  // A record file's text is JSON inside this JSON, so a Windows path is in it escaped twice.
  const escaped = (s: string) => JSON.stringify(s).slice(1, -1);
  const plain = (v: unknown, dir: string) => JSON.stringify(v).replaceAll(escaped(escaped(dir)), "D").replaceAll(escaped(dir), "D");
  assert.equal(plain(viaKesherd, theirs), plain(app, mine));
  const undos = k.sent.filter((s) => s.startsWith("POST /store/run-undo/"));
  assert.equal(undos.filter((s) => s.endsWith(" 200")).length, 5, undos.join("\n"));
  // Refused: the hunk that does not fit, and the file outside the roots; the session did those.
  assert.equal(undos.length, 7, undos.join("\n"));
});

test("an undo without an answer is not done by the session too", async (t) => {
  const root = join(await folder(t), "undo");
  const undo = kesherdRunRecords(root, fake([200, "none", 503])).undoFor("c");
  const what = { paths: ["/p/new"], force: false };
  assert.deepEqual(await undo.undo("0a0a0a0a", RECORD, what), { conflicts: [] });
  await assert.rejects(undo.undo("0a0a0a0a", RECORD, what), RunRecordError);
  await assert.rejects(undo.undo("0a0a0a0a", RECORD, what), RunRecordError);
});
