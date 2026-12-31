/** Golden lines for kesherd's reading of ZIP exports (port/library_readers.rs scan_file): made-up ZIPs and what the app reads from them. */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strToU8, zipSync, type Zippable } from "../../../packages/core/node_modules/fflate/esm/index.mjs";
import { ExportReader, type ImportedChat } from "../../../packages/core/src/chat-import.js";
import { scanImportFile } from "../../../packages/core/src/import-stream.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
Date.now = () => 1_790_000_000_000;
const cases: unknown[] = [];
const dir = await mkdtemp(join(tmpdir(), "kesher-golden-"));

const said = (role: string, text: string) => ({ author: { role }, content: { content_type: "text", parts: [text] }, create_time: 1_766_000_000 });
const chatgpt = (id: string, text: string) => ({ conversation_id: id, title: "שלום " + id, create_time: 1_766_000_000, current_node: "a", mapping: { u: { id: "u", children: ["a"], message: said("user", text) }, a: { id: "a", parent: "u", children: [], message: said("assistant", "כן.") } } });
const claude = [{ uuid: "c-1", name: "Picnic", created_at: "2025-12-01T10:00:00Z", chat_messages: [{ sender: "human", text: "Plan a picnic", created_at: "2025-12-01T10:00:01Z" }, { sender: "assistant", text: "Sure.", created_at: "2025-12-01T10:00:02Z" }] }];
const projects = [{ uuid: "p-1", name: " Garden ", prompt_template: " Talk about plants. " }];
const openwebui = [{ id: "ow-1", created_at: 1_766_200_000, chat: { title: "Tea", history: { currentId: "1", messages: { "1": { role: "user", content: "Green?" } } } } }];
const gemini = [{ header: "Gemini Apps", title: "Prompted מה השעה", time: "2025-12-03T21:15:00Z", safeHtmlItem: [{ html: "<p>one</p>" }] }];

const file = (value: unknown) => strToU8(JSON.stringify(value));
const exports: Array<{ name: string; entries: Zippable }> = [
  { name: "chatgpt", entries: { "conversations.json": file([chatgpt("1", "hi")]), "user.json": file({ id: "me" }), "readme.txt": strToU8("no chats here") } },
  { name: "claude with projects", entries: { "conversations.json": file(claude), "projects.json": file(projects), "users.json": file([]) } },
  { name: "claude stored", entries: { "projects.json": [file(projects), { level: 0 }], "conversations.json": [file(claude), { level: 0 }] } },
  { name: "openwebui", entries: { "conversations.json": file(openwebui) } },
  { name: "gemini takeout", entries: { Takeout: { "My Activity": { "Gemini Apps": { "MyActivity.json": file(gemini) } } }, "archive_browser.html": strToU8("<html></html>") } },
  { name: "several parts", entries: { "conversations-1.json": [file([chatgpt("2", "two")]), { level: 0 }], "conversations-0.json": file([chatgpt("1", "one")]), "conversations-10.json": file([chatgpt("3", "three")]) } },
  { name: "not json", entries: { "conversations.json": strToU8("hello, not JSON") } },
  { name: "cut json", entries: { "conversations.json": strToU8(`[${JSON.stringify(claude[0])},{"chat_messages":[`) } },
  { name: "hebrew names", entries: { "ייצוא/שיחות/conversations.json": file([chatgpt("4", "עברית")]), "ייצוא/תמונה.png": new Uint8Array([1, 2, 3]) } },
  { name: "no chats", entries: { "notes.txt": strToU8("x") } },
];
for (const e of exports) {
  const bytes = zipSync(e.entries, { mtime: new Date("2025-12-01T12:00:00Z") });
  const path = join(dir, "export.zip");
  await writeFile(path, bytes);
  const chats: ImportedChat[] = [];
  const reader = new ExportReader((c) => chats.push(c), "day");
  let out: string;
  try {
    const scan = await scanImportFile(path, reader);
    out = JSON.stringify({ source: reader.source ?? null, chats, personas: reader.personas, broken: scan.broken });
  } catch {
    out = "error";
  }
  cases.push({ name: e.name, zip: Buffer.from(bytes).toString("base64"), out });
}
writeGolden("chat-readers-zip", cases);
await rm(dir, { recursive: true, force: true });
