/**
 * Golden lines for kesherd's K39 library (port/library_history_ops.rs): the app's own route handlers, over the app's
 * own session and manager methods, answer made-up requests; each line keeps the state, the request, and what came of
 * it (status, headers, body, events added, what the model was told, what was saved or sent).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { AgentSession } from "../../../packages/agent/src/session.js";
import { ConversationManager } from "../../../packages/core/src/conversations.js";
import { libraryRoutes } from "../../../packages/core/src/routes/library.js";
import { writeGolden } from "../golden.mjs";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- made-up stand-ins for the services
type Any = any;

/** Anything the registration touches and no case uses. */
const nothing = (): Any => new Proxy(function () {}, { get: (_t, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => "" : nothing()), apply: () => nothing() });
const partial = (real: Record<string, unknown>): Any => new Proxy(real, { get: (t, k: string) => (k in t ? t[k] : nothing()) });

const handlers = new Map<string, Any>();
const app: Any = new Proxy({}, { get: (_t, method: string) => (path: string, handler: Any) => handlers.set(`${method} ${path}`, handler) });
let world: Any = {};
const services = partial({ paths: { root: "/tmp/kesher-k39-none" }, conversations: partial(Object.fromEntries(["open", "goalOf", "setGoal", "restoreCheckpoint", "branch", "saveNow"].map((k) => [k, (...a: unknown[]) => world.manager[k](...a)]))), library: partial({ getConversation: async (id: string) => world.chats[id] }) });
await libraryRoutes(app, services);

const NOW = "2026-05-01T00:00:00.000Z";
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a: Any[]) {
    super(...((a.length ? a : [NOW]) as [Any]));
  }
  static override now = () => new RealDate(NOW).getTime();
} as Any;

/** The app's session and manager over plain state; `log` collects what a request changed. */
function make(state: Any) {
  const log: Any = { pushed: [], said: [], saved: [], sent: [] };
  const messages = structuredClone(state.messages ?? []);
  const events = [...structuredClone(state.events ?? []), ...(state.grants ?? []).map((path: string) => ({ type: "access", path }))];
  const before = events.length;
  const had = messages.length;
  const session: Any = Object.assign(Object.create(AgentSession.prototype), {
    statusValue: state.busy ? "running" : "idle",
    messages,
    events,
    changes: structuredClone(state.changes ?? []),
    runs: new Map(structuredClone(state.runs ?? [])),
    workspace: state.workspace,
    held: undefined,
    emit: () => true,
    contextTokens: state.contextTokens ?? 32000,
    charsPerToken: state.charsPerToken ?? 4,
    systemPrompt: state.systemPrompt ?? "",
    hooks: undefined,
    untrustedUser: () => undefined,
    basePrompt: () => state.basePrompt ?? "",
    specs: () => state.specs ?? [],
    model: async () => ({ text: state.reply ?? "", toolCalls: [] }),
  });
  const conversation = state.chat;
  const manager: Any = Object.assign(Object.create(ConversationManager.prototype), {
    goals: new Map(state.goals ?? []),
    open: async (id: string) => (conversation && id === conversation.id ? { session, conversation } : undefined),
    saveNow: async () => void log.saved.push("now"),
    send: async (id: string, text: string) => void log.sent.push({ id, text }),
    checkpointFolders: () => state.folders ?? [],
    deps: {
      library: { saveConversation: async (c: Any) => (log.saved.push({ ...c, updatedAt: NOW }), { ...c, updatedAt: NOW }) },
      checkpoints: state.noStores ? undefined : { has: async (key: string, part: string) => !!state.commits?.[key]?.includes(part), restore: async (key: string, folder: string, part: string) => void log.sent.push({ key, folder, part }) },
      gameCheckpoints: state.noStores ? undefined : { get: async (id: string) => state.games?.[id], restore: async (id: string) => ({ restored: state.games[id].restored, skipped: state.games[id].skipped }) },
    },
  });
  world = { manager, chats: conversation ? { [conversation.id]: conversation } : {} };
  return { log, finish: () => {
    log.pushed = events.slice(before).map(({ seq: _s, at: _a, ...e }: Any) => e);
    log.said = messages.slice(had).map((m: Any) => m.content);
    return log;
  }, session, manager };
}

const cases: unknown[] = [];
/** One request against one state. */
async function run(op: string, state: Any, route: string, request: { params?: Any; query?: Any; body?: Any; local?: boolean }, extra: Any = {}) {
  const made = make(state);
  const headers: Record<string, string> = {};
  let status = 200;
  const reply: Any = { code: (c: number) => ((status = c), reply), header: (k: string, v: string) => ((headers[k] = v), reply), type: (v: string) => ((headers["content-type"] = v), reply), send: (b: unknown) => b };
  const local = request.local !== false;
  const req = { params: request.params ?? { id: "c" }, query: request.query ?? {}, body: request.body, ip: local ? "127.0.0.1" : "10.0.0.9", headers: { host: "localhost" } };
  const out = await handlers.get(route)(req, reply);
  const effects = made.finish();
  // A made branch has a random id: the fixture names it.
  const text = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v)).replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/g, "new-id");
  cases.push({ op, state, request: { ...request, local }, ...extra, status, headers, out: text(out), effects: JSON.parse(text(effects)) });
}

const R = "/api/conversations/:id";
const user = (seq: number, text: string) => ({ type: "user", text, seq, at: NOW });
const assistant = (seq: number, text: string) => ({ type: "assistant", turn: 1, text, seq, at: NOW });

// ---------- export ----------
const MARKDOWN = [
  "# Title\n## Sub `code` **bold** *italic* [a link](https://x.test/a?b=1&c=\"2\") <tag>",
  "- one\n- two **unclosed\n1. first\n2) second\n\n> quoted *x*\n>tight\n",
  "```js\nconst a = `x`; // **not bold**\n```\nafter\n```\nunclosed fence\n- not a list",
  "a * b * c, ** , ``, `a``b`, *a**b*, ***both***, [x](ftp://no) [y](http:) [](http://e) [z](https://e )",
  "####### seven\n###### six\n#no space\n  -  indented\n\t12. tabbed\n+ plus\r\nwin\r\n\nline\u2028sep\n- item\u2029tail",
  "שלום עולם, זו תשובה בעברית עם `code` באנגלית.",
  "مرحبا **بالعالم**",
  "emoji 😀 *😀* `😀` [😀](https://e/😀)",
];
let seed = 7;
const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
const BITS = ["*", "**", "`", "```", "[", "]", "(", ")", "http:", "https://", " ", " ", "\n", "\n", "-", "+", "#", ">", "1.", "a", "ב", "&", "<", "\"", "😀", "\t", "\u00a0", "\r", "\u2028", "."];
const noise = () => Array.from({ length: 5 + random(60) }, () => BITS[random(BITS.length)]).join("");
const chatOf = (title: string, texts: string[]) => ({
  id: "c",
  title,
  modelId: title.length % 2 ? "" : "local:m",
  createdAt: "2026-03-04T05:06:07.000Z",
  events: texts.flatMap((t, i) => [user(i * 4 + 1, t), { type: "tool_call", name: "read_file", seq: i * 4 + 2, at: NOW }, { type: "tool_call", name: "read_file", seq: i * 4 + 3, at: NOW }, assistant(i * 4 + 4, i % 3 === 2 ? "  \n " : [...texts].reverse()[i]!)]),
});
const date = { he: new RealDate("2026-03-04T05:06:07.000Z").toLocaleString("he-IL"), en: new RealDate("2026-03-04T05:06:07.000Z").toLocaleString("en-GB") };
const exported = async (chat: Any, query: Any) => run("export", { chat }, `get ${R}/export`, { query }, { date });
for (const [i, md] of MARKDOWN.entries()) for (const format of ["md", "html"]) await exported(chatOf(`Chat ${i} ${md.slice(0, 20)}`, [md, "ok"]), { format });
for (let i = 0; i < 300; i++) await exported(chatOf(noise(), [noise(), noise(), noise()]), { format: i % 2 ? "html" : "md" });
await exported(chatOf('  a/b\\c:d*e?f"g<h>i|j\u0001k   l  ', ["hi"]), { format: "html", print: "1", download: "1" });
await exported(chatOf("///", ["שלום"]), { download: "1", print: "" });
await exported(chatOf("שם ארוך ".repeat(20) + "'()!~", ["x"]), { download: "yes" });
await exported(undefined, {});

// ---------- branch ----------
const history = [
  user(1, "first"),
  { type: "tool_call", name: "read_file", seq: 2, at: NOW },
  { type: "tool_result", name: "read_file", ok: true, output: "line one\n\n\t line two " + "x".repeat(400), seq: 3, at: NOW },
  { type: "tool_result", name: "run", ok: false, output: "boom", seq: 4, at: NOW },
  assistant(5, "did it"),
  assistant(6, "and more"),
  { type: "answer", text: "yes", seq: 7, at: NOW },
  { type: "compacted", upTo: 2, summary: "short", seq: 8, at: NOW },
  { type: "status", status: "idle", seq: 0, at: NOW },
  user(9, "second"),
  assistant(10, "   "),
  assistant(11, "answer two"),
];
const base = (extra: Any = {}) => ({ chat: { id: "c", title: "A chat ↳2", projectId: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", modelId: "m", messages: [{ role: "user", content: "old" }], events: [], ...extra }, events: history });
for (const body of [{ seq: 1 }, { seq: 5 }, { seq: 11 }, { seq: 9, text: "  second, edited  " }, { seq: 1, text: "new start" }, { seq: 5, text: "not mine" }, { seq: 99 }, { seq: 0 }, { seq: 1.5 }, {}, { seq: 9, text: "   " }]) await run("branch", base(), `post ${R}/branch`, { body });
await run("branch", base({ branchOf: { id: "z", seq: 1, title: "z" }, pinned: true }), `post ${R}/branch`, { body: { seq: 11 } });
await run("branch", base(), `post ${R}/branch`, { params: { id: "gone" }, body: { seq: 1 } });

// ---------- context and compact ----------
const long = (n: number, c: string) => c.repeat(n);
const talk = [{ role: "user", content: "read the files" }];
const toolEvents: Any[] = [user(1, "read the files")];
for (let i = 0; i < 12; i++) talk.push({ role: "assistant", content: "", toolCalls: [{ id: `t${i}`, name: "read_file", arguments: { path: `f${i % 3}` } }] } as Any, { role: "tool", content: long(2000 + i * 100, "abcde "[i % 6]!), toolCallId: `t${i}`, toolName: "read_file" } as Any, ...(i % 4 === 3 ? [{ role: "user", content: `next ${i}` }] : []));
const specs = [{ name: "read_file", description: "Reads", inputSchema: { type: "object", properties: { path: { type: "string" } } } }];
for (const [contextTokens, extra] of [[200000, {}], [2000, {}], [2000, { events: [...toolEvents, { type: "compacted", upTo: 1, summary: "earlier", seq: 2, at: NOW }] }], [10, {}], [3000, { events: [...toolEvents, { type: "tool_pin", callId: "t1", pinned: true, seq: 2, at: NOW }] }]] as Array<[number, Any]>)
  await run("context", { chat: { id: "c" }, messages: talk, events: toolEvents, specs, contextTokens, basePrompt: "Base\n\nrest", systemPrompt: "Base", ...extra }, `get ${R}/context`, {});
await run("context", { chat: { id: "c" }, messages: [], events: [] }, `get ${R}/context`, {});
await run("context", { chat: { id: "c" } }, `get ${R}/context`, { params: { id: "gone" } });
const two = [{ role: "user", content: "one" }, { role: "assistant", content: "a" }, { role: "user", content: "two" }];
await run("compact", { chat: { id: "c" }, messages: two, events: [], reply: "  what happened  " }, `post ${R}/compact`, {});
await run("compact", { chat: { id: "c" }, messages: two, events: [], reply: "  " }, `post ${R}/compact`, {});
await run("compact", { chat: { id: "c" }, messages: two, events: [], busy: true }, `post ${R}/compact`, {});
await run("compact", { chat: { id: "c" }, messages: two.slice(0, 1), events: [] }, `post ${R}/compact`, {});
await run("compact", { chat: { id: "c" }, messages: two, events: [{ type: "compacted", upTo: 2, summary: "s", seq: 1, at: NOW }] }, `post ${R}/compact`, {});

// ---------- goal ----------
const goals = [["c", { goal: "old", rounds: 3 }]];
for (const body of [{ goal: "  tests pass  " }, { goal: "" }, {}, { goal: "g".repeat(2100) }]) {
  await run("goal-set", { chat: { id: "c" } }, `post ${R}/goal`, { body });
  await run("goal-set", { chat: { id: "c" }, goals }, `post ${R}/goal`, { body });
}
await run("goal-set", { chat: { id: "c" } }, `post ${R}/goal`, { params: { id: "gone" }, body: { goal: "x" } });
await run("goal-get", { chat: { id: "c" } }, `get ${R}/goal`, {});
await run("goal-get", { chat: { id: "c" }, goals }, `get ${R}/goal`, {});

// ---------- access ----------
// A fixed folder, so both sides find the same paths; POSIX only.
const dir = "/tmp/kesher-k39-fixture";
rmSync(dir, { recursive: true, force: true });
mkdirSync(`${dir}/sub`, { recursive: true });
writeFileSync(`${dir}/a.txt`, "a");
for (const [path, grants, local] of [[`${dir}/a.txt`, [], true], [`${dir}/sub/../a.txt`, [`${dir}/a.txt`], true], [`${dir}/sub/`, [], true], [`${dir}/none`, [], true], [`${dir}/a.txt`, [], false]] as Array<[string, string[], boolean]>)
  await run("access", { chat: { id: "c" }, grants }, `post ${R}/access`, { body: { path }, local });
await run("access", { chat: { id: "c" } }, `post ${R}/access`, { params: { id: "gone" }, body: { path: dir } });
rmSync(dir, { recursive: true, force: true });

// ---------- undo and runs: the files are written before each case and read after it ----------
const sha = (t: string | null) => (t === null ? "none" : createHash("sha1").update(t).digest("hex"));
const lines = (n: number, tag: string) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join("\n") + "\n";
const before = lines(30, "row");
const after = before.replace("row 2\n", "row two\n").replace("row 25\n", "row twenty five\nand more\n");
const tree = { "a.txt": after, "new.txt": "made\n", "sub/b.txt": "changed since\n" };
const runFiles = { files: [{ path: `${dir}/a.txt`, before, after: sha(after) }, { path: `${dir}/new.txt`, before: null, after: sha("made\n") }, { path: `${dir}/sub/b.txt`, before: "old b\n", after: sha("as the run left it\n") }] };
const work = { chat: { id: "c" }, workspace: dir, runs: [["r", runFiles]], changes: [{ path: `${dir}/new.txt`, before: null }, { path: `${dir}/a.txt`, before }], messages: [], events: [] };
async function onFiles(op: string, state: Any, route: string, request: Any, files: Record<string, string> = tree) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(`${dir}/sub`, { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(`${dir}/${name}`, text);
  await run(op, state, route, request, { files });
  (cases.at(-1) as Any).left = Object.fromEntries(Object.keys(tree).filter((n) => existsSync(`${dir}/${n}`)).map((n) => [n, readFileSync(`${dir}/${n}`, "utf8")]));
}
const P = { id: "c", run: "r" };
await onFiles("undo", work, `post ${R}/undo`, {});
await onFiles("undo", { ...work, changes: [{ path: `${dir}/new.txt`, before: null }] }, `post ${R}/undo`, {});
await onFiles("undo", { ...work, changes: [] }, `post ${R}/undo`, {});
await onFiles("undo", { ...work, busy: true }, `post ${R}/undo`, {});
await onFiles("undo", work, `post ${R}/undo`, { params: { id: "gone" } });
await onFiles("run-diff", work, `get ${R}/runs/:run/diff`, { params: P });
await onFiles("run-diff", work, `get ${R}/runs/:run/diff`, { params: { id: "c", run: "none" } });
for (const body of [{}, { force: true }, { path: "a.txt" }, { path: "sub/b.txt" }, { path: "sub/b.txt", force: true }, { path: "new.txt" }, { path: "other" }, { path: "a.txt", hunk: 0 }, { path: "a.txt", hunk: 1 }, { path: "a.txt", hunk: 9 }, { path: "new.txt", hunk: 0 }, { path: "other", hunk: 0 }])
  await onFiles("run-undo", work, `post ${R}/runs/:run/undo`, { params: P, body });
await onFiles("run-undo", work, `post ${R}/runs/:run/undo`, { params: P, body: {} }, { "a.txt": after, "new.txt": "made\n", "sub/b.txt": "as the run left it\n" });
await onFiles("run-undo", { ...work, runs: [["r", { files: [runFiles.files[0]] }]] }, `post ${R}/runs/:run/undo`, { params: P, body: { path: "a.txt", hunk: 0 } }, { "a.txt": before.replace("row 2\n", "row two\n") });
await onFiles("run-undo", { ...work, busy: true }, `post ${R}/runs/:run/undo`, { params: P, body: {} });
rmSync(dir, { recursive: true, force: true });

// ---------- checkpoints ----------
const [a, b, x] = ["a".repeat(40), "b".repeat(40), "c".repeat(40)];
const g = "01234567-89ab-cdef-0123-456789abcdef";
const stores = { chat: { id: "c" }, folders: [{ key: "k1", folder: "/one" }, { key: "k2", folder: "/two" }], commits: { k1: [a], k2: [b] }, games: { [g]: { id: g, chatId: "c", restored: 2, skipped: 1 } } };
for (const cp of [a, b, x, `g:${g}`, "g:" + "f".repeat(36), "nope", "A".repeat(40), `${a}+${b}`]) await run("restore", stores, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp } });
await run("restore", { ...stores, games: { [g]: { id: g, chatId: "other", restored: 1, skipped: 0 } } }, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp: `g:${g}` } });
await run("restore", { ...stores, games: { [g]: { id: g, chatId: "c", restored: 4, skipped: 0 } } }, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp: `g:${g}` } });
await run("restore", { ...stores, busy: true }, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp: a } });
await run("restore", { ...stores, folders: [] }, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp: a } });
await run("restore", { ...stores, noStores: true }, `post ${R}/checkpoints/:cp/restore`, { params: { id: "c", cp: `g:${g}` } });
await run("restore", stores, `post ${R}/checkpoints/:cp/restore`, { params: { id: "gone", cp: a } });

writeGolden("library-history", cases);
process.exit(0);
