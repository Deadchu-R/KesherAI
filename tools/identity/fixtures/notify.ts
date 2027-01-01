/**
 * DH5.1 (docs/RUST_TASKS.md): a recording of the notifications' quiet hours, categories and payloads as the TypeScript
 * does them today. Made-up chats, asks and downloads; the phone app, this computer's window and ntfy are stand-ins that
 * only note what they are given; nothing is sent.
 *
 * Writes `notify.jsonl`; `packages/core/src/notify.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `categories` (shared notify-categories.ts, phoneWorthy, phoneAllowed), `quiet` (quietMutesNote, one line per zone,
 * with the zone's offsets), `payload` (phoneMessage with the watch card, downloadNote, the small functions of
 * notify.ts), `send` (Notifier.send: what each channel got) and `flow` (asks, presses, chat events and helpers, step by
 * step). Button codes are random: each is written as `<codeN>` in the order of first use.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/notify.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Settings `config.notifications` (read each time), the phone app's language and the interface's chosen language.
 * - The clock, local time (for the quiet hours), timers (the "waiting" delay, the history file) and random codes.
 * - This computer: `desktop(note)` (false when the window is in front). Phone app: `hasReceivers()`, `deliver(message)`.
 * - ntfy: one POST (headers or JSON), 15 s; `publicUrl()`.
 * - Answers: `decide`, `answer`, `runAnswer`, `stopTask`, `watching(chat)`, `onScheduledEnd`, the answers log and the
 *   approval broker (the broker is recorded in chat-asks.jsonl, not here); the history file.
 */
import { mock } from "node:test";
import { useZone } from "../zones.mjs";
import { writeGolden } from "../golden.mjs";

const zones = ["UTC", "Asia/Jerusalem", "America/New_York"];
const tables = Object.fromEntries(zones.map((z) => [z, useZone(z)]));
process.env.TZ = "UTC";

const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });

const n = await import("../../../packages/core/src/notify.js");
const { phoneMessage } = await import("../../../packages/core/src/phone-push.js");
const shared = await import("../../../packages/shared/src/notify-categories.js");
const { quietMutesNote } = await import("../../../packages/shared/src/schedule-uses.js");
const { ApprovalBroker } = await import("../../../packages/core/src/approval-broker.js");

type Obj = Record<string, unknown>;
const lines: unknown[] = [];
const codes = new Map<string, string>();
/** The same value with every button code named by its order. */
const named = <T>(v: T): T =>
  v === undefined
    ? v
    : (JSON.parse(
        JSON.stringify(v).replace(/(api\/quick-[a-z]+\/)([A-Za-z0-9_-]{32})/g, (_all, route: string, code: string) => {
          if (!codes.has(code)) codes.set(code, `<code${codes.size + 1}>`);
          return route + codes.get(code);
        }),
      ) as T);
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((done) => setImmediate(done));
};

// ---------- categories ----------

const notes: Obj[] = [
  { title: "a", body: "" },
  { title: "a", body: "", phone: true },
  { title: "a", body: "", phone: true, category: "chats" },
  { title: "a", body: "", category: "handoffs" },
  { title: "a", body: "", category: "quotas", phone: true },
  { title: "a", body: "", actions: [{ label: "x", path: "y" }] },
  { title: "a", body: "", actions: [] },
  { title: "a", body: "", question: "?" },
  { title: "a", body: "", kind: "research" },
  { title: "a", body: "", kind: "code", phone: true },
  { title: "a", body: "", computerOnly: true },
];
const switches = [undefined, {}, { approvals: false, chats: false, research: false }, { handoffs: true, quotas: true, smallTasks: true }];
lines.push({
  part: "categories",
  all: shared.NOTIFY_CATEGORIES,
  notes: notes.map((note) => ({ note, category: shared.categoryOfNote(note) ?? null, worthy: n.phoneWorthy(note), allowed: switches.map((s) => n.phoneAllowed(note as never, s)) })),
  switches: switches.map((s) => ({ in: s ?? null, out: shared.categorySwitches(s), clean: shared.cleanCategorySwitches({ ...s, other: true, chats: "no" }) })),
});

// ---------- quiet hours ----------

const night = { enabled: true, rows: [{ id: "n", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "22:00", to: "07:00" }] };
const schedules: unknown[] = [
  null,
  night,
  { ...night, enabled: false },
  { enabled: true, rows: [{ id: "w", enabled: true, days: [1], from: "09:00", to: "17:00" }, { id: "s", enabled: false, days: [2], from: "00:00", to: "00:00" }] },
  { enabled: true, rows: [{ id: "d", enabled: true, days: [6], from: "08:00", to: "08:00" }] },
  { enabled: true, rows: [{ id: "f", enabled: true, days: [5], from: "02:00", to: "03:00" }] },
  { enabled: true, rows: [] },
];
const moments = [
  T0, Date.UTC(2026, 11, 28, 22, 0), Date.UTC(2026, 11, 28, 21, 59), Date.UTC(2026, 11, 29, 6, 59), Date.UTC(2026, 11, 29, 7, 0), Date.UTC(2027, 0, 2, 3, 0), Date.UTC(2027, 0, 2, 8, 0),
  Date.UTC(2027, 2, 26, 0, 30), Date.UTC(2027, 2, 26, 23, 59), Date.UTC(2027, 2, 14, 7, 30), Date.UTC(2027, 9, 30, 23, 30), Date.UTC(2027, 10, 7, 6, 30),
];
const quietNotes: Obj[] = [{ title: "a", body: "", question: "?" }, { title: "a", body: "", phone: true }, { title: "a", body: "", phone: true, category: "chats" }, { title: "a", body: "", category: "approvals" }, { title: "a", body: "" }];
for (const zone of zones) {
  process.env.TZ = zone;
  lines.push({
    part: "quiet",
    zone,
    offsets: tables[zone],
    notes: quietNotes,
    schedules,
    moments,
    muted: schedules.map((s) => moments.map((at) => quietNotes.map((note) => (quietMutesNote(note, s, at) ? 1 : 0)).join(""))),
  });
}
process.env.TZ = "UTC";

// ---------- payloads ----------

const actions = [{ label: "Approve", path: "api/quick-approve/CODE?d=allow", watch: false }, { label: "Deny", path: "api/quick-approve/CODE?d=deny" }];
const payloadNotes: Obj[] = [
  { title: "Done: chat", body: "text", path: "#/c/abc-1" },
  { title: "t".repeat(200), body: "b".repeat(700) },
  { title: "Download", body: "1 GB", path: "#/models", tags: ["inbox_tray"] },
  { title: "Research", body: "ready", kind: "research", path: "https://example.test/x" },
  { title: "Code", body: "PRs", kind: "code" },
  { title: "Wait", body: "b", path: "#/c/abc", ref: "abc", tags: ["raised_hand"], actions, question: "q".repeat(200), risk: "high", ttl: 90_000 },
  { title: "Urgent", body: "", priority: 4 },
  { title: "Test", body: "", test: true, probe: "probe-1" },
  { title: "Bad probe", body: "", probe: "no spaces allowed" },
  { title: "Chats", body: "", category: "chats", ttl: 5 },
  { title: "Ask", body: "", category: "approvals" },
  { title: "Progress", body: "", ref: "task-1", progress: { v: 2.6, max: -1 } },
  { title: "Running", body: "", ref: "task-2", actions: [{ label: "Stop", path: "api/quick-stop/CODE" }], ttl: 900_000 },
  { title: "Long", body: "א".repeat(600), question: "ש".repeat(120), actions: Array.from({ length: 3 }, () => ({ label: "ל".repeat(40), path: `api/quick-answer/${"x".repeat(900)}` })) },
];
const downloads = [
  { label: "made/model.gguf", status: "done", received: 3 * 1024 ** 3, total: 3 * 1024 ** 3 },
  { label: "a · b\\ last ", status: "done", received: 300 * 1024 ** 2 },
  { label: "small", status: "done", received: 1024 },
  { label: "x", status: "running", received: 3 * 1024 ** 3 },
  { label: "full", status: "failed", received: 0, total: 1024 ** 3, errorKind: "disk-full", error: "e".repeat(300) },
  { label: "other", status: "failed", received: 0, total: 1024 ** 3, errorKind: "odd" },
];
const asks: Obj[] = [
  { type: "approval_request", requestId: "r1", name: "run_command", reason: "The agent wants to run a command on your computer." },
  { type: "approval_request", requestId: "r2", name: "run_command", reason: "This deletes files." },
  { type: "approval_request", requestId: "r3", name: "browser_click", reason: "x", control: { kind: "browser", verb: "Click" } },
  { type: "question", questionId: "q1", question: "Which?", options: ["One", "Two"] },
  { type: "question", questionId: "q2", question: "Which?", options: ["1", "2", "3", "4"] },
  { type: "question", questionId: "q3", question: "Sign in", kind: "signin" },
  { type: "question", questionId: "q4", question: "Folder", kind: "folder", options: ["a"] },
  { type: "question", questionId: "q5", question: "Many", items: [{}], options: ["a"] },
  { type: "question", questionId: "q6", question: "Long", options: ["o".repeat(60), "  "] },
];
lines.push({
  part: "payload",
  messages: payloadNotes.map((note) => ({ note, message: phoneMessage(note as never) })),
  downloads: downloads.map((job) => ({ job, note: n.downloadNote(job) ?? null })),
  asks: asks.map((e) => ({ event: e, risk: n.askRisk(e as never) ?? null, he: n.chatAskButtons("c1", e as never, "he"), en: n.chatAskButtons("c1", e as never, "en") })),
  inbox: { he: n.inboxAskButtons("i1", undefined), en: n.inboxAskButtons("i1", "en") },
  tokens: [0, 950, 999, 1000, 12_345, 99_999, 100_000, 250_400, 999_999, 1_000_000, 1_250_000].map((x) => [x, n.tokens(x)]),
  path: n.helperPath({ chatId: "c1", id: "h1" }),
  titles: ["◈ OpenCode Go · task", "👻 GhostCLI · t", "✧ Gemini code · t", "OpenCode Go · t", "a chat", " ◈ OpenCode Go · t"].map((t) => [t, n.isInboxRunTitle(t)]),
});

// ---------- sending ----------

const base = { desktop: true, waiting: true, waitingSeconds: 60, minSeconds: 30, includeText: false, approveButtons: true, ntfy: { enabled: false, topic: "made-up-topic", server: "http://ntfy.test/" } };
type World = { settings?: Obj; app?: "takes" | "refuses" | "throws" | "nobody" | "none"; desktop?: "shows" | "front" | "none"; url?: string; ntfy?: number | "down"; force?: boolean; at?: number; lang?: "he" | "en"; broker?: boolean };
let log: unknown[] = [];
function notifier(w: () => World) {
  const app = w().app ?? "takes";
  return new n.Notifier(() => ({ ...base, ...(w().settings ?? {}) }) as never, {
    ...(w().desktop === "none" ? {} : { desktop: (note) => (log.push(["desktop", named(note)]), w().desktop !== "front") }),
    publicUrl: () => w().url,
    lang: () => w().lang,
    ...(app === "none"
      ? {}
      : {
          app: {
            hasReceivers: () => (w().app ?? "takes") !== "nobody",
            deliver: async (m) => {
              log.push(["app", named(m)]);
              if (w().app === "throws") throw new Error("gone");
              return (w().app ?? "takes") === "takes";
            },
          },
        }),
    fetch: (async (url: string, request: { method: string; headers: unknown; body: string }) => {
      log.push(["ntfy", named({ url, method: request.method, headers: request.headers, body: request.body })]);
      if (w().ntfy === "down") throw new Error("offline");
      return { ok: !w().ntfy, status: w().ntfy ?? 200 } as Response;
    }) as never,
    decide: async (chat, request, decision) => (log.push(["decide", chat, request, decision]), true),
    answer: async (chat, question, text) => (log.push(["answer", chat, question, text]), text !== "Two"),
    watching: (chat) => chat === "watched",
    // The real broker, kept in memory: its codes stay inside and never reach a payload.
    ...(w().broker ? { broker: new ApprovalBroker() } : {}),
  });
}

const on = { ...base.ntfy, enabled: true };
const ask = { title: "מחכה לך: chat", body: "body", path: "#/c/c1", ref: "c1", tags: ["raised_hand"], priority: 4, question: "run_command: build", actions, phone: true };
const done = { title: "Done: chat", body: "Finished.", path: "#/c/c2", phone: true, category: "chats", tags: ["white_check_mark"] };
const sends: Array<[Obj, World]> = [
  [ask, {}],
  [ask, { app: "refuses", settings: { ntfy: on } }],
  [ask, { app: "throws", settings: { ntfy: on }, url: "https://pc.example.test/" }],
  [ask, { app: "none", settings: { ntfy: on, includeText: true }, url: "https://pc.example.test" }],
  [{ ...ask, ntfyButtons: false }, { app: "none", settings: { ntfy: on }, url: "https://pc.example.test/" }],
  [ask, { app: "none", settings: { ntfy: on } }],
  [done, { app: "none", settings: { ntfy: on }, url: "https://pc.example.test/" }],
  [done, { settings: { desktop: false } }],
  [done, { desktop: "front" }],
  [done, { settings: { categories: { chats: false }, ntfy: on } }],
  [{ ...done, category: "handoffs" }, {}],
  [{ title: "Disk is full", body: "b", phone: true }, { settings: { categories: { chats: false } } }],
  [{ title: "background", body: "b" }, {}],
  [{ title: "background test", body: "b", test: true }, { settings: { categories: { smallTasks: false } } }],
  [{ title: "background forced", body: "b" }, { force: true }],
  [{ ...done, computerOnly: true }, { settings: { ntfy: on } }],
  [done, { settings: { quietHours: night }, at: Date.UTC(2026, 11, 28, 23, 0) }],
  [ask, { settings: { quietHours: night }, at: Date.UTC(2026, 11, 28, 23, 0) }],
  [done, { settings: { quietHours: night }, at: Date.UTC(2026, 11, 28, 23, 0), force: true }],
  [done, { app: "none", settings: { ntfy: on }, ntfy: 500 }],
  [done, { app: "none", settings: { ntfy: on }, ntfy: "down" }],
  [done, { app: "none", settings: { ntfy: on }, ntfy: "down", force: true }],
  [done, { app: "none", settings: { ntfy: { ...on, topic: "" } } }],
  [{ title: "שלום", body: "גוף" }, { app: "none", settings: { ntfy: on }, force: true }],
];
for (const [note, world] of sends) {
  mock.timers.setTime(world.at ?? T0);
  log = [];
  const it = notifier(() => world);
  let out: unknown;
  try {
    out = await it.send(note as never, world.force);
  } catch (e) {
    out = { error: (e as Error).message };
  }
  // The channels finish in any order: the log is kept by channel.
  log.sort((a, b) => String((a as string[])[0]).localeCompare(String((b as string[])[0]), "en"));
  lines.push({ part: "send", note, world, channels: out, log, kept: named(it.sent) });
}

// ---------- flows ----------

type Step = [string, ...unknown[]];
const min = 60_000;
const flows: Array<{ name: string; world?: World; steps: Step[] }> = [
  { name: "a long run ends", steps: [["event", "c1", "Build", { type: "status", status: "running" }], ["tick", 2 * min], ["event", "c1", "Build", { type: "status", status: "idle" }, "The answer."]] },
  { name: "a long run ends, with its text", world: { settings: { includeText: true } }, steps: [["event", "c1", "Build", { type: "status", status: "running" }], ["tick", 65 * min], ["event", "c1", "Build", { type: "status", status: "idle" }, "The answer."]] },
  { name: "an error", steps: [["event", "c1", "Build", { type: "status", status: "running" }], ["tick", 45_000], ["event", "c1", "Build", { type: "status", status: "error", message: "It broke." }]] },
  { name: "short and from the computer", steps: [["event", "c1", "Hi", { type: "status", status: "running" }], ["tick", 1000], ["event", "c1", "Hi", { type: "status", status: "idle" }, "Hello."]] },
  { name: "short and from the phone", world: { settings: { includeText: true } }, steps: [["fromPhone", "c1"], ["event", "c1", "Hi", { type: "status", status: "running" }], ["tick", 1000], ["event", "c1", "Hi", { type: "status", status: "idle" }, "Hello."]] },
  { name: "stopped by the user", steps: [["event", "c1", "Build", { type: "status", status: "running" }], ["tick", 2 * min], ["event", "c1", "Build", { type: "note", text: "Stopped." }], ["event", "c1", "Build", { type: "status", status: "idle" }]] },
  { name: "an inbox run is quiet", steps: [["event", "c1", "👻 GhostCLI · task", { type: "status", status: "running" }], ["tick", 2 * min], ["event", "c1", "👻 GhostCLI · task", { type: "status", status: "idle" }]] },
  { name: "a scheduled run", steps: [["scheduled", "c1"], ["event", "c1", "Daily", { type: "status", status: "running" }], ["tick", 2000], ["event", "c1", "Daily", { type: "status", status: "idle" }, "All good."]] },
  { name: "an approval waits, is pressed, is pressed again", steps: [["event", "c1", "Build", asks[0]], ["tick", 59_999], ["tick", 1], ["press", 0], ["press", 0], ["press", 1]] },
  { name: "a high risk approval, from the watch", world: { lang: "en" }, steps: [["event", "c1", "Build", asks[1]], ["tick", min], ["press", 1], ["event", "c1", "Build", { type: "approval_result", requestId: "r2", decision: "deny" }]] },
  { name: "a browser step comes sooner", world: { settings: { includeText: true } }, steps: [["event", "c1", "Web", { ...asks[2], preview: "p" }], ["tick", 10_000]] },
  { name: "a watched browser step stays quiet", steps: [["event", "watched", "Web", asks[2]], ["tick", min]] },
  { name: "a question with options", steps: [["event", "c1", "Plan", asks[3]], ["tick", min], ["press", 1], ["press", 0]] },
  { name: "answered before the note", steps: [["event", "c1", "Plan", asks[3]], ["tick", 30_000], ["event", "c1", "Plan", { type: "answer", questionId: "q1" }], ["tick", min]] },
  { name: "answered after the note", steps: [["event", "c1", "Plan", asks[5]], ["tick", min], ["event", "c1", "Plan", { type: "answer", questionId: "q3" }], ["press", 0]] },
  { name: "too late", steps: [["event", "c1", "Build", asks[0]], ["tick", min], ["tick", 16 * min], ["press", 0]] },
  { name: "buttons off", world: { settings: { approveButtons: false, ntfy: on }, app: "none", url: "https://pc.example.test/" }, steps: [["event", "c1", "Build", asks[0]], ["tick", min]] },
  { name: "no phone can press", world: { app: "nobody" }, steps: [["event", "c1", "Build", asks[0]], ["tick", min]] },
  { name: "waiting notes off", world: { settings: { waiting: false } }, steps: [["event", "c1", "Build", asks[0]], ["tick", min]] },
  { name: "an ask answered elsewhere", steps: [["ask", { kind: "approve", ref: "c9", group: "g9", title: "T", body: "B", question: "q", path: "#/inbox", buttons: n.chatAskButtons("c9", asks[0] as never, "en") }], ["answered", "g9"], ["press", 0]] },
  { name: "a run ask with no inbox", steps: [["ask", { kind: "run", ref: "i1", title: "Run?", body: "B", question: "task", path: "#/inbox", buttons: n.inboxAskButtons("i1", "he") }]] },
  { name: "a task's progress and its stop button", steps: [["canStop"], ["phone", { title: "Task", body: "1/3", ref: "t1", stopTask: "t1", progress: { v: 1, max: 3 } }], ["tick", 5 * min], ["phone", { title: "Task", body: "2/3", ref: "t1", stopTask: "t1" }], ["tick", 6 * min], ["phone", { title: "Task", body: "3/3", ref: "t1", stopTask: "t1" }], ["send", { title: "Task done", body: "", ref: "t1", phone: true }], ["press", 0]] },
  { name: "progress ends with no last note", steps: [["canStop"], ["phone", { title: "Task", body: "", ref: "t2", stopTask: "t2" }], ["progressEnd", "t2"], ["progressEnd", "t2"], ["press", 0]] },
  { name: "progress in quiet hours", world: { settings: { quietHours: night }, at: Date.UTC(2026, 11, 28, 23, 0) }, steps: [["phone", { title: "Task", body: "", ref: "t3", category: "bigTasks" }], ["status", { waiting: 1 }]] },
  { name: "downloads", steps: [["download", { ...downloads[0], id: "d" }], ["download", { ...downloads[2], id: "e" }]] },
  { name: "download notes off", world: { settings: { bigDownloads: false } }, steps: [["download", { ...downloads[0], id: "d" }]] },
  { name: "helpers", world: { settings: { includeText: true } }, steps: [["helperEnd", { id: "h1", chatId: "c1", title: "Read", background: true, state: "done", model: "m", queuedAt: T0, startedAt: T0, endedAt: T0 + 2 * min, report: "Found  it.\n", usage: { input: 1000, output: 500 } }, "Chat"], ["helperEnd", { id: "h2", chatId: "c1", title: "בדיקה", background: true, state: "failed", model: "m", queuedAt: T0, endedAt: T0 + 70 * min, error: "boom" }, "צ׳אט"], ["helperEnd", { id: "h3", chatId: "c1", title: "Quick", background: true, state: "done", model: "m", queuedAt: T0, endedAt: T0 + 1000 }, "Chat"], ["helperEnd", { id: "h4", chatId: "c1", title: "Front", background: false, state: "done", model: "m", queuedAt: T0, endedAt: T0 + 2 * min }, "Chat"], ["helperAsk", { id: "h5", chatId: "c1", title: "Ask", state: "waiting" }, "Chat"], ["tick", min], ["helperAnswered", { id: "h5", state: "running" }], ["helperAsk", { id: "h6", chatId: "c1", title: "Ask", state: "waiting" }, "Chat"], ["helperAnswered", { id: "h6", state: "stopped" }], ["tick", min], ["helperAsk", { id: "h7", chatId: "c1", title: "Card", state: "waiting", approval: {} }, "Chat"], ["tick", min]] },
  { name: "brokered, high risk: deny only", world: { broker: true }, steps: [["event", "c1", "Build", { ...asks[1], reason: "This deletes files, so it always needs your approval." }], ["tick", min], ["press", 0], ["press", 0]] },
  { name: "brokered, a file of the safety rules is blocked", world: { broker: true, lang: "en" }, steps: [["event", "c1", "Build", { type: "approval_request", requestId: "r7", name: "edit_file", input: { path: "rules.ts" }, reason: "This changes KesherAI's own safety rules." }], ["tick", min], ["press", 0]] },
  { name: "brokered, a browser step: deny only", world: { broker: true }, steps: [["event", "c1", "Web", asks[2]], ["tick", 10_000], ["press", 0]] },
  { name: "brokered, approved in time", world: { broker: true }, steps: [["event", "c1", "Build", asks[0]], ["tick", min], ["tick", 119_000], ["press", 0], ["press", 1]] },
  { name: "brokered, too late", world: { broker: true }, steps: [["event", "c1", "Build", asks[0]], ["tick", min], ["tick", 121_000], ["press", 0], ["press", 1]] },
  { name: "brokered, a long purpose is cut", world: { broker: true }, steps: [["event", "c1", "Build", { ...asks[0], purpose: `build ${"the parts ".repeat(20)}` }], ["tick", min]] },
];
for (const flow of flows) {
  const world = flow.world ?? {};
  mock.timers.setTime(world.at ?? T0);
  log = [];
  const it = notifier(() => world);
  const pressable: Array<{ route: string; code: string; decision?: string }> = [];
  const seen = new Set<string>();
  const steps: unknown[] = [];
  for (const [op, a, b, c, d] of flow.steps as Array<[string, never, never, never, never]>) {
    log = [];
    let out: unknown = null;
    if (op === "event") it.onConversationEvent(a, () => b, c, () => d);
    else if (op === "tick") mock.timers.tick(a);
    else if (op === "fromPhone") it.messageFromPhone(a);
    else if (op === "scheduled") {
      it.scheduledRun(a);
      it.onScheduledEnd = (chat, excerpt, error) => log.push(["scheduledEnd", chat, excerpt, error ?? null]);
    } else if (op === "press") {
      const button = pressable[a as number];
      out = button ? await it.quickAsk(button.route as never, button.code, button.decision) : "no button";
    } else if (op === "ask") out = await it.ask(a);
    else if (op === "answered") it.askAnswered(a);
    else if (op === "canStop") it.stopTask = async (task) => (log.push(["stop", task]), true);
    else if (op === "phone") out = await it.phone(a);
    else if (op === "progressEnd") it.progressEnd(a);
    else if (op === "status") out = await it.sendStatus(a);
    else if (op === "send") out = await it.send(a);
    else if (op === "download") it.onDownload(a);
    else if (op === "helperEnd") it.onHelperEnd(a, b);
    else if (op === "helperAsk") it.onHelperAsk(a, b);
    else if (op === "helperAnswered") it.onHelperAnswered(a);
    else throw new Error(`unknown step ${op}`);
    await settle();
    for (const entry of log as Array<[string, { actions?: Array<{ path: string }> }]>) {
      if (entry[0] !== "app" && entry[0] !== "desktop") continue;
      // The log already names the codes; the real ones are looked up to press them.
      for (const action of entry[1].actions ?? []) {
        const m = /api\/(quick-[a-z]+)\/(<code\d+>)(?:\?d=(\w+))?/.exec(action.path);
        const code = m && [...codes].find(([, name]) => name === m[2])?.[0];
        if (m && code && !seen.has(code)) {
          seen.add(code);
          pressable.push({ route: m[1]!, code, ...(m[3] ? { decision: m[3] } : {}) });
        }
      }
    }
    log.sort((x, y) => String((x as string[])[0]).localeCompare(String((y as string[])[0]), "en"));
    steps.push({ step: [op, a, b, c, d].filter((x) => x !== undefined), out: named(out), log });
  }
  lines.push({ part: "flow", name: flow.name, world, steps, kept: named(it.sent) });
  it.close();
}
mock.timers.reset();
writeGolden("notify", lines);
