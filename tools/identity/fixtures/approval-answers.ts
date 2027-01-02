/**
 * Answers to waiting cards as the TypeScript gives them, for
 * `apps/kesherd/crates/kesher-core/tests/approval_answers.rs` and `src/session_host/tests.rs`: what the chat card's
 * route saves for a grant or "Always", `/api/inbox/answer`, `/api/approvals`, `pendingApprovals`, `answerFromHub` and
 * the card's Edit. Made-up data only.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/approval-answers.ts`.
 */
import { tmpdir } from "node:os";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { applyControlEdit } from "../../../packages/shared/src/control-edit.js";
import { ConversationManager } from "../../../packages/core/src/conversations.js";
import { answerFromHub } from "../../../packages/core/src/hub-approvals.js";
import { inboxRoutes } from "../../../packages/core/src/routes/inbox.js";
import { libraryRoutes } from "../../../packages/core/src/routes/library.js";
import { writeGolden } from "../golden.mjs";

const TMPDIR = tmpdir();
const cases: unknown[] = [];
const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Times of this run are not repeatable: a rule made now reads "*". */
const fixed = (rules: Array<{ createdAt?: string; until?: string }>) => rules.map((r) => ({ ...r, ...(r.createdAt && !r.createdAt.startsWith("2020") ? { createdAt: "*", ...(r.until ? { until: "*" } : {}) } : {}) }));

// ---- the Edit field ----
const long = "x".repeat(4001);
for (const [tool, input, raw] of [
  ["browser_open", { url: "https://a.example", tab: 1 }, "  HTTPS://b.example/x  "],
  ["browser_open", { url: "https://a.example" }, "file:///etc/passwd"],
  ["browser_open", { url: "https://a.example" }, "https://a.example"],
  ["browser_open", { url: "https://a.example" }, "https://a.example/\nmore"],
  ["browser_open", { url: "https://a.example" }, `https://a.example/${"y".repeat(2000)}`],
  ["browser_open", {}, "https://a.example"],
  ["browser_type", { text: "a", ref: "e1" }, "line one\r\nline\ttwo\r"],
  ["browser_type", { text: "a" }, "bell\u0007"],
  ["browser_type", { text: "a" }, "del\u007f"],
  ["browser_type", { text: "a" }, "   \n "],
  ["browser_type", { text: "a" }, long],
  ["browser_type", { text: "a" }, "\u{1F600}".repeat(2001)],
  ["computer_type", { text: "a" }, "\u05e9\u05dc\u05d5\u05dd \u{1F600}"],
  ["computer_set_value", { value: "a" }, " kept spaces "],
  ["computer_key", { keys: "ctrl+a" }, " ctrl+c "],
  ["computer_key", { keys: "ctrl+a" }, "a\tb"],
  ["browser_press_key", { key: "Enter" }, "Tab"],
  ["browser_press_key", { key: "Enter" }, "k".repeat(101)],
  ["computer_clipboard_write", { text: "a" }, 5],
  ["run_command", { command: "ls" }, "rm"],
  ["toString", { text: "a" }, "b"],
] as Array<[string, Record<string, unknown>, unknown]>) cases.push({ part: "edit", tool, input, raw, out: applyControlEdit(tool, input, raw) });

// ---- the chat card's route: what a grant or "Always" saves ----
const old = [
  { tool: "write_file", scope: "everywhere", createdAt: "2020-01-01T00:00:00.000Z" },
  { tool: "write_file", scope: "conversation", conversationId: "chat-1", target: "folder:src", createdAt: "2020-01-01T00:00:00.000Z" },
  { tool: "write_file", scope: "conversation", conversationId: "chat-1", until: "2999-01-01T00:00:00.000Z", createdAt: "2020-01-01T00:00:00.000Z" },
  { tool: "read_file", scope: "everywhere", until: "2020-01-02T00:00:00.000Z", createdAt: "2020-01-01T00:00:00.000Z" },
  { tool: "run_command", scope: "model", modelId: "local/m", command: "pnpm test", createdAt: "2020-01-01T00:00:00.000Z" },
];
const write = { type: "approval_request", requestId: "ask-00000001", name: "write_file", input: { path: "src/a.ts" }, reason: "write", preview: "p", at: "2026-01-01T00:00:00.000Z" };
const run = { type: "approval_request", requestId: "ask-00000001", name: "run_command", input: { command: "pnpm  test --run" }, reason: "run", preview: "p", at: "2026-01-01T00:00:00.000Z" };
const danger = { ...run, reason: "This command deletes files, so it always needs your approval." };
for (const [ask, body] of [
  [write, { decision: "always" }],
  [write, { decision: "always", scope: "conversation", minutes: 60 }],
  [write, { decision: "always", scope: "everywhere" }],
  [write, { decision: "always", scope: "model" }],
  [write, { decision: "allow", grant: "chat" }],
  [write, { decision: "allow", grant: "hour" }],
  [write, { decision: "allow", grant: "revoke" }],
  [write, { decision: "allow", grant: "once" }],
  [write, { decision: "deny", grant: "chat" }],
  [write, { decision: "allow" }],
  [run, { decision: "always", scope: "model", command: " pnpm test " }],
  [run, { decision: "allow", grant: "day", command: "pnpm test" }],
  [run, { decision: "allow", grant: "chat", command: "rm -rf" }],
  [danger, { decision: "allow", grant: "revoke" }],
  [{ ...write, helper: { id: "h", title: "Helper" } }, { decision: "always", scope: "model" }],
  [{ ...write, helper: { id: "h", title: "Helper" } }, { decision: "allow", grant: "revoke" }],
  [{ ...write, scope: "site:a.example", name: "browser_open" }, { decision: "always" }],
  [{ ...write, scope: "site:a.example", name: "browser_open" }, { decision: "allow", grant: "chat" }],
] as Array<[Record<string, unknown>, Record<string, unknown>]>) {
  const app = Fastify();
  let answered: string | undefined;
  const session = { events: [ask], modelId: "local/m", approvalOutcome: () => undefined, approve: () => true, answerApproval: (_: string, d: string) => ((answered = d), { status: "applied" }) };
  const config = { permissions: copy(old), numberMatchAsk: false, blockHighRiskPhone: true };
  await libraryRoutes(app as never, { paths: { root: TMPDIR }, library: {}, updater: { version: async () => "0" }, config, saveConfig: async () => undefined, conversations: { open: async () => ({ session }), touch: () => undefined } } as never);
  const r = await app.inject({ method: "POST", url: "/api/conversations/chat-1/approvals/ask-00000001", payload: body });
  cases.push({ part: "route", old, ask, body, status: r.statusCode, answered: answered ?? null, rules: fixed(config.permissions) });
  await app.close();
}

// ---- /api/inbox/answer ----
const low = { type: "approval_request", requestId: "ask-00000001", name: "write_file", reason: "write" };
const high = { type: "approval_request", requestId: "ask-00000001", name: "run_command", input: { command: "rm -rf /" }, reason: "This command deletes files, so it always needs your approval." };
const id = "ask-00000001";
for (const c of [
  { body: {} },
  { body: { requestId: "short" } },
  { body: { requestId: "has space here" } },
  { body: { requestId: "a".repeat(65) } },
  { body: { requestId: 12345678 } },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" }, ask: low },
  { body: { requestId: id, conversationId: "chat-1", decision: "always" }, ask: low },
  { body: { requestId: id, conversationId: "chat-1" }, ask: low },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" }, ask: low, settled: "deny" },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" } },
  { body: { requestId: id, decision: "allow" }, ask: low },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" }, ask: high, remote: true },
  { body: { requestId: id, conversationId: "chat-1", decision: "deny" }, ask: high, remote: true },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" }, ask: high, remote: true, setting: false },
  { body: { requestId: id, conversationId: "chat-1", decision: "allow" }, ask: high },
  { body: { requestId: id, kind: "self-work", decision: "allow" }, worker: { status: 200, body: { ok: true, more: 1 } } },
  { body: { requestId: id, kind: "self-work", decision: "x" }, worker: { status: 404, body: { error: "gone there" } } },
  { body: { requestId: id, kind: "self-work" }, worker: { status: 500 } },
  { body: { requestId: id, kind: "self-work" }, worker: "down" },
  { body: { requestId: id, kind: "self-work", conversationId: "chat-1" }, ask: low },
] as Array<{ body: Record<string, unknown>; ask?: Record<string, unknown>; settled?: string; remote?: boolean; setting?: boolean; worker?: "down" | { status: number; body?: unknown } }>) {
  const app = Fastify();
  let answered: string | undefined;
  let sent: unknown;
  const session = { events: c.ask ? [c.ask] : [], answerApproval: (_: string, d: string) => (!c.ask ? { status: "gone" } : c.settled ? { status: "duplicate", decision: c.settled } : ((answered = d), { status: "applied", decision: d })) };
  globalThis.fetch = (async (_url: string, init: { body: string }) => {
    sent = JSON.parse(init.body);
    if (c.worker === "down" || !c.worker) throw new Error("down");
    return new Response(c.worker.body === undefined ? "no" : JSON.stringify(c.worker.body), { status: c.worker.status });
  }) as never;
  await inboxRoutes(app as never, { config: { blockHighRiskPhone: c.setting ?? true }, conversations: { engineCard: () => undefined, open: async () => ({ session }) }, ...(c.worker ? { workerHost: { url: () => "http://worker.invalid" } } : {}) } as never);
  const r = await app.inject({ method: "POST", url: "/api/inbox/answer", payload: c.body, ...(c.remote ? { remoteAddress: "192.0.2.7" } : {}) });
  cases.push({ part: "inbox", ...c, status: r.statusCode, response: r.body, answered: answered ?? null, sent: sent ?? null });
  await app.close();
}

// ---- pendingApprovals and /api/approvals ----
const card = (requestId: string, at: string, more: Record<string, unknown> = {}) => ({ type: "approval_request", requestId, name: "write_file", preview: "p", reason: "r", at, ...more });
const chats = [
  { id: "chat-1", title: "One", pending: ["b", "c"], events: [card("a", "2026-01-01T00:00:01.000Z"), card("c", "2026-01-01T00:00:03.000Z", { purpose: "why", helper: { id: "h", title: "Helper" }, control: { why: ["js"], editField: "url" }, preview: "y".repeat(4100) }), card("b", "2026-01-01T00:00:05.000Z", { purpose: "", control: { why: [] } }), { type: "question", questionId: "b" }] },
  { id: "chat-2", title: "", pending: ["d"], events: [card("d", "2026-01-01T00:00:02.000Z")] },
  { id: "chat-3", title: "Idle", pending: [], events: [card("e", "2026-01-01T00:00:00.000Z")] },
];
const manager = {
  deps: { library: { listConversations: () => chats.filter((c) => c.title).map((c) => ({ id: c.id, title: c.title })) } },
  liveViews: () => chats.map((c) => [c.id, { info: () => ({ pendingApprovals: c.pending }), events: c.events }]),
};
const pending = (ConversationManager.prototype.pendingApprovals as (this: unknown) => unknown[]).call(manager);
const fromWorker = [{ conversationId: "w", title: "", requestId: "z", at: "2026-01-01T00:00:04.000Z" }, { conversationId: "w", title: "Run", requestId: "y", kind: "chat", at: "2026-01-01T00:00:00.500Z" }];
{
  const app = Fastify();
  globalThis.fetch = (async () => new Response(JSON.stringify(fromWorker))) as never;
  await inboxRoutes(app as never, { conversations: { pendingApprovals: () => copy(pending) }, selfWork: { current: { convId: "chat-2" } }, workerHost: { url: () => "http://worker.invalid" } } as never);
  const r = await app.inject({ url: "/api/approvals" });
  cases.push({ part: "list", chats, pending, working: "chat-2", worker: fromWorker, response: r.body });
  await app.close();
}

// ---- answerFromHub ----
for (const [ask, decision, minutes] of [
  [write, "allow", 30],
  [write, "allow", 0.5],
  [write, "allow", 1e9],
  [write, "allow", undefined],
  [write, "deny", 30],
  [run, "allow", 30],
  [danger, "allow", 30],
  [{ ...write, scope: "site:a.example" }, "allow", 30],
  [{ ...write, helper: { title: "Helper" } }, "allow", 30],
] as Array<[{ name: string; reason: string; requestId: string; scope?: string; helper?: unknown }, "allow" | "deny", number | undefined]>) {
  const config = { permissions: copy(old) };
  let answered: string | undefined;
  const ok = await answerFromHub(
    {
      find: async () => ({ request: { name: ask.name, reason: ask.reason, ...(ask.scope ? { scope: ask.scope } : {}), ...(ask.helper ? { helper: ask.helper } : {}) }, approve: (d) => ((answered = d), true) }),
      config: () => config as never,
      saveConfig: async () => undefined,
      now: () => Date.parse("2026-06-01T00:00:00.000Z"),
    },
    "chat-1",
    ask.requestId,
    decision,
    minutes,
  );
  cases.push({ part: "hub", old, ask, decision, minutes: minutes ?? null, now: Date.parse("2026-06-01T00:00:00.000Z"), ok, answered, rules: config.permissions });
}

writeGolden("approval-answers", cases);
