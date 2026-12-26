/**
 * Golden lines for kesherd's chat store (store/chats.rs): the app's `Library` saves, saves over and deletes made-up
 * chats on one folder, and after each step the files and lists it has are written down; `cargo test` does the same
 * steps on its own folder through `ChatStore`. A long filler is written as `<fill>` to keep the fixture small.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { Conversation } from "@kesher/shared";
import { Library } from "../../../packages/core/src/library.js";
import { writeGolden } from "../golden.mjs";

const FILL = "שורה 😀 of a long chat\n";
const COUNT = 4_000;
const long = JSON.stringify(FILL.repeat(COUNT)).slice(1, -1);
const short = (text: string) => text.replaceAll(long, "<fill>");

const dir = await mkdtemp(join(tmpdir(), "kesher-golden-"));
const library = new Library(dir, () => undefined);
await library.load();
const cases: unknown[] = [{ fill: FILL, count: COUNT }];

/** The folder and the lists as the app has them now; `step` is what led there. */
const record = async (step: Record<string, unknown>) => {
  const files: unknown[] = [];
  for (const name of (await readdir(join(dir, "conversations"))).sort()) {
    const bytes = await readFile(join(dir, "conversations", name));
    const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
    files.push({ name, gzip, text: short((gzip ? gunzipSync(bytes) : bytes).toString("utf8")) });
  }
  const lists = [undefined, null, "p1"].map((p) => library.listConversations(p));
  cases.push({ ...step, files, all: lists[0], loose: lists[1], p1: lists[2] });
};
// `applyRemote` writes a chat as given (the same write as a save, which only stamps `updatedAt` first).
const save = async (chat: Record<string, unknown>) => {
  await library.applyRemote("conversations", chat as unknown as Conversation);
  await record({ op: "save", chat: short(JSON.stringify(chat)) });
};
const remove = async (id: string) => {
  await library.deleteConversation(id);
  await record({ op: "delete", id });
};
const chat = (id: string, projectId: string | null, day: number, text: string) => ({
  id,
  title: `שיחה ${id}`,
  projectId,
  updatedAt: `2026-05-0${day}T00:00:00.000Z`,
  messages: [{ role: "user", content: text }],
  events: [{ type: "user", text }],
});

await save(chat("a", "p1", 1, "hi"));
await save(chat("b", null, 2, "a\tb\u2028\\"));
await save(chat("big", "p1", 3, FILL.repeat(COUNT)));
// Equal times: by id, whatever order they were saved or their file names sort in.
await save(chat("t-b", null, 3, "same time"));
await save(chat("t", null, 3, "same time"));
await save(chat("a", null, 4, "moved out of the project, with more said"));
await save(chat("big", "p1", 5, "small again"));
await remove("b");
await remove("never-there");
await rm(dir, { recursive: true, force: true });
writeGolden("chat-replay", cases);
