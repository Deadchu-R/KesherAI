import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { ChatTimers } from "./chat-timers.js";
import { Coach } from "./coach.js";
import { DeckStore } from "./decks.js";
import { DocStore } from "./docs.js";
import { Ideas, type IdeasDeps } from "./ideas.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Pages } from "./pages.js";
import { SheetStore } from "./sheets.js";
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
  const dir = await mkdtemp(join(tmpdir(), "kesherd items "));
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

/** Times, and random ids, out of the text. */
const plain = (text: string) =>
  text.replace(/"(updatedAt|createdAt|at)":"[^"]+"/g, '"$1":"T"').replace(/"id":"s[0-9a-z]{9,}"/g, '"id":"S"').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "ID");

/** The same changes on a data folder: every answer and every file left. */
async function run(data: string, options?: () => KesherdPortOptions) {
  const docs = new DocStore(join(data, "docs"));
  const sheets = new SheetStore(join(data, "sheets"));
  const decks = new DeckStore(join(data, "decks"));
  const pages = new Pages(join(data, "pages"));
  const ideas = new Ideas(join(data, "ideas"), {} as IdeasDeps);
  if (options) for (const s of [docs, sheets, decks, pages, ideas]) s.useKesherd(options);
  const answers: string[] = [];
  const say = async (p: Promise<unknown>) => answers.push(plain(await p.then((v) => JSON.stringify(v) ?? "ok", (e: Error & { statusCode?: number }) => `${e.statusCode} ${e.message}`)));
  const changes: number[] = [];
  docs.on("change:chat-c1", (rev: number) => changes.push(rev));
  await say(docs.create({ title: "מסמך 😀", body: "# א\nhello", convId: "c1" }));
  await say(docs.create({ title: "again", convId: "c1" }));
  await say(docs.save("chat-c1", { body: "half \ud800", rev: 0 }));
  await say(docs.save("chat-c1", { body: "stale", rev: 0 }));
  await say(docs.restore("chat-c1", 0));
  // Over kesherd's 1 MB: the app writes it, and later changes of the big file too.
  await say(docs.save("chat-c1", { body: "x".repeat(1_100_000), rev: 2 }).then((d) => d.rev));
  await say(docs.update("chat-c1", (d) => void (d.title = "still big")).then((d) => d.rev));
  await say(docs.update("none", () => undefined));
  await say(docs.update("bad.id", () => undefined));
  await say(docs.create({ title: "gone", convId: "c2" }));
  await say(docs.remove("chat-c2"));
  await say(sheets.create({ title: "s", cells: { A1: "1", B2: "=A1+1" }, convId: "c1" }));
  await say(sheets.save("chat-c1", { changes: { A1: "", C3: 7 }, rev: 0 }));
  await say(sheets.create({ title: "random" }));
  await say(sheets.remove("chat-c1"));
  await say(sheets.remove("none"));
  await say(decks.create({ title: "d", slides: [{ id: "a", title: "A" }], convId: "c1" }));
  await say(decks.save("chat-c1", { slides: [{ id: "a", title: "ב" }], theme: "paper", rev: 0 }));
  await say(decks.restore("chat-c1", 0));
  await say(decks.create({ title: "d2", convId: "c2" }));
  await say(decks.remove("chat-c2"));
  await say(pages.save({ id: "p1", title: "one", content: "text" }));
  await say(pages.save({ id: "p1", content: "more text" }));
  await say(pages.save({ id: "p2" }));
  await say(pages.remove("p2"));
  await say(pages.save({ id: "bad.id" }));
  const idea = (id: string, title: string) => ({ id, title, kind: "idea", prompt: "p", verdict: "good", why: "", projects: [] });
  await writeFile(join(data, "ideas", "i1.json"), JSON.stringify({ id: "i1", t: 1, seconds: 0, status: "done", transcript: "שלום", ideas: [idea("a", "A"), idea("b", "B"), idea("c", "C")] }));
  await writeFile(join(data, "ideas", "i2.json"), JSON.stringify({ id: "i2", t: 2, seconds: 0, status: "done", ideas: [] }));
  await say(ideas.edit("i1", "a", { title: "א 😀" }));
  await say(ideas.removeIdea("i1", "b"));
  await say(ideas.stopAll("i1"));
  await say(ideas.remove("i2"));
  await say(ideas.edit("none", "a", {}));
  // A damaged file is never written over.
  await writeFile(join(data, "docs", "damaged.json"), "{\"id\":");
  await say(docs.update("damaged", () => undefined).then(() => "written", () => "refused"));

  const files: Record<string, string> = {};
  for (const folder of ["docs", "sheets", "decks", "pages", "ideas"]) {
    for (const name of await readdir(join(data, folder))) {
      const file = join(data, folder, name);
      files[plain(`${folder}/${name}`)] = plain(await readFile(file, "utf8"));
      if (folder !== "pages" && folder !== "ideas" && name !== "damaged.json" && process.platform !== "win32") assert.equal((await stat(file)).mode & 0o777, 0o600, name);
    }
  }
  return { answers, files, changes };
}

test("kesherd writes documents, sheets, decks, pages and idea sessions as the app does", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const [theirs, ours] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  // The folders are the app's to make; kesherd takes over from the first write after.
  for (const dir of [theirs, ours]) for (const f of ["docs", "sheets", "decks", "pages", "ideas"]) await mkdir(join(dir, f));
  const [a, b] = [await run(theirs, k.options), await run(ours)];
  assert.deepEqual(a, b);
  for (const kind of ["doc", "sheet", "deck", "page", "idea"]) {
    assert.ok(k.wrote.some((w) => w.startsWith(`POST /store/${kind}/`)), `${kind} writes`);
    assert.ok(k.wrote.some((w) => w.startsWith(`DELETE /store/${kind}/`)), `${kind} deletes`);
  }
});

/** Timers, a scheduled run and the coach's profile: what is left on disk. */
async function wholeRun(data: string, options?: () => KesherdPortOptions) {
  const sent: string[] = [];
  const timers = new ChatTimers(join(data, "timers.json"), { send: async (_c, text) => void sent.push(text), exists: async () => true }, () => Date.parse("2026-12-24T10:00:00Z"));
  const coach = new Coach(data);
  if (options) for (const s of [timers, coach]) s.useKesherd(options);
  const a = (await timers.add("c1", "בדיקה 😀", Date.parse("2026-12-24T11:00:00Z"))) as { id: string };
  await timers.add("c1", "second", Date.parse("2026-12-24T12:00:00Z"));
  await timers.cancel(a.id);
  const task = (await timers.schedule("c1", { name: "n", prompt: "p", when: "daily 08:30" })) as { id: string };
  await timers.runNow(task.id);
  // The past runs are saved without being waited for; a later save is after them.
  await timers.setPaused(task.id, true);
  await coach.save({ notes: ["short"], analysed: 2 });
  await coach.reset();
  await coach.save({ notes: ["n"], analysed: 3, updatedAt: "T" });
  timers.stop();
  const files: Record<string, string> = {};
  // "kesherd" is kesherd's own folder, in the data folder it was started with.
  for (const name of (await readdir(data)).filter((n) => n !== "kesherd").sort()) files[name] = (await readFile(join(data, name), "utf8")).replace(/"(id|taskId)":( ?)"[0-9a-f-]{8}"/g, '"$1":$2"ID"');
  return { sent, files };
}

test("kesherd writes the coach's profile as the app does, and leaves timers and past runs to the app", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const [theirs, ours] = [await folder(t), await folder(t)];
  const k = await kesherd(t, theirs);
  const [a, b] = [await wholeRun(theirs, k.options), await wholeRun(ours)];
  assert.deepEqual(a, b);
  assert.deepEqual(Object.keys(a.files), ["coach.json", "scheduled-runs.json", "timers.json"]);
  assert.ok(k.wrote.includes("POST /store/file/coach"), "coach");
  for (const name of ["timers", "scheduled-runs"]) assert.ok(!k.wrote.includes(`POST /store/file/${name}`), name);
});
