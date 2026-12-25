import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { Conversation } from "@kesher/shared";
import { ChatSaveError, kesherdChats, type ChatOwnerClient } from "./kesherd-chats.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Library } from "./library.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd chats "));
  t.after(() => rm(dir, { recursive: true, force: true }));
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

test("chats: kesherd's files are the ones the app writes", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const [theirs, ours, sync, ourSync] = [await folder(t), await folder(t), await folder(t), await folder(t)];
  await writeFile(join(theirs, "config.json"), JSON.stringify({ syncFolder: sync }));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(theirs)) }, stdio: "ignore" });
  t.after(() => void child.kill());
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)) break;
    await new Promise((r) => setTimeout(r, 50));
  }

  let written = 0;
  let local = 0;
  const client = kesherdChats(theirs, () => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } }));
  const counted = (answer: Awaited<ReturnType<ChatOwnerClient["save"]>>) => (answer === "local" ? local++ : written++, answer);
  const owner: ChatOwnerClient = { save: async (...a) => counted(await client.save(...a)), remove: async (id) => counted(await client.remove(id)) };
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
});
