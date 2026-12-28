/**
 * CP1.6 (docs/RUST_TASKS.md): a recording of uploads, imports and search hits of chats as the TypeScript does them
 * today. The real server on a new data folder, a scripted model, and exports made up here (chat-scripted.ts).
 *
 * Writes `chat-imports.jsonl`; `packages/core/src/chat-imports.scenarios.test.ts` holds it to the TypeScript. One line
 * per part: `upload` (an export sent, previewed and committed), `direct` (an export in one request, a phone chat, this
 * computer's other apps), `files` (a file in pieces, a document or a table, a chat between people) and `search`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-imports.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The data folder: `imports/` (an upload until it is committed or dropped), the chats, a chat's folder
 *   (`imported/<n>/` and uploaded pieces), `people-chats/`, the documents, sheets, personas and knowledge bases.
 * - The free disk space (an upload leaves 2 GB free), the zip reader, this computer's home and app-data folders (other
 *   apps' chats), the default chat model (imported chats take it), `isLocalRequest`.
 * - The model turn, only for the chats made here to be searched.
 * - Time zone (WhatsApp's times are local; UTC here), random ids and the clock.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { strToU8, zipSync } from "../../../packages/core/node_modules/fflate/esm/index.mjs";
import { record, settle, steps, type Obj, type World } from "./chat-scripted.js";

/** 2020-03-01T08:00:00Z, the made-up exports' first moment. */
const T0 = 1_583_049_600;
const iso = (hours: number) => new Date((T0 + hours * 3600) * 1000).toISOString();

/** A ChatGPT export: a chat with a picture and an edited message, a plain one, custom instructions. */
function chatgpt(): Obj[] {
  const m = (role: string, content: unknown, hours: number) => ({ author: { role }, content, create_time: T0 + hours * 3600 });
  const words = (role: string, text: string, hours: number) => m(role, { content_type: "text", parts: [text] }, hours);
  return [
    {
      conversation_id: "example-picture", title: "Example sketch", create_time: T0, update_time: T0 + 3600, current_node: "a1",
      mapping: {
        r: { parent: null, children: ["ctx"], message: null },
        ctx: { parent: "r", children: ["u1", "u2"], message: { ...m("user", { content_type: "user_editable_context", user_profile: "", user_instructions: "Answer with examples." }, 0), metadata: { is_visually_hidden_from_conversation: true } } },
        u1: { parent: "ctx", children: ["a1"], message: m("user", { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer", asset_pointer: "file-service://file-Ex12" }, "What is in this example picture?"] }, 0) },
        a1: { parent: "u1", children: [], message: words("assistant", "A lighthouse, drawn as an example.", 1) },
        u2: { parent: "ctx", children: [], message: words("user", "Never mind the picture", 2) },
      },
    },
    { conversation_id: "example-plain", title: "Garden plan", create_time: T0 + 86_400, current_node: "a", mapping: { u: { parent: null, children: ["a"], message: words("user", "Which herbs grow in shade?", 24) }, a: { parent: "u", children: [], message: words("assistant", "Mint and parsley grow in shade.", 25) } } },
  ];
}

const claude = () => [
  { uuid: "example-claude-1", name: "Lighthouse names", created_at: iso(48), updated_at: iso(49), chat_messages: [{ sender: "human", text: "Name an example lighthouse.", created_at: iso(48) }, { sender: "assistant", text: "The Example Point lighthouse.", created_at: iso(49) }] },
];

async function tree(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (at: string, prefix: string) => {
    for (const e of (await readdir(at, { withFileTypes: true }).catch(() => [])).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.isDirectory()) await walk(join(at, e.name), `${prefix}${e.name}/`);
      else out[`${prefix}${e.name}`] = await readFile(join(at, e.name), "utf8");
    }
  };
  await walk(dir, "");
  return out;
}

/** The chats there are, without what a chat of its own would add, in a fixed order. */
const listed = (all: Obj[]) => all.map(({ id, title, kind, modelId, createdAt, updatedAt, importedFrom, branchOf, projectId }) => ({ id, title, kind, modelId, createdAt, updatedAt, importedFrom, branchOf, projectId })).sort((a, b) => ((a.title as string) < (b.title as string) ? -1 : 1));

async function upload(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const project = (await w.call("POST", "/api/projects", { name: "Example imports" })).reply as { id: string };
  const zip = Buffer.from(zipSync({ "conversations.json": strToU8(JSON.stringify(chatgpt())), "file-Ex12-sketch.png": strToU8("example picture bytes"), "user.json": strToU8("{}") }));
  const send = async (why: string, name: string, data: Buffer, query = "") => {
    const r = await w.call("POST", `/api/import/upload${query}`, data, undefined, { "content-type": "application/x-kesher-import", "x-file-name": encodeURIComponent(name) });
    list.push({ why, method: "POST", url: `/api/import/upload${query}`, name, status: r.status, reply: r.reply });
    return r.reply as { token: string; chats: Array<{ key: string }> };
  };
  await send("not an export", "example.json", Buffer.from('{"hello":"example"}'));
  await send("an empty file", "empty.json", Buffer.alloc(0));
  await ask("nothing waits", "POST", "/api/import/preview", {});
  const first = await send("a zip", "example export.zip", zip);
  await ask("the preview left open", "POST", "/api/import/preview", {});
  await ask("its preview again", "POST", "/api/import/preview", { token: first.token });
  await ask("an unknown upload", "POST", "/api/import/preview", { token: "no-such-upload" });
  await ask("into a project that is not there", "POST", "/api/import/commit", { token: first.token, projectId: "no-such-project" });
  await ask("an unknown upload", "POST", "/api/import/commit", { token: "no-such-upload" });
  await ask("one chat and the instructions", "POST", "/api/import/commit", { token: first.token, keys: [first.chats.map((c) => c.key).find((k) => k.includes("picture"))], personas: [0], projectId: project.id });
  await ask("the upload is gone", "POST", "/api/import/commit", { token: first.token });
  const second = await send("the same zip again", "example export.zip", zip);
  await ask("all of it", "POST", "/api/import/commit", { token: second.token, personas: [0] });
  const dropped = await send("another", "claude.json", Buffer.from(JSON.stringify(claude())));
  await ask("dropped", "DELETE", `/api/import/upload?token=${dropped.token}`);
  await ask("nothing waits", "POST", "/api/import/preview", {});
  const chats = (await w.call("GET", "/api/conversations")).reply as Obj[];
  await ask("the chats", "GET", "/api/conversations", undefined, undefined, listed);
  const events: Obj[] = [];
  for (const c of listed(chats)) events.push({ title: c.title, events: (await w.get(c.id as string)).events });
  const personas = (await w.server.services.personas.list()).filter((p) => p.instructions === "Answer with examples.").map((p) => ({ name: p.name, instructions: p.instructions }));
  const picture = chats.find((c) => c.title === "Example sketch")!;
  const manager = w.server.services.conversations;
  const folder = manager.workspaceOf(w.server.services.library.listConversations().find((c) => c.id === picture.id)!)!;
  return { steps: list, events, personas, uploadsLeft: await readdir(join(w.dir, "data", "imports")).catch(() => []), chatFolder: await tree(folder) };
}

async function direct(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  await ask("not an export", "POST", "/api/import/chats", { data: { hello: "example" } });
  await ask("an empty list", "POST", "/api/import/chats", { data: [] });
  await ask("an HTML file with no activity", "POST", "/api/import/chats", { html: "<html><body>example</body></html>" });
  await ask("into a project that is not there", "POST", "/api/import/chats", { data: claude(), projectId: "no-such-project" });
  await ask("an export", "POST", "/api/import/chats", { data: claude() });
  await ask("the same again", "POST", "/api/import/chats", { data: claude() });
  await ask("a phone chat", "POST", "/api/import/phone-chat", { id: "example-phone", title: "From an example phone", messages: [{ role: "user", content: "hello" }, { role: "assistant", content: "Hi." }, { role: "system", content: "left out" }] }, "phone", (r) => r);
  await ask("a phone chat with nothing in it", "POST", "/api/import/phone-chat", { id: "example-phone", messages: [] }, "phone");
  await ask("how many of each", "GET", "/api/import/chats/counts");
  await ask("remove which", "DELETE", "/api/import/chats");
  await ask("from another device", "DELETE", "/api/import/chats?source=claude", undefined, "phone");
  await ask("remove one app's", "DELETE", "/api/import/chats?source=claude");
  await ask("how many after", "GET", "/api/import/chats/counts");
  for (const app of ["jan", "claude-code"]) {
    await ask(`${app}: from another device`, "GET", `/api/import/${app}`, undefined, "phone");
    await ask(`${app}: nothing here`, "GET", `/api/import/${app}`);
  }
  await ask("jan: nothing to bring", "POST", "/api/import/jan", {});
  await ask("claude-code: no such session", "POST", "/api/import/claude-code", { file: join(w.dir, "no-such-session.jsonl") });
  return { steps: list };
}

async function files(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const id = await w.chat();
  const piece = async (why: string, query: string, bytes: string, of = id) => {
    const url = `/api/conversations/${of}/files/piece?${query}`;
    const r = await w.call("POST", url, Buffer.from(bytes), undefined, { "content-type": "application/octet-stream" });
    list.push({ why, method: "POST", url, bytes, status: r.status, reply: r.reply });
  };
  const q = (name: string, index: number, total: number, size: number) => `name=${name}&upload=example-upload-1&index=${index}&total=${total}&size=${size}`;
  await piece("no such chat", q("example.png", 0, 1, 3), "abc", "no-such-chat");
  await piece("a kind the editors do not take", q("example.exe", 0, 1, 3), "abc");
  await piece("a bad upload id", "name=example.png&upload=x&index=0&total=1&size=3", "abc");
  await piece("a place past the end", q("example.png", 2, 2, 3), "abc");
  await piece("an empty piece", q("example.png", 0, 1, 3), "");
  await piece("the first of two", q("example.png", 0, 2, 11), "hello ");
  await piece("the last", q("example.png", 1, 2, 11), "world");
  await piece("a size that does not add up", q("other.png", 0, 1, 99), "short");
  const folder = w.server.services.conversations.workspaceOf(w.server.services.library.listConversations().find((c) => c.id === id)!)!;
  const uploaded = await tree(folder);

  const doc = async (why: string, name: string, text: string) => ask(why, "POST", "/api/import", { name, data: Buffer.from(text).toString("base64") });
  await doc("no bytes", "example.md", "");
  await doc("a kind that cannot be brought in", "example.bin", "x");
  await doc("a text with nothing in it", "example.txt", "  \n ");
  await doc("a Markdown document", "Example notes.md", "# Example\n\nA few words.\n");
  await doc("a table", "Example prices.csv", "item,price\napple,2\n\"pear, ripe\",3\n");

  const people = (why: string, body: Obj) => ask(why, "POST", "/api/import/people-chat", body);
  const whatsapp = "13/03/2020, 10:15 - Example One: Shall we meet at the example library?\n13/03/2020, 10:16 - Example Two: Yes, at noon.\nBring the book.\n02/04/2020, 09:00 - Example One: Done.\n";
  await people("no messages", { source: "whatsapp", text: "example" });
  await people("a WhatsApp chat", { source: "whatsapp", title: "Example plans", text: whatsapp });
  await people("the same chat again", { source: "whatsapp", title: "Example plans", text: whatsapp });
  await people("an Instagram thread", { source: "instagram", parts: [{ title: "Example thread", messages: [{ sender_name: "Example Two", timestamp_ms: (T0 + 7200) * 1000, content: "See you." }, { sender_name: "Example One", timestamp_ms: (T0 + 3600) * 1000, photos: [{}] }] }] });
  return { steps: list, uploaded, peopleChats: await tree(join(w.dir, "data", "people-chats")) };
}

async function search(w: World): Promise<Obj> {
  const { list, ask } = steps(w);
  const hits = (why: string, query: string) => ask(why, "GET", `/api/conversations/search?${query}`);
  await hits("no chats yet", "q=lighthouse");
  await w.call("POST", "/api/import/chats", { data: chatgpt() });
  await w.call("POST", "/api/import/chats", { data: claude() });
  const q = (text: string) => `q=${encodeURIComponent(text)}`;
  await hits("no words", "q=%20");
  await hits("a word in an answer and in a title", q("lighthouse"));
  await hits("one hit only", `${q("lighthouse")}&limit=1`);
  await hits("a limit that is not a number", `${q("shade")}&limit=x`);
  await hits("two words", q("herbs shade"));
  await hits("nothing matches", q("zebra"));
  // Chats written here: Hebrew with a prefix, and a temporary chat that search leaves out.
  for (const [body, text] of [[{}, "איפה הספרייה לדוגמה?"], [{ incognito: true }, "a zebra in a temporary chat"]] as const) {
    const id = await w.chat(body);
    w.script.push({ text: "An example answer." });
    await w.call("POST", `/api/conversations/${id}/messages`, { text });
    await w.idle(id);
    await settle(20);
  }
  await hits("a Hebrew word without its prefix", q("ספרייה"));
  await hits("temporary chats are left out", q("zebra"));
  const removed = (await w.call("GET", `/api/conversations/search?${q("herbs")}`)).reply as Array<{ id: string }>;
  await w.call("DELETE", `/api/conversations/${removed[0]!.id}`);
  await hits("a deleted chat", q("herbs"));
  return { steps: list };
}

await record("chat-imports", [["upload", upload], ["direct", direct], ["files", files], ["search", search]]);
