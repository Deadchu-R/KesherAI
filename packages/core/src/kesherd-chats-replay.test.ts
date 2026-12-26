import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { Conversation } from "@kesher/shared";
import { ChatSaveError, kesherdChats } from "./kesherd-chats.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Library } from "./library.js";

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd replay "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "library");
  const sync = join(dir, "sync");
  await mkdir(sync);
  const kesherd = { dead: false, writes: 0 };
  const fake: typeof fetch = async (_url, init) => {
    if (!init?.method || init.method === "GET") return new Response('{"ok":true}');
    kesherd.writes++;
    return new Response("{}", { status: kesherd.dead ? 503 : 200 });
  };
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: "test-token-0123456789" }, fetch: fake });
  const owned = (folder: () => string | undefined = () => undefined) => new Library(root, folder, kesherdChats(dir, source, []));
  const plain = (folder?: string) => new Library(root, () => folder);
  return { dir, root, sync, kesherd, owned, plain, at: (id: string) => join(root, "conversations", `${id}.json`), copy: (id: string) => join(sync, "KesherAI", "conversations", `${id}.json`) };
}

const chat = (id: string, more: Partial<Conversation> = {}): Conversation => ({ id, projectId: null, title: id, kind: "chat", modelId: "m", mode: "ask", messages: [], events: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...more }) as Conversation;
const title = async (path: string) => (JSON.parse(await readFile(path, "utf8")) as Conversation).title;

test("chats: an unconfirmed delete stays deleted in this run, and is told to the listeners", async (t) => {
  const { root, sync, kesherd, owned, plain } = await setup(t);
  const first = plain(sync);
  await first.load();
  await first.saveConversation(chat("a"));
  const library = owned(() => sync);
  await library.load();
  const told: string[] = [];
  library.onChange((c) => void (c.deleted && told.push(c.id)));
  kesherd.dead = true;
  await assert.rejects(library.deleteConversation("a"), ChatSaveError);
  assert.deepEqual(told, ["a"], "the cloud copy is removed too");
  // The sync folder chosen again reads the library anew.
  await library.importFromSync();
  await library.load();
  assert.equal(await library.getConversation("a"), undefined);
  kesherd.dead = false;
  await library.applyRemote("conversations", chat("a", { updatedAt: "2099-01-01T00:00:00.000Z" }));
  assert.equal(await library.getConversation("a"), undefined, "a download does not bring it back");
  // A save asked for later is newer than the delete.
  await library.saveConversation(chat("a", { title: "again" }));
  assert.deepEqual(await readdir(join(root, "unsaved")), []);
});

test("chats: reading the library again keeps an unconfirmed change, and copies it to the sync folder", async (t) => {
  const { sync, kesherd, owned, plain, copy } = await setup(t);
  const first = plain();
  await first.load();
  await first.saveConversation(chat("a", { title: "old" }));
  const chosen: { folder?: string } = {};
  const library = owned(() => chosen.folder);
  await library.load();
  kesherd.dead = true;
  await assert.rejects(library.saveConversation(chat("a", { title: "new" })), ChatSaveError);
  await library.load();
  assert.equal(library.summary("a")?.title, "new");
  chosen.folder = sync;
  await library.exportToSync();
  assert.equal(await title(copy("a")), "new");
});

test("chats: the sync folder's newer chats are written by the owner while it is the writer", async (t) => {
  const { sync, kesherd, owned, at, copy } = await setup(t);
  const chosen: { folder?: string } = {};
  const library = owned(() => chosen.folder);
  await library.load();
  await library.saveConversation(chat("mine"));
  await mkdir(join(sync, "KesherAI", "conversations"), { recursive: true });
  await writeFile(copy("theirs"), JSON.stringify(chat("theirs")));
  chosen.folder = sync;
  kesherd.writes = 0;
  await library.importFromSync();
  assert.equal(kesherd.writes, 1);
  await assert.rejects(readFile(at("theirs")), /ENOENT/, "the fake wrote nothing, and neither did the app");
});

test("chats: a kept change that could not be restored does not overwrite or bring back a later one", async (t) => {
  const { root, plain, at } = await setup(t);
  const unsaved = join(root, "unsaved");
  await mkdir(unsaved, { recursive: true });
  for (const id of ["saved", "deleted"]) {
    await writeFile(join(unsaved, `${id}.json`), JSON.stringify(chat(id, { title: "kept" })));
    // A folder in the file's place: the restore fails.
    await mkdir(join(at(id), "in the way"), { recursive: true });
  }
  await writeFile(join(unsaved, "broken.json"), "{");
  const library = plain();
  await library.load().catch(() => undefined);
  for (const id of ["saved", "deleted"]) await rm(at(id), { recursive: true });
  await library.saveConversation(chat("saved", { title: "later" }));
  await library.saveConversation(chat("broken", { title: "later" }));
  await library.deleteConversation("deleted");
  const next = plain();
  await next.load();
  assert.equal(next.summary("saved")?.title, "later");
  assert.equal(next.summary("broken")?.title, "later");
  assert.equal(next.summary("deleted"), undefined);
});

test("chats: the restore leaves a newer chat of another computer in the sync folder", async (t) => {
  const { root, sync, plain, at, copy } = await setup(t);
  const unsaved = join(root, "unsaved");
  await mkdir(unsaved, { recursive: true });
  await mkdir(join(sync, "KesherAI", "conversations"), { recursive: true });
  await mkdir(join(root, "conversations"), { recursive: true });
  await writeFile(join(unsaved, "a.json"), JSON.stringify(chat("a", { title: "kept", updatedAt: "2026-02-01T00:00:00.000Z" })));
  await writeFile(at("a"), JSON.stringify(chat("a", { title: "old" })));
  await writeFile(copy("a"), JSON.stringify(chat("a", { title: "other computer", updatedAt: "2026-03-01T00:00:00.000Z" })));
  const library = plain(sync);
  await library.importFromSync();
  await library.load();
  assert.equal(await title(copy("a")), "other computer");
  assert.equal(library.summary("a")?.title, "other computer");
  assert.equal(await title(join(unsaved, "a.replaced.json")), "kept");
});

test("chats: the text for the owner is not built while the app is the writer", async (t) => {
  const { dir, root } = await setup(t);
  const library = new Library(root, () => undefined, kesherdChats(dir, () => undefined));
  await library.load();
  let reads = 0;
  const message = { role: "user", get content() { return `${++reads}`; } };
  await library.saveConversation(chat("a", { messages: [message] as never }));
  assert.equal(reads, 1);
});

test("chats: a kept copy that cannot be written does not stop the tries", async (t) => {
  const { dir } = await setup(t);
  let tries = 0;
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: "test-token-0123456789" }, fetch: async (_url, init) => new Response("{}", { status: init?.method === "POST" && !tries++ ? 503 : 200 }) });
  const done = await kesherdChats(dir, source, [1]).save("a", async () => "{}", true, async () => Promise.reject(new Error("the disk is full")));
  assert.notEqual(done, "local");
  assert.equal(tries, 2);
});

test("chats: a file under another name, such as a sync conflict's copy, is read as before", async (t) => {
  const { sync, plain, at } = await setup(t);
  const library = plain(sync);
  await library.load();
  await mkdir(join(sync, "KesherAI", "conversations"), { recursive: true });
  await writeFile(join(sync, "KesherAI", "conversations", "a (1).json"), JSON.stringify(chat("a")));
  await library.importFromSync();
  await library.load();
  await library.exportToSync();
  assert.equal(library.summary("a")?.title, "a");
  await assert.rejects(readFile(at("a")), /ENOENT/);
});
