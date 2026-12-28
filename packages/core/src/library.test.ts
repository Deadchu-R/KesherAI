import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation } from "@kesher/shared";
import { Library } from "./library.js";

/** A chat big enough to be encoded in slices and gzipped (both give the event loop turns while it saves). */
function bigChat(id: string, title: string): Conversation {
  const messages = Array.from({ length: 20_000 }, (_, i) => ({ role: "user", content: `message ${i} ${"x".repeat(80)}` }));
  return { id, title, messages, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() } as unknown as Conversation;
}

async function onDisk(dir: string, id: string): Promise<{ title?: string } | undefined> {
  const path = join(dir, "conversations", `${id}.json`);
  if (!existsSync(path)) return undefined;
  const buf = await readFile(path);
  return JSON.parse(buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8")) as { title?: string };
}

test("Library: a slow older save of a chat never lands after a newer one (security scan 07.12, round 2)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-library-"));
  const lib = new Library(dir, () => undefined);
  const slow = lib.saveConversation(bigChat("c1", "old"));
  const fast = lib.saveConversation({ ...bigChat("c1", "new"), messages: [] } as unknown as Conversation);
  await Promise.all([slow, fast]);
  assert.equal((await onDisk(dir, "c1"))?.title, "new");
});

test("Library: a delete waits for a save in progress, so the chat does not come back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-library-"));
  const lib = new Library(dir, () => undefined);
  const save = lib.saveConversation(bigChat("c2", "doomed"));
  const del = lib.deleteConversation("c2");
  await Promise.all([save, del]);
  assert.equal(await onDisk(dir, "c2"), undefined);
});

test("shownChats lists from memory without asking kesherd, with a chat put into the folder by hand", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-shown-"));
  let asked = 0;
  const owner = { summaries: async () => (asked++, undefined), save: async () => "local" as const, remove: async () => "local" as const, patch: async () => "local" as const, holds: () => false };
  const library = new Library(dir, () => undefined, owner);
  await library.load();
  await writeFile(join(dir, "conversations", "byhand.json"), JSON.stringify({ id: "byhand", title: "t", updatedAt: "2026-01-01T00:00:00Z", messages: [], events: [] }));
  assert.deepEqual((await library.shownChats()).map((c) => c.id), ["byhand"]);
  assert.equal(asked, 0);
});
