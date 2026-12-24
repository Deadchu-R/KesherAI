import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { DeckStore } from "./decks.js";
import { DocStore } from "./docs.js";
import { Ideas, type IdeasDeps } from "./ideas.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Pages } from "./pages.js";
import { SheetStore } from "./sheets.js";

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
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** The writes kesherd answered 200, by method and path. */
async function kesherd(t: TestContext) {
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN }, stdio: "ignore" });
  t.after(() => void child.kill());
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
  await Promise.all([say(ideas.removeIdea("i1", "b")), say(ideas.stopAll("i1"))]);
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
  const k = await kesherd(t);
  // The folders are the app's to make; kesherd takes over from the first write after.
  for (const dir of [theirs, ours]) for (const f of ["docs", "sheets", "decks", "pages", "ideas"]) await mkdir(join(dir, f));
  const [a, b] = [await run(theirs, k.options), await run(ours)];
  assert.deepEqual(a, b);
  for (const kind of ["doc", "sheet", "deck", "page", "idea"]) {
    assert.ok(k.wrote.some((w) => w.startsWith(`POST /store/${kind}/`)), `${kind} writes`);
    assert.ok(k.wrote.some((w) => w.startsWith(`DELETE /store/${kind}/`)), `${kind} deletes`);
  }
});
