import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { Conversation } from "@kesher/shared";
import { ChatSaveError, kesherdChats, type ChatOwnerClient } from "./kesherd-chats.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Library } from "./library.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd chats "));
  t.after(() => removeAfterKesherd(dir));
  return dir;
}

const chat = (id: string, more: Partial<Conversation> = {}): Conversation => ({ id, projectId: null, title: "שיחה 😀", kind: "chat", modelId: "m", mode: "ask", messages: [], events: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...more }) as Conversation;

test("chats: the app writes only while it is the owner", async (t) => {
  const dir = await folder(t);
  const file = join(dir, "library", "conversations", "a.json");
  let on = true;
  let answer: () => Response = () => new Response("{}");
  const posted: string[] = [];
  const fake: typeof fetch = async (_url, init) => {
    if (init?.method === "GET" || !init?.method) return new Response('{"ok":true}');
    posted.push(String((init.headers as Record<string, string>)["x-kesher-seq"]));
    return answer();
  };
  const source = (): KesherdPortOptions | undefined => (on ? { enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: fake } : undefined);
  const library = new Library(join(dir, "library"), () => undefined, kesherdChats(dir, source, [1, 1]));
  await library.load();

  answer = () => new Response("{}", { status: 503 });
  await assert.rejects(library.saveConversation(chat("a")), ChatSaveError);
  assert.deepEqual(posted, ["1", "1", "1"], "the same command, sent again");
  await assert.rejects(readFile(file), /ENOENT/, "the app did not write it too");
  assert.equal((await library.getConversation("a"))?.id, "a", "kept, and read from there");
  // A later command was already done: nothing to do.
  answer = () => new Response("{}", { status: 409 });
  await library.saveConversation(chat("a"));
  await assert.rejects(readFile(file), /ENOENT/);

  // The setting off stops kesherd: the app writes, and stays the writer.
  on = false;
  await library.saveConversation(chat("a"));
  assert.equal((JSON.parse(await readFile(file, "utf8")) as Conversation).id, "a");
  on = true;
  posted.length = 0;
  await library.deleteConversation("a");
  assert.deepEqual([posted, await readdir(join(dir, "library", "conversations"))], [[], []]);
});

test("chats: no kesherd at the first write leaves the app the writer for the run", async (t) => {
  const dir = await folder(t);
  let asked = 0;
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: async () => (asked++, new Response("{}", { status: 404 })) });
  const library = new Library(join(dir, "library"), () => undefined, kesherdChats(dir, source));
  await library.load();
  await library.saveConversation(chat("a"));
  await library.saveConversation(chat("a"));
  assert.equal(asked, 1);
  assert.ok((await library.getConversation("a"))?.id);
});

test("chats: what a dead kesherd did not confirm is written at the next start", async (t) => {
  const dir = await folder(t);
  const root = join(dir, "library");
  const at = (name: string) => join(root, "conversations", `${name}.json`);
  const plain = () => new Library(root, () => undefined);
  const first = plain();
  await first.load();
  await first.saveConversation(chat("a", { title: "old" }));
  await first.saveConversation(chat("gone"));

  let dead = false;
  const fake: typeof fetch = async (_url, init) => {
    if (!init?.method || init.method === "GET") return new Response('{"ok":true}');
    if (dead) throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    return new Response("{}");
  };
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: fake });
  const library = new Library(root, () => undefined, kesherdChats(dir, source, []));
  await library.load();
  await library.saveConversation(chat("confirmed"));
  dead = true;
  await assert.rejects(library.saveConversation(chat("a", { title: "first" })), ChatSaveError);
  await assert.rejects(library.saveConversation(chat("a", { title: "new" })), ChatSaveError);
  await assert.rejects(library.saveConversation(chat("b")), ChatSaveError);
  await assert.rejects(library.deleteConversation("gone"), ChatSaveError);
  // The app closing puts a live chat aside without asking kesherd.
  await library.keep(chat("live"));
  assert.match(await readFile(at("a"), "utf8"), /"old"/, "the chat files were left alone");
  assert.deepEqual((await readdir(join(root, "unsaved"))).sort(), ["a.json", "b.json", "gone.deleted", "live.json"]);

  const next = plain();
  await next.load();
  assert.equal((await next.getConversation("a"))?.title, "new");
  assert.ok((await next.getConversation("b")) && (await next.getConversation("live")));
  assert.equal(await next.getConversation("gone"), undefined);
  await assert.rejects(readFile(at("gone")), /ENOENT/);
  assert.deepEqual(await readdir(join(root, "unsaved")), []);
});

test("chats: a confirmed save drops the kept copy", async (t) => {
  const dir = await folder(t);
  let fails = 1;
  const fake: typeof fetch = async (_url, init) => new Response("{}", { status: init?.method === "POST" && fails-- > 0 ? 503 : 200 });
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: fake });
  const library = new Library(join(dir, "library"), () => undefined, kesherdChats(dir, source, [1]));
  await library.load();
  await library.saveConversation(chat("a"));
  assert.deepEqual(await readdir(join(dir, "library", "unsaved")), []);
});

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

/** A library file's text, unpacked, with the times of this run replaced. */
async function text(path: string): Promise<{ packed: boolean; text: string }> {
  const bytes = await readFile(path);
  const packed = bytes[0] === 0x1f;
  return { packed, text: (packed ? gunzipSync(bytes) : bytes).toString("utf8").replace(/"updatedAt":"20[^"]*"/, '"updatedAt":"T"') };
}

test("chats: kesherd's list is used only when it agrees with the app's memory", async (t) => {
  const dir = await folder(t);
  let list: unknown;
  let asked: string[] = [];
  let posts = 200;
  const fake: typeof fetch = async (url, init) => {
    if (String(url).includes("/store/chat-summaries/")) return asked.push(String(url)), new Response(JSON.stringify(list));
    return new Response('{"ok":true}', { status: init?.method === "POST" || init?.method === "DELETE" ? posts : 200 });
  };
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: fake });
  const library = new Library(join(dir, "library"), () => undefined, kesherdChats(dir, source, []));
  await library.load();
  await library.saveConversation(chat("a"));
  await library.saveConversation(chat("b", { projectId: "p" }));
  const own = library.listConversations();
  const theirs = own.map((c) => ({ ...c, title: "from kesherd" }));
  const titles = async (project?: string | null) => (await library.conversationList(project)).map((c) => c.title);

  list = theirs;
  assert.deepEqual(await titles(), ["from kesherd", "from kesherd"]);
  assert.deepEqual(await titles("p"), ["from kesherd"]);
  // A deleted chat it still names, one it lacks, one twice, an older time: the app's own list.
  for (const bad of [[...theirs, { ...theirs[0]!, id: "gone" }], theirs.slice(1), [theirs[0], theirs[0]], theirs.map((c) => ({ ...c, updatedAt: "2020" })), { error: "no" }]) {
    list = bad;
    assert.deepEqual(await library.conversationList(), own, JSON.stringify(bad));
  }
  // A removal takes only what both lists give, whatever kesherd's says of a chat.
  list = own.map((c) => ({ ...c, test: true }));
  assert.deepEqual(await library.chatsToRemove((chats) => chats.filter((c) => c.test).map((c) => c.id)), []);
  assert.deepEqual(await library.chatsToRemove((chats) => chats.map((c) => c.id)), own.map((c) => c.id));
  // While a change waits to be saved, kesherd is not asked.
  posts = 503;
  await assert.rejects(library.saveConversation(chat("a", { title: "unsaved" })), ChatSaveError);
  list = library.listConversations().map((c) => ({ ...c, title: "from kesherd" }));
  asked = [];
  assert.ok((await titles()).includes("unsaved"));
  assert.deepEqual(asked, []);
});

test("chats: a delete kesherd did not confirm stays deleted when the files are read again", async (t) => {
  const dir = await folder(t);
  const fake: typeof fetch = async (_url, init) => new Response("{}", { status: init?.method === "DELETE" ? 503 : 200 });
  const source = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: fake });
  const plain = new Library(join(dir, "library"), () => undefined);
  await plain.load();
  await plain.saveConversation(chat("a"));
  const library = new Library(join(dir, "library"), () => undefined, kesherdChats(dir, source, []));
  await library.load();
  await assert.rejects(library.deleteConversation("a"), ChatSaveError);
  // As when the sync folder is changed.
  await library.load();
  assert.equal(library.summary("a"), undefined);
});

for (const [name, run] of [["import", (l: Library) => l.importFromSync()], ["export", (l: Library) => l.exportToSync()]] as const) {
  test(`chats: a sync folder ${name} during a delete on its way does not copy the chat back`, async (t) => {
    const [dir, sync] = [await folder(t), await folder(t)];
    const root = join(dir, "library");
    const at = (top: string) => join(top, "conversations", "a.json");
    const copy = at(join(sync, "KesherAI"));
    const before = new Library(root, () => sync);
    await before.load();
    await before.saveConversation(chat("a"));
    // The owner as kesherd deletes: the chat's file first, the sync folder's copy a moment later.
    let release = () => {};
    let removed = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const half = new Promise<void>((r) => (removed = r));
    const owner: ChatOwnerClient = {
      save: async (id, text) => (await writeFile(at(root), await text()), {}),
      remove: async () => {
        await rm(at(root));
        removed();
        await gate;
        await rm(copy);
        return { sync };
      },
      summaries: async () => undefined,
      holds: () => true,
    };
    const library = new Library(root, () => sync, owner);
    await library.load();
    const gone = library.deleteConversation("a");
    await half;
    const synced = run(library);
    // The sync has its turns while the delete is still on its way.
    await new Promise((r) => setTimeout(r, 100));
    release();
    await Promise.all([gone, synced]);
    await assert.rejects(readFile(at(root)), /ENOENT/, "no copy in the library");
    await assert.rejects(readFile(copy), /ENOENT/, "no copy in the sync folder");
    await library.load();
    assert.equal(library.summary("a"), undefined);
  });
}

test("chats: a sync folder import during a project's delete does not bring the project back", async (t) => {
  const [dir, sync] = [await folder(t), await folder(t)];
  const root = join(dir, "library");
  for (let i = 0; i < 20; i++) {
    const library = new Library(root, () => sync);
    await library.load();
    await library.saveProject({ id: "p", name: "n", updatedAt: "" } as never);
    await Promise.all([library.deleteProject("p"), library.importFromSync()]);
    await library.load();
    assert.equal(library.getProject("p"), undefined);
    await assert.rejects(readFile(join(root, "projects", "p.json")), /ENOENT/);
  }
});

test("chats: kesherd's files are the ones the app writes", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const [theirs, ours, sync, ourSync] = [await folder(t), await folder(t), await folder(t), await folder(t)];
  await writeFile(join(theirs, "config.json"), JSON.stringify({ syncFolder: sync }));
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(theirs)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  let written = 0;
  let local = 0;
  const client = kesherdChats(theirs, () => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } }));
  const counted = (answer: Awaited<ReturnType<ChatOwnerClient["save"]>>) => (answer === "local" ? local++ : written++, answer);
  const owner: ChatOwnerClient = { save: async (...a) => counted(await client.save(...a)), remove: async (...a) => counted(await client.remove(...a)), patch: (...a) => client.patch(...a), summaries: (files) => client.summaries(files), holds: () => client.holds() };
  const libraries = [new Library(join(theirs, "library"), () => sync, owner), new Library(join(ours, "library"), () => ourSync)];
  for (const l of libraries) await l.load();

  // Over 1 MB and over the packing size, with half a surrogate pair (a tool's output cut inside an emoji).
  const big = chat("big", { messages: [{ role: "user", content: `cut \ud83d end " \\ \n }{ ${"א".repeat(700_000)}` }], events: [{ updatedAt: "inner", n: 1.5e21 }] } as never);
  for (const l of libraries) {
    await l.saveConversation(chat("small"));
    const saved = await l.saveConversation(big);
    assert.equal(l.summary("big")!.updatedAt, saved.updatedAt);
    assert.equal((await l.getConversation("big"))!.updatedAt, saved.updatedAt, "the file carries the stamp the caller got");
    await l.applyRemote("conversations", chat("remote"));
  }
  const at = (root: string, id: string) => join(root, "conversations", `${id}.json`);
  for (const id of ["small", "big", "remote"]) assert.deepEqual(await text(at(join(theirs, "library"), id)), await text(at(join(ours, "library"), id)), id);
  for (const id of ["small", "big"]) assert.deepEqual(await text(at(join(sync, "KesherAI"), id)), await text(at(join(ourSync, "KesherAI"), id)), `${id} in the sync folder`);
  assert.ok((await text(at(join(theirs, "library"), "big"))).packed);

  for (const l of libraries) await l.deleteConversation("small");
  assert.deepEqual((await readdir(join(theirs, "library", "conversations"))).sort(), ["big.json", "remote.json"]);
  assert.deepEqual(await readdir(join(sync, "KesherAI", "conversations")), ["big.json"]);
  assert.deepEqual([written, local], [4, 0], "kesherd did every write");

  // A patch of a closed chat writes what the app writes when it sets the same members and saves.
  const changes = { title: `שם " \\ }] חדש`, projectId: "p", web: { only: ["docs.example.org"] }, bar: undefined, toolsOff: ["mcp:x"], thinking: "high", debate: undefined, runOn: "here", test: true, pinned: true, archived: true };
  const patched = await libraries[0]!.patchConversation("remote", changes);
  assert.ok(patched, "kesherd did the patch");
  assert.equal(JSON.stringify(patched), JSON.stringify(libraries[0]!.summary("remote")));
  await libraries[1]!.saveConversation({ ...(await libraries[1]!.getConversation("remote"))!, ...(changes as Partial<Conversation>) });
  assert.deepEqual(await text(at(join(theirs, "library"), "remote")), await text(at(join(ours, "library"), "remote")), "patched");
  assert.deepEqual(await text(at(join(sync, "KesherAI"), "remote")), await text(at(join(ourSync, "KesherAI"), "remote")), "patched, in the sync folder");
  assert.equal(await libraries[0]!.patchConversation("remote", { title: "cut \ud83d" }), undefined, "left to the app");
  assert.equal(await libraries[0]!.patchConversation("none", { title: "x" }), undefined);
  assert.equal(await libraries[1]!.patchConversation("remote", { title: "x" }), undefined, "the app is the writer");

  // The list kesherd holds is the app's, byte for byte, after each kind of write.
  const library = libraries[0]!;
  let used = 0;
  const same = async (step: string) => {
    for (const project of [undefined, null, "p"]) {
      const list = await library.conversationList(project);
      assert.equal(JSON.stringify(list), JSON.stringify(library.listConversations(project)), step);
      if (list[0] && list[0] !== library.summary(list[0].id)) used++;
    }
  };
  await same("first ask");
  await library.saveConversation(chat("new", { projectId: "p", title: `cut \ud83d "}]\\ שם` }));
  await same("save");
  for (const id of ["t-b", "t"]) await library.applyRemote("conversations", chat(id));
  await same("equal times");
  // A file put there by hand is listed at once, by both.
  await writeFile(join(theirs, "library", "conversations", "by-hand.json"), JSON.stringify(chat("by-hand")));
  await same("added by hand");
  assert.ok((await library.conversationList()).some((c) => c.id === "by-hand"));
  const pick = (chats: { id: string }[]) => chats.map((c) => c.id);
  assert.deepEqual(await library.chatsToRemove(pick), pick(library.listConversations()));
  await library.deleteConversation("big");
  await same("delete");
  assert.ok(!(await library.conversationList()).some((c) => c.id === "big"));
  assert.ok(used >= 8, `kesherd's answer was the one given (${used})`);
});

test("chats: a chat file added by hand is listed at once, a deleted one put back too", async (t) => {
  const dir = await folder(t);
  const library = new Library(join(dir, "library"), () => undefined);
  await library.load();
  await library.saveConversation(chat("a"));
  const at = (name: string) => join(dir, "library", "conversations", `${name}.json`);
  await writeFile(at("b"), JSON.stringify(chat("b")));
  // Not chats: a copy under another name, and half a file (read again once it is whole).
  await writeFile(at("a-copy"), JSON.stringify(chat("a")));
  await writeFile(at("half"), '{"id":"half"');
  const ids = async () => (await library.conversationList()).map((c) => c.id).sort();
  assert.deepEqual(await ids(), ["a", "b"]);
  assert.equal((await library.getConversation("b"))?.id, "b");
  await new Promise((r) => setTimeout(r, 20));
  await writeFile(at("half"), JSON.stringify(chat("half")));
  assert.deepEqual(await ids(), ["a", "b", "half"]);
  await library.deleteConversation("b");
  assert.deepEqual(await ids(), ["a", "half"]);
  await writeFile(at("b"), JSON.stringify(chat("b")));
  assert.deepEqual(await ids(), ["a", "b", "half"]);
});
