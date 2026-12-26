/** Golden lines for kesherd's chat export readers (port/library_readers.rs): made-up exports and what the app reads from them. */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExportReader, geminiHtmlToActivity, htmlToText, readJanThreads, type GeminiSplit, type ImportedChat } from "../../../packages/core/src/chat-import.js";
import { sessionToChat, toolLine } from "../../../packages/core/src/claude-code-import.js";
import { ImportSessions } from "../../../packages/core/src/import-session.js";
import { JsonItemSplitter, scanImportFile } from "../../../packages/core/src/import-stream.js";
import { writeGolden } from "../golden.mjs";

const NOW = 1_790_000_000_000;
Date.now = () => NOW;
const cases: unknown[] = [];
const dir = await mkdtemp(join(tmpdir(), "kesher-golden-"));
/** The zone's offset in December and in June of the made-up dates, in minutes. */
const zones = { UTC: 0, "Etc/GMT-3": 180, "Etc/GMT+9": -540 } as const;
const inZone = (zone: keyof typeof zones) => {
  process.env.TZ = zone;
  return zones[zone];
};

const node = (id: string, parent: string | undefined, children: string[], message?: unknown) => [id, { id, parent, children, ...(message ? { message } : {}) }] as const;
const said = (role: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({ author: { role }, content: { content_type: "text", parts }, create_time: 1_766_000_000.25, ...extra });
const chatgpt = {
  conversation_id: "conv-1",
  title: "",
  create_time: 1_766_000_000,
  update_time: 1_766_000_900,
  current_node: "a2",
  mapping: Object.fromEntries([
    node("root", undefined, ["ctx"]),
    node("ctx", "root", ["u1"], { author: { role: "system" }, content: { content_type: "user_editable_context", user_profile: " I grow herbs. ", user_instructions: "Answer briefly." } }),
    node("u1", "ctx", ["a1", "a2"], said("user", ["How do I water basil? ".repeat(5), { content_type: "image_asset_pointer", asset_pointer: "file-service://file-Ab12" }], { metadata: { attachments: [{ id: "file-Ab12", name: "leaf.png" }, { id: "file-Cd34" }, { name: "no id" }] } })),
    node("a1", "u1", [], said("assistant", ["Every day."])),
    node("a2", "u1", ["code", "hidden", "tool"], said("assistant", ["In the morning.", { text: "A second part." }])),
    node("code", "a2", [], { author: { role: "assistant" }, content: { content_type: "code", language: "unknown", text: " print(1) \n" } }),
    node("hidden", "a2", [], said("user", ["secret"], { metadata: { is_visually_hidden_from_conversation: true } })),
    node("tool", "a2", ["end"], said("tool", [{ content_type: "image_asset_pointer", asset_pointer: "sediment://file_0000ff" }])),
    node("end", "tool", [], said("user", ["  Thanks!  "], { create_time: undefined })),
  ]),
};
const chatgptNumbers = { create_time: 1_766_100_000.5, mapping: { "10": { message: said("user", ["ten"]), parent: "2", children: [] }, "2": { message: said("user", ["two"]), children: ["10", "3"] }, "3": { message: said("assistant", ["three"]), parent: "2", children: [] } } };
const claude = [
  {
    uuid: "c-1",
    name: "",
    created_at: "2025-12-01T10:00:00.123456Z",
    chat_messages: [
      { sender: "human", text: "Plan a picnic\nfor Sunday", created_at: "2025-12-01T10:00:01+02:00", attachments: [{ file_name: "list.txt", extracted_content: "bread" }, { file_name: "empty.txt" }], files: [{ file_name: "list.txt" }, { file_name: "map.pdf" }] },
      { sender: "assistant", content: [{ type: "text", text: "Sure." }, { type: "tool_use", input: { title: "Plan", type: "text/markdown", content: " - go \n" } }, { type: "tool_use", input: { language: "py", content: "x = 1" } }, { type: "tool_use", input: { type: "text/html", content: "<b>hi</b>" } }], created_at: "2025-12-01" },
      { sender: "other", text: "skipped" },
      { sender: "human", text: "  ", content: [] },
    ],
  },
  { uuid: "c-2", created_at: "2025-12-02T00:00:00Z", chat_messages: [] },
  { uuid: "p-1", name: " Garden ", prompt_template: " Talk about plants. " },
  { uuid: "p-2", prompt_template: "Talk about plants." },
];
const openwebui = [
  {
    id: "ow-1",
    created_at: 1_766_200_000,
    chat: {
      title: "Tea",
      params: { system: " Be calm. ", temperature: 0.7, top_p: 3 },
      history: {
        currentId: "3",
        messages: {
          "1": { role: "user", content: "Green or black?", timestamp: 1_766_200_001, files: [{ url: "data:image/jpeg;base64,AAAA" }, { name: "notes", file: { data: { content: "steep" } } }, { url: "data:;base64,BB" }] },
          "2": { role: "assistant", content: "Green.", parentId: "1" },
          "3": { role: "assistant", content: "Black.", parentId: "1" },
        },
      },
    },
  },
  { history: { messages: { a: { role: "user", content: "old form", childrenIds: [] } } }, system: "Old system." },
];
const lmstudio = {
  name: "",
  createdAt: 1_766_300_000_000,
  messages: [
    { versions: [{ role: "user", content: [{ type: "text", text: "Hello " }, { type: "text", text: "there" }, { type: "file", fileIdentifier: "f1" }] }], currentlySelected: 0 },
    { versions: [{ role: "assistant", steps: [{ type: "contentBlock", content: [{ type: "text", text: "First" }] }, { type: "toolStatus" }] }, { role: "assistant", content: "Second" }], currentlySelected: 1 },
    { role: "user", content: "plain row" },
    { versions: [], currentlySelected: 0 },
  ],
  perChatPredictionConfig: { fields: [{ key: "llm.prediction.systemPrompt", value: "Be kind." }, { key: "llm.prediction.temperature", value: 0.2 }, { key: "llm.prediction.topPSampling", value: { checked: true, value: 0.9 } }] },
};
const activity = (time: string, prompt: string, more: Record<string, unknown> = {}) => ({ header: "Gemini Apps", title: `Prompted ${prompt}`, time, ...more });
const gemini = [
  activity("2025-12-03T23:50:00.000Z", "late question", { safeHtmlItem: [{ html: "<p>Yes &amp; no</p><ul><li>a</li><li>b</li></ul><br/><br><br>end" }], attachedFiles: ["photo.png", ""] }),
  activity("2025-12-03T23:10:00.000Z", "earlier question"),
  activity("2025-12-04T00:05:00.000Z", "after midnight", { details: [{ name: "Response", value: "An <b>answer</b>" }] }),
  activity("2025-12-05T09:00:00.000Z", "named chat", { titleUrl: "https://gemini.google.com/app/c/abcdef123" }),
  activity("2025-12-06T09:00:00.000Z", "same chat", { titleUrl: "https://gemini.google.com/app/abcdef123" }),
  { header: "Bard", title: "Used something", details: [{ name: "request", value: " asked in details " }] },
  { header: "Search", title: "Prompted not this" },
];
const card = (header: string, body: string) => `<div class="outer-cell mdl-cell"><p class="mdl-typography--title">${header}<br></p>\n<div class="content-cell mdl-cell mdl-typography--body-1">${body}</div>\n <div class="content-cell mdl-typography--caption">x</div></div>\n`;
const html = `<html><body><div class="outer-cells">no</div>\n${card("Gemini Apps", "Prompted&nbsp;a<br>Dec 3, 2025, 9:15:00\u202fPM UTC<br><p>one</p><br/>two")}${card("Gemini Apps", "Prompted b<BR />3 Dec 2025, 21:00:05 GMT+02:00<br>three")}${card("Search", "Prompted no<br>Dec 3, 2025, 9:15:00 PM UTC<br>x")}${card("Gemini Apps", "Prompted c<br>Dec 2, 2025, 12:00:00 AM IST<br>four")}${card("Gemini Apps", "Prompted d<br>Nov 30, 2025, 1:02:03 PM EST<br>five")}${card("Gemini Apps", "שאלה<br>לא ידוע<br>תשובה")}${card("Gemini Apps", "no answer line<br>Dec 1, 2025, 10:00:00 AM")}<div class="outer-cell"><p class="mdl-typography--title">Bard</p><div class="content-cell mdl-typography--body-1">Prompted last<br>29 November 2025, 08:00:00 UTC</div></div></body></html>`;

const exports: Array<{ name: string; file: string; text: string; split?: GeminiSplit; zone?: keyof typeof zones }> = [
  { name: "chatgpt", file: "conversations.json", text: JSON.stringify([chatgpt, chatgptNumbers]) },
  { name: "claude", file: "conversations.json", text: `\uFEFF  ${JSON.stringify(claude)}` },
  { name: "nested lists", file: "x.json", text: JSON.stringify([[claude[0]], 5, "a {", { other: true }]) },
  { name: "openwebui", file: "owui.json", text: JSON.stringify(openwebui) },
  { name: "lmstudio", file: "My chat.Conversation.JSON", text: JSON.stringify(lmstudio) },
  { name: "gemini day", file: "MyActivity.json", text: JSON.stringify(gemini) },
  { name: "gemini gap", file: "MyActivity.json", text: JSON.stringify(gemini), split: "gap" },
  { name: "gemini one", file: "MyActivity.json", text: JSON.stringify(gemini), split: "one" },
  { name: "gemini day east", file: "MyActivity.json", text: JSON.stringify(gemini), zone: "Etc/GMT-3" },
  { name: "gemini html", file: "MyActivity.html", text: html },
  { name: "gemini html west", file: "MyActivity.html", text: html, zone: "Etc/GMT+9" },
  { name: "cut off", file: "c.json", text: `[${JSON.stringify(claude[0])},{"chat_messages":[` },
  { name: "broken element", file: "c.json", text: `[{"a":1,},${JSON.stringify(claude[0])}]` },
  { name: "not json", file: "c.txt", text: "hello" },
];
for (const e of exports) {
  const offset = inZone(e.zone ?? "UTC");
  const at = join(dir, "exports");
  await mkdir(at, { recursive: true });
  const path = join(at, e.file);
  await writeFile(path, e.text);
  const chats: ImportedChat[] = [];
  const reader = new ExportReader((c) => chats.push(c), e.split ?? "day");
  const scan = await scanImportFile(path, reader);
  cases.push({ kind: "export", ...e, split: e.split ?? "day", offset, out: JSON.stringify({ source: reader.source ?? null, chats, personas: reader.personas, broken: scan.broken }) });
}

const have = new Set(["c-1"]);
const { importedChatId } = await import("../../../packages/core/src/chat-import.js");
const sessions = new ImportSessions(join(dir, "uploads"), (id) => [...have].some((o) => importedChatId("claude", o) === id), (i) => i === "Talk about plants.");
for (const e of exports) {
  inZone("UTC");
  const token = await sessions.receive((async function* () { yield Buffer.from(e.text); })(), `C:\\made up\\${e.file}`);
  let out: string;
  try {
    // A chat with no name of its own is named after the upload, so the random token is masked everywhere.
    // (A persona's name is cut inside the token.)
    out = JSON.stringify(await sessions.preview(token, e.split ?? "day")).replaceAll(token, "T").replaceAll(token.slice(0, 28), "T…");
  } catch (err) {
    out = JSON.stringify({ status: (err as { statusCode: number }).statusCode, error: (err as Error).message });
  }
  cases.push({ kind: "preview", name: e.name, file: e.file, text: e.text, split: e.split ?? "day", out });
}

inZone("UTC");
for (const text of ["a<br>b< br />c<br\n>d</P><LI class=x>e</li></h3>f<li>g<>h<x\ny>i", "&amp;lt; &lt;b&gt; &quot;&#39;&#x27;&nbsp;", "\n\n\n\nx\n\n\n\ny <", "<linked>z", ""]) cases.push({ kind: "html", text, out: htmlToText(text) });
cases.push({ kind: "cards", text: html, out: JSON.stringify(geminiHtmlToActivity(html)) });

for (const pieces of [['[{"a":"}\\', '""},', ' [1,{"b":2}]', ",3]", "{}"], [' \n {"x":', '"y"} {"z":1}'], ['["a{b}"]'], ["[{", '"cut":'], ["nope"], ["\uFEFF[{}", "]"]]) {
  const items: unknown[] = [];
  const s = new JsonItemSplitter((i) => items.push(i));
  for (const p of pieces) s.push(p);
  s.end();
  cases.push({ kind: "split", pieces, out: JSON.stringify({ items, broken: s.broken, notJson: s.notJson }) });
}

const threads: Record<string, { thread?: string; messages?: string }> = {
  b: { thread: JSON.stringify({ id: "th-b", title: "Named", created: 1_766_000_000 }), messages: `${JSON.stringify({ role: "user", content: "hi", created_at: 1_766_000_001_000 })}\r\n\r\nnot json\n${JSON.stringify({ role: "assistant", content: [{ type: "text", text: { value: "a" } }, { text: "b" }, 7] })}\n${JSON.stringify({ role: "system", content: "no" })}\n` },
  a: { messages: JSON.stringify({ role: "user", content: " only words ".repeat(9), created: 5 }) },
  c: { thread: JSON.stringify({ created_at: "2025-12-01T00:00:00Z" }), messages: JSON.stringify({ role: "user", content: "c" }) },
  empty: { messages: "" },
};
for (const [name, f] of Object.entries(threads)) {
  await mkdir(join(dir, "threads", name), { recursive: true });
  if (f.thread !== undefined) await writeFile(join(dir, "threads", name, "thread.json"), f.thread);
  if (f.messages !== undefined) await writeFile(join(dir, "threads", name, "messages.jsonl"), f.messages);
}
cases.push({ kind: "jan", threads, out: JSON.stringify(await readJanThreads(join(dir, "threads"))) });

const line = (type: string, uuid: string, parentUuid: string | null, content: unknown, more: Record<string, unknown> = {}) => JSON.stringify({ type, uuid, parentUuid, message: { role: type, content }, timestamp: `2025-12-07T10:00:0${uuid.length}.000Z`, ...more });
const tools = [["Edit", { file_path: "/x/a.ts" }], ["NotebookEdit", { notebook_path: "/x/n.ipynb" }], ["Read", {}], ["Bash", { command: `ls  -la\n\t${"x".repeat(200)}` }], ["Grep", { pattern: "a.*" }], ["Task", { subagent_type: "helper" }], ["Task", {}], ["Task", { prompt: "do it" }], ["WebSearch", { query: "q" }], ["WebFetch", { url: "https://example.com" }], ["TodoWrite", {}], ["Other", 5]] as const;
for (const [name, input] of tools) cases.push({ kind: "tool", name, input: JSON.stringify(input), out: toolLine(name, input as Record<string, unknown>) });
const sessionTexts = [
  [
    JSON.stringify({ type: "summary", summary: " Old name " }),
    line("user", "u", null, "<command-name>/clear</command-name>", { cwd: "/work/one" }),
    line("user", "uu", "u", "  Fix the   garden app\nplease  "),
    line("assistant", "a", "uu", [{ type: "thinking", thinking: "no" }, { type: "text", text: "Looking." }, { type: "tool_use", name: "Read", input: { file_path: "a" } }]),
    line("assistant", "side", "a", "subagent", { isSidechain: true }),
    line("user", "tool", "a", [{ type: "tool_result", is_error: true }, { type: "tool_result" }, { type: "text", text: "<system-reminder>x" }], { cwd: "/work/two" }),
    "not json",
    "[1]",
  ],
  [line("user", "x", null, "old branch"), line("user", "yy", null, "new branch ".repeat(20)), JSON.stringify({ type: "ai-title", title: "From the model" })],
  [line("user", "x", "yy", "loop one"), line("assistant", "yy", "x", "loop two", { timestamp: undefined })],
  [line("user", "x", null, [{ type: "tool_result" }])],
  [""],
];
for (const lines of sessionTexts) {
  const parsed = lines.flatMap((l) => {
    try {
      const o = JSON.parse(l) as unknown;
      return o && typeof o === "object" ? [o as object] : [];
    } catch {
      return [];
    }
  });
  const file = "/home/made-up/.claude/projects/p/session-1.JSONL";
  cases.push({ kind: "session", text: lines.join("\r\n"), file, out: JSON.stringify(sessionToChat(parsed as never, file) ?? null) });
}
await rm(dir, { recursive: true, force: true });
writeGolden("chat-readers", cases);
