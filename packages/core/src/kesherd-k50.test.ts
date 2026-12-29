import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import Fastify from "fastify";
import { canvasTools, CanvasStore } from "./canvas.js";
import { DesignProposals } from "./design-proposals.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { canvasRoutes } from "./routes/canvas.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd k50 "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

/** The writes kesherd answered 200, by method and path. */
async function kesherd(t: TestContext, data: string) {
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  const wrote: string[] = [];
  const counted: typeof fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (r.status === 200 && init?.method !== "GET") wrote.push(`${init?.method} ${new URL(String(url)).pathname}`);
    return r;
  };
  const options = (): KesherdPortOptions => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, fetch: counted });
  return { options, wrote };
}

const timeless = (text: string) => text.replace(/"updatedAt":"[^"]+"/g, '"updatedAt":"T"');

/** The same requests and tool calls on a data folder: every answer and every file left. */
async function canvasRun(data: string, options?: () => KesherdPortOptions) {
  const store = new CanvasStore(join(data, "canvases"));
  if (options) store.useKesherd(options);
  const changes: number[] = [];
  store.on("change:chat-c1", (rev: number) => changes.push(rev));
  const app = Fastify();
  await canvasRoutes(app, store, (id) => (id === "c1" ? "שיחה 😀" : undefined));
  const answers: string[] = [];
  const ask = async (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object) => {
    const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
    answers.push(`${method} ${url} ${r.statusCode} ${timeless(r.body)}`);
  };
  await ask("DELETE", "/api/canvases/none");
  await ask("POST", "/api/conversations/c1/canvas");
  await ask("POST", "/api/conversations/c1/canvas");
  await ask("POST", "/api/conversations/gone/canvas");
  const [tool] = canvasTools(store, "c1", () => "chat");
  await tool!.run({ action: "add", shapes: [{ id: "a", text: "A" }, { id: "b", text: "ב" }], arrows: [{ from: "a", to: "b" }] }, {} as never);
  const elements = [{ id: "a", type: "rectangle", x: 1.5 }, { id: "half", type: "text", text: "\ud800" }, "junk"];
  await ask("PUT", "/api/canvases/chat-c1", { elements, rev: 1, drawn: ["a"] });
  await ask("PUT", "/api/canvases/chat-c1", { elements: [], rev: 0 });
  await ask("PUT", "/api/canvases/chat-c1", { elements: "no", rev: 2 });
  await ask("PUT", "/api/canvases/chat-c1", { title: "new name" });
  await ask("PUT", "/api/canvases/none", { title: "x" });
  await ask("PUT", "/api/canvases/bad.id", { title: "x" });
  // Over kesherd's 1 MB: the app writes it, and later changes of the big file too.
  await ask("PUT", "/api/canvases/chat-c1", { elements: [{ id: "big", type: "text", text: "x".repeat(1_200_000) }], rev: 3 });
  await ask("PUT", "/api/canvases/chat-c1", { title: "still big" });
  await ask("DELETE", "/api/canvases/chat-c1");
  await ask("DELETE", "/api/canvases/chat-c1");
  await ask("PUT", "/api/canvases/chat-c1", { title: "x" });
  await ask("POST", "/api/conversations/c1/canvas");
  await writeFile(join(data, "canvases", "broken.json"), "{");
  await ask("PUT", "/api/canvases/broken", { title: "x" });
  assert.equal(await readFile(join(data, "canvases", "broken.json"), "utf8"), "{", "a damaged canvas is left as it is");
  const files: string[] = [];
  for (const name of (await readdir(join(data, "canvases"))).sort()) {
    if (process.platform !== "win32" && name !== "broken.json") assert.equal((await stat(join(data, "canvases", name))).mode & 0o777, 0o600);
    files.push(`${name} ${timeless(await readFile(join(data, "canvases", name), "utf8"))}`);
  }
  return { answers, files, changes };
}

const ID = "d-20261224-0a1b2c";

/** The same decisions on one design record: every answer and the record left. */
async function designRun(data: string, options?: () => KesherdPortOptions) {
  const dir = join(data, "design-proposals");
  await mkdir(join(dir, ID), { recursive: true });
  const record = { id: ID, group: "g", title: "מסך", screen: "s", kind: "new", notes: "", receivedAt: "2026-12-24T00:00:00.000Z", state: "new", render: "failed" };
  await writeFile(join(dir, ID, "proposal.json"), JSON.stringify(record, null, 1));
  const store = new DesignProposals({ dir, now: () => Date.UTC(2026, 11, 24), ...(options ? { kesherd: options } : {}) });
  const seen: string[] = [];
  for (const step of [() => store.decide(ID, "changes"), () => store.decide(ID, "changes", { note: "bigger 😀" }), () => store.decide(ID, "accepted"), () => store.markPublished(ID, { version: "v1" })]) {
    seen.push(await step().then((p) => JSON.stringify(p), (e: Error) => e.message));
    seen.push(await readFile(join(dir, ID, "proposal.json"), "utf8"));
  }
  assert.deepEqual(await readdir(join(dir, ID)), ["proposal.json"], "no lock or temporary file left");
  return seen;
}

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("canvases: the same answers and files with kesherd writing them", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const [alone, through] = [await folder(t), await folder(t)];
  const k = await kesherd(t, through);
  const want = await canvasRun(alone);
  assert.deepEqual(await canvasRun(through, k.options), want);
  assert.ok(k.wrote.includes("POST /store/canvas/chat-c1"), "kesherd wrote");
  assert.ok(k.wrote.includes("DELETE /store/canvas/chat-c1"), "kesherd deleted");
});

test("canvases: changes at once all stay, through kesherd and the app", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await folder(t);
  const k = await kesherd(t, data);
  const dir = join(data, "canvases");
  const [theirs, ours] = [new CanvasStore(dir), new CanvasStore(dir)];
  theirs.useKesherd(k.options);
  const { id } = await ours.create("c");
  await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? theirs : ours).update(id, (d) => void d.pending.push({ type: "text", id: `s${i}`, x: 0, y: 0 }))));
  const doc = (await ours.get(id))!;
  assert.equal(doc.pending.length, 20);
  assert.equal(doc.rev, 20);
  assert.ok(k.wrote.length > 0);
  assert.deepEqual(await readdir(dir), [`${id}.json`]);
});

test("design proposals: the same records with kesherd writing them", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await folder(t);
  const k = await kesherd(t, data);
  const want = await designRun(await folder(t));
  assert.deepEqual(await designRun(data, k.options), want);
  assert.ok(k.wrote.includes(`POST /store/design-proposal/${ID}`), "kesherd wrote");
});
