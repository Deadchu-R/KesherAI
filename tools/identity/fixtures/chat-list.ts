/** Golden lines for kesherd's chat list (store/chats.rs): made-up chat files and what `listConversations` answers. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeJson, Library } from "../../../packages/core/src/library.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const dir = await mkdtemp(join(tmpdir(), "kesher-golden-"));
await mkdir(join(dir, "conversations"), { recursive: true });
const file = async (name: string, chat: Record<string, unknown>) => {
  const text = JSON.stringify(chat);
  await writeFile(join(dir, "conversations", `${name}.json`), await encodeJson(chat));
  cases.push({ name, text });
};
const at = (day: number) => `2026-05-0${day}T00:00:00.000Z`;
await file("b", { id: "b", title: "שיחה", projectId: "p1", updatedAt: at(2), messages: [{ role: "user", content: "hi" }], events: [] });
await file("a", { id: "a", projectId: null, title: "same time", updatedAt: at(2), messages: [], extra: { messages: "kept inside" } });
await file("c", { id: "c", title: "no project member", updatedAt: at(3), messages: [] });
await file("d", { id: "d", title: "old", projectId: "p1", updatedAt: at(1), events: [{ type: "x" }], messages: [] });
await file("no-id", { title: "left out", updatedAt: at(4), messages: [] });
const library = new Library(dir, () => undefined);
await library.load();
for (const project of [undefined, null, "p1", "none-such"] as const)
  cases.push({ all: project === undefined, project: project ?? null, out: library.listConversations(project) });
await rm(dir, { recursive: true, force: true });
writeGolden("chat-list", cases);
