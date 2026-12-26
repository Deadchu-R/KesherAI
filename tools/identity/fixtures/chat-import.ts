/**
 * Golden lines for kesherd's chat import (port/library_import.rs): a real app saves made-up imported chats, and each
 * line holds the input, the answer and the chat files written; `cargo test` (library_import_tests.rs) does the same
 * through `ChatStore` on its own folder. The made-up folder is written as `{DIR}`.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { ImportedChat } from "../../../packages/core/src/chat-import.js";
import { createKesherServer } from "../../../packages/core/src/server.js";
import { writeGolden } from "../golden.mjs";

const root = (await mkdtemp(join(tmpdir(), "kesher-golden-"))).replaceAll("\\", "/");
const home = `${root}/home`;
await mkdir(`${home}/inside`, { recursive: true });
await mkdir(`${root}/code`);
await writeFile(`${root}/file.txt`, "x");
process.env.HOME = home;
process.env.USERPROFILE = home;

const server = await createKesherServer({ dataDir: `${root}/data`, autodetect: false, pluginRoots: [] });
const app = server.app;

const folder = join(server.services.paths.library, "conversations");
const files = async () => {
  const out = new Map<string, string>();
  for (const name of (await readdir(folder).catch(() => [] as string[])).sort()) {
    if (!name.endsWith(".json")) continue;
    const bytes = await readFile(join(folder, name));
    out.set(name.slice(0, -5), (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString("utf8"));
  }
  return out;
};

const cases: Array<Record<string, unknown>> = [];
let before = await files();
/** What changed on disk since the last call. */
const changed = async () => {
  const after = await files();
  const written = [...after].filter(([id, text]) => before.get(id) !== text).map(([id, text]) => ({ id, text }));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  before = after;
  return { written, removed };
};
/** Equal times would leave the list's order to chance. */
const pause = () => new Promise((r) => setTimeout(r, 4));

const at = "2025-03-01T10:00:00.000Z";
const said = (role: "user" | "assistant", text: string, when?: string) => ({ role, text, ...(when ? { at: when } : {}) });
const chat = (source: ImportedChat["source"], originalId: string, extra: Partial<ImportedChat> = {}): ImportedChat => ({ source, originalId, title: `${source} ${originalId}`, createdAt: at, messages: [said("user", "שלום")], ...extra });
const imports = async (chats: ImportedChat[], projectId: string | null = null) => {
  await pause();
  const out = await server.services.conversations.importChats(chats, projectId);
  cases.push({ op: "import", chats, projectId, modelId: server.services.conversations.defaultChatModel() ?? "", out: JSON.stringify(out), ...(await changed()) });
};

// The same original id in each app gives its own chat; a project takes it.
for (const source of ["chatgpt", "claude", "gemini", "openwebui", "lmstudio", "jan"] as const) await imports([chat(source, "same")], source === "jan" ? "p1" : null);
// Messages: one role twice is joined for the model, turns are counted, a time per message, an empty text, no messages.
await imports([
  chat("claude", "turns", { messages: [said("assistant", "first", "2025-03-01T10:00:01.000Z"), said("assistant", "", "2025-03-01T10:00:02.000Z"), said("user", "a"), said("user", "b \"q\"\n\\ 😀"), said("assistant", "c")] }),
  chat("claude", "empty", { messages: [] }),
]);
// Titles are cut; branches are marked, name their parent's title, and one whose parent is not imported its own.
const long = "כותרת ארוכה מאוד ".repeat(12);
await imports([
  chat("chatgpt", "root", { title: long, messages: [said("user", "q"), said("assistant", "one")] }),
  chat("chatgpt", "b1", { title: long, branchOf: { originalId: "root", seq: 2 }, root: "root" }),
  chat("chatgpt", "b2", { title: "short", branchOf: { originalId: "root", seq: 1 }, root: "root" }),
  chat("chatgpt", "orphan", { title: long, branchOf: { originalId: "gone", seq: 3 }, root: "gone" }),
]);
// A coding session continues in its folder only when it is there and is not the whole home folder.
for (const [name, workspace] of [["code", `${root}/code`], ["inside", `${home}/inside`], ["home", home], ["missing", `${root}/missing`], ["file", `${root}/file.txt`], ["none", ""]] as const) {
  await imports([chat("claude", `folder-${name}`, { workspace })]);
}
// Twice in one import and once more: skipped, never written over. An import of nothing.
await imports([chat("jan", "twice"), chat("jan", "twice", { title: "other" })]);
await imports([chat("jan", "twice", { title: "again" }), chat("jan", "new")]);
await imports([]);

// The phone: a long id and title are cut, only the last 200 messages are kept, and a long message is cut.
const phone = async (body: unknown) => {
  await pause();
  const res = await app.inject({ method: "POST", url: "/api/import/phone-chat", payload: body as object });
  cases.push({ op: "phone", body, status: res.statusCode, out: res.body, ...(await changed()) });
};
await phone({ id: "i".repeat(90), title: ` ${"ט".repeat(130)} `, messages: [{ role: "user", content: "hi" }] });
await phone({ id: "many", messages: Array.from({ length: 205 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}` })) });
await phone({ messages: [{ role: "user", content: "y".repeat(20_005) }] });
await phone({ id: "x", title: "   ", messages: [] });
await phone({ id: "x" });

// The counts, and removing one app's chats.
const ask = async (op: string, method: "GET" | "DELETE", url: string, extra: Record<string, unknown> = {}) => {
  await pause();
  const res = await app.inject({ method, url });
  cases.push({ op, ...extra, status: res.statusCode, out: res.body, ...(await changed()) });
};
await ask("counts", "GET", "/api/import/chats/counts");
for (const source of ["claude", "phone", "lmstudio", ""]) await ask("remove", "DELETE", `/api/import/chats?source=${source}`, { source });
await ask("counts", "GET", "/api/import/chats/counts");

await app.close();
await rm(root, { recursive: true, force: true });
writeGolden("chat-import", cases.map((c) => JSON.parse(JSON.stringify(c).replaceAll(root, "{DIR}"))));
process.exit(0);
