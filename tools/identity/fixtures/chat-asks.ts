/**
 * CP1.3 (docs/RUST_TASKS.md): a recording of a chat's approval cards, grants, number match and timeouts as the
 * TypeScript does them today. A scripted model and made-up tools, chats, rules and codes only; nothing is run.
 *
 * Writes `chat-asks.jsonl`; `packages/core/src/chat-asks.scenarios.test.ts` holds it to the TypeScript. One line per
 * part: `grants` (approval-grants.ts), `rules` (approval-rules.ts), `match` (shared number-match.ts), `risk`
 * (approval-broker.ts, notify.ts, hub-approvals.ts), `hub` (answerFromHub), `broker` (the signed 120 s challenge),
 * `session` (the agent's cards, answers and timeout) and `route` (`/api/conversations/:id/approvals/…`).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-asks.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Session: the model turn; per tool `commandOf`, `scopeOf`, `preview`, `askFirst`, `gate` (reason, control card,
 *   `timeoutMs`, `recheck`, `decided`) and `run`; `isAlwaysAllowed(tool, model, command, scope, input)`;
 *   `onAlwaysScope(scope)`; the reviewer, the taint setting and the Notification hook (all off here); timers; random ids.
 * - Route: `conversations.open(id)` (events, `modelId`, `approve`, `answerApproval`, `approvalOutcome`,
 *   `approveEdited`), `conversations.touch(id)`, `config.permissions`, `config.numberMatchAsk`,
 *   `config.blockHighRiskPhone`, `saveConfig()`, the warning log, `isLocalRequest`, the clock and secure random numbers.
 * - Grants: `config.permissions` and, for a site, the browser's site list (site-permissions.ts `siteAllows`).
 * - Broker: its JSON file in the data folder, a key from secure random bytes, the clock.
 */
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { AgentSession, type AgentTool, type GateResult, type ModelTurn } from "../../../packages/agent/src/index.js";
import { ApprovalBroker, classifyApproval, phoneApproveBlocked, remoteMayApprove } from "../../../packages/core/src/approval-broker.js";
import { activeGrants, alwaysAsks, grantFor, targetOf, withGrant, type GrantChoice, type GrantRequest, type GrantRule } from "../../../packages/core/src/approval-grants.js";
import { ruleAllows, type MatchableCall, type MatchableRule } from "../../../packages/core/src/approval-rules.js";
import { ConversationManager } from "../../../packages/core/src/conversations.js";
import { allowsForWhile, answerFromHub, userOnlyApproval, type WaitingRequest } from "../../../packages/core/src/hub-approvals.js";
import { askRisk } from "../../../packages/core/src/notify.js";
import { libraryRoutes } from "../../../packages/core/src/routes/library.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { NumberMatchStore, phoneView } from "../../../packages/shared/src/number-match.js";
import { writeGolden } from "../golden.mjs";

/** The recording's clock. */
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const HOUR = 3_600_000;
type Obj = Record<string, unknown>;

// ---------- grants and rules ----------

const req = (name: string, input: Obj, more: Partial<GrantRequest> = {}): GrantRequest => ({ name, input, reason: "The agent wants to run a command on your computer.", ...more });
const GRANT_REQUESTS: GrantRequest[] = [
  req("run_command", { command: "pnpm  test --filter  web" }),
  req("write_file", { path: "src/a/b.ts" }, { reason: "The agent wants to change a file." }),
  req("edit_file", { path: "a.ts" }),
  req("write_file", { path: "../x/y.ts" }),
  req("move_file", { dest: "C:\\Work\\out\\a.png" }),
  req("browser_click", {}, { scope: "site:example.com" }),
  req("computer_use_app", { app: "Notepad" }),
  req("run_command", { command: "pnpm test" }, { helper: { name: "Tester" } }),
  req("run_command", { command: "rm -rf /" }, { reason: "This command deletes files, so it always needs your approval." }),
  req("generate_image", {}, { reason: "Noa (a guest) asked for this" }),
  req("delete_file", { path: "a.ts" }),
  req("helper:remove_folder", {}),
  req("browser_fill_password", {}, { scope: "site:bank.example" }),
  req("run_command", { command: "git push" }, { noAlways: true }),
];
const CHOICES: GrantChoice[] = ["once", "chat", "hour", "day", "revoke"];

function grants(): Obj {
  const cases = GRANT_REQUESTS.map((r) => ({
    request: r,
    alwaysAsks: alwaysAsks(r) ?? null,
    target: targetOf(r.name, r.input, r.scope) ?? null,
    rules: Object.fromEntries(CHOICES.map((choice) => [choice, grantFor(r, { choice, conversationId: "chat-1", now: T0 }) ?? null])),
  }));
  // The command start a card may send: the asked one's start by whole words, or else the whole asked command.
  const starts = ["pnpm test", "pnpm  test ", "pnpm te", "rm", "x".repeat(250)].map((command) => ({ command, rule: grantFor(GRANT_REQUESTS[0]!, { choice: "chat", conversationId: "chat-1", now: T0, command }) ?? null }));
  const old: GrantRule[] = [
    { tool: "run_command", scope: "everywhere" },
    { tool: "run_command", scope: "conversation", conversationId: "chat-1", until: new Date(T0 - 1).toISOString() },
    { tool: "write_file", scope: "conversation", conversationId: "chat-1", target: "folder:src", until: new Date(T0 + HOUR).toISOString() },
    { tool: "helper:run_command", scope: "conversation", conversationId: "chat-1", until: new Date(T0).toISOString() },
  ];
  const added = grantFor(GRANT_REQUESTS[0]!, { choice: "revoke", conversationId: "chat-1", now: T0 })!;
  return { part: "grants", now: T0, cases, starts, lists: { old, added: [added, { ...old[0]! }], withGrant: [withGrant(old, added, T0), withGrant(old, { tool: "run_command", scope: "everywhere" }, T0)], active: activeGrants(old, T0) } };
}

function rules(): Obj {
  const call: MatchableCall = { tool: "run_command", modelId: "fake/m", conversationId: "chat-1", command: "pnpm test --filter web" };
  const chat: MatchableRule = { tool: "run_command", scope: "conversation", conversationId: "chat-1" };
  const pairs: Array<[MatchableRule, MatchableCall]> = [
    [chat, call],
    [chat, { ...call, conversationId: "chat-2" }],
    [{ tool: "run_command", scope: "model", modelId: "fake/m" }, { ...call, conversationId: "chat-2" }],
    [{ tool: "run_command", scope: "model", modelId: "fake/other" }, call],
    [{ ...chat, until: new Date(T0).toISOString() }, call],
    [{ ...chat, until: new Date(T0 + 1).toISOString() }, call],
    [{ ...chat, tool: "*" }, call],
    [{ ...chat, tool: "*" }, { ...call, tool: "helper:run_command" }],
    [{ ...chat, tool: "helper:run_command" }, call],
    [{ ...chat, tool: "helper:*" }, { ...call, tool: "helper:write_file" }],
    [{ ...chat, tool: "browser_*" }, { ...call, tool: "browser_click" }],
    [{ ...chat, command: "pnpm test" }, call],
    [{ ...chat, command: "pnpm te" }, call],
    ...["pnpm test && rm x", "pnpm test; ls", "pnpm test | tee a", "pnpm test `id`", "pnpm test $(id)", "pnpm test > out", "pnpm test 2>&1", "pnpm test <(id)", "pnpm test\nls"].map((command): [MatchableRule, MatchableCall] => [{ ...chat, command: "pnpm test" }, { ...call, command }]),
    ...(
      [
        ["folder:src", "folder:src/a"],
        ["folder:src", "folder:srcx"],
        ["folder:src", "folder:src/../x"],
        ["folder:C:/Work", "folder:c:\\work\\out"],
        ["folder:/home/" + "Dana", "folder:/home/" + "dana"],
        ["folder:/", "folder:/etc"],
        ["site:example.com", "site:mail.example.com"],
        ["site:*.example.com", "site:example.com."],
        ["site:example.com", "site:badexample.com"],
        ["app:notepad", "app:Notepad"],
        ["folder:src", "site:src"],
        ["folder:src", undefined],
      ] as const
    ).map(([rule, target]): [MatchableRule, MatchableCall] => [{ ...chat, target: rule }, { ...call, ...(target ? { target } : {}) }]),
  ];
  return { part: "rules", now: T0, cases: pairs.map(([rule, c]) => ({ rule, call: c, allows: ruleAllows(rule, c, T0) })) };
}

// ---------- number match ----------

function match(): Obj {
  let now = T0;
  let seed = 1;
  const drawn: number[] = [];
  const random = (n: number) => {
    seed = (seed * 75 + 74) % 65537;
    drawn.push(seed % n);
    return seed % n;
  };
  const store = new NumberMatchStore({ now: () => now, random });
  const steps: Obj[] = [];
  const step = (at: number, op: "issue" | "check" | "drop", ask: string, arg?: number | string) => {
    now = T0 + at;
    let out: unknown = null;
    if (op === "issue") {
      const v = store.issue(ask, arg as number);
      out = v ? { view: v, phone: phoneView(v) } : null;
    } else if (op === "check") out = store.check(ask, arg as string);
    else store.drop(ask);
    steps.push({ at, op, ask, ...(arg === undefined ? {} : { arg }), out, open: store.isOpen(ask) });
  };
  const codeOf = (i: number) => ((steps[i]!.out as { view: { code: string } }).view.code);
  step(0, "issue", "ask-1", 900_000);
  step(1, "issue", "ask-1", 900_000);
  step(2, "check", "ask-1", codeOf(0));
  step(3, "check", "ask-1", codeOf(0));
  step(4, "issue", "ask-1", 900_000);
  step(5, "issue", "ask-2", 900_000);
  step(6, "check", "ask-2", "00");
  step(7, "check", "ask-2", codeOf(5));
  step(8, "check", "ask-3", "11");
  step(9, "issue", "ask-4", 1000);
  step(1009, "check", "ask-4", codeOf(9));
  step(1010, "issue", "ask-4", 1000);
  step(61_010, "issue", "ask-5", 1000);
  step(61_011, "check", "ask-4", codeOf(9));
  step(61_012, "drop", "ask-5");
  step(61_013, "check", "ask-5", "11");
  return { part: "match", now: T0, drawn, steps };
}

// ---------- risk, the hub and the broker ----------

const STEPS = [
  { name: "run_command", input: { command: "ls" }, reason: "The agent wants to run a command on your computer." },
  { name: "run_command", input: { command: "rm -rf build" }, reason: "This command deletes files, so it always needs your approval." },
  { name: "write_file", input: { path: "notes.txt" }, reason: "The agent wants to change a file." },
  { name: "write_file", input: { path: "AGENTS.md" }, reason: "The agent wants to change a file." },
  { name: "browser_click", input: {}, reason: "Sensitive site.", control: { kind: "browser" as const, verb: "click", why: ["sensitive"] } },
  { name: "computer_use_app", input: { app: "Notepad" }, reason: "Screen control." },
  { name: "generate_image", input: {}, reason: "Costs money." },
];

function risk(): Obj {
  return {
    part: "risk",
    cases: STEPS.map((s) => {
      const high = askRisk({ type: "approval_request", ...s } as Parameters<typeof askRisk>[0]) ?? null;
      const v = classifyApproval(s, !!high);
      return {
        step: s,
        askRisk: high,
        userOnly: userOnlyApproval({ tool: s.name, reason: s.reason }),
        level: v.level,
        blocked: v.blocked,
        remoteMayApprove: remoteMayApprove(v),
        phoneBlocked: [true, false].flatMap((setting) => [true, false].flatMap((local) => ["allow", "deny"].map((decision) => ({ setting, local, decision, refused: phoneApproveBlocked(s, { setting, local, decision, forceHigh: !!high }) })))),
      };
    }),
  };
}

async function hub(): Promise<Obj> {
  const cases: Obj[] = [];
  const requests: Array<WaitingRequest | undefined> = [
    { name: "run_command", reason: "asks" },
    { name: "run_command", reason: "asks", helper: { name: "Tester" } },
    { name: "browser_click", reason: "asks", scope: "site:example.com" },
    { name: "run_command", reason: "This command deletes files, so it always needs your approval." },
    undefined,
  ];
  for (const request of requests)
    for (const [decision, forMinutes] of [["allow"], ["allow", 30], ["allow", 10_000_000], ["deny", 30]] as const) {
      const config = { permissions: [] as never[] };
      let saved = 0;
      const answered: string[] = [];
      const ok = await answerFromHub(
        { find: async () => (request ? { request, approve: (d) => (answered.push(d), true) } : undefined), config: () => config, saveConfig: async () => void saved++, now: () => T0 },
        "chat-1",
        "ask-1",
        decision,
        forMinutes,
      );
      cases.push({ request: request ?? null, decision, forMinutes: forMinutes ?? null, ok, answered, rules: config.permissions, saved, ...(request ? { allowsForWhile: allowsForWhile(request) } : {}) });
    }
  return { part: "hub", now: T0, cases };
}

async function broker(): Promise<Obj> {
  let now = T0;
  const b = new ApprovalBroker(undefined, undefined, () => now);
  const steps: Obj[] = [];
  const low = { level: "LOW" as const, blocked: false };
  const run = async (why: string, verdict: { level: "LOW" | "MEDIUM" | "HIGH"; blocked: boolean }, answers: Array<[at: number, decision: "allow" | "deny", from: "remote" | "desktop", taskId?: string, step?: string]>, change = (t: string) => t) => {
    now = T0;
    const { token, claims } = await b.issue("chat-1", "ask-1", verdict);
    const results = [];
    for (const [at, decision, from, taskId = "chat-1", step = "ask-1"] of answers) {
      now = T0 + at;
      results.push({ at, decision, from, taskId, step, result: await b.verify(change(token), decision, from, { taskId, step }) });
    }
    steps.push({ why, verdict, lastsMs: claims.e - T0, results });
  };
  await run("at the last millisecond", low, [[120_000, "allow", "remote"], [120_000, "allow", "remote"]]);
  await run("one millisecond late", low, [[120_001, "allow", "remote"]]);
  await run("another chat or step, then the right one", low, [[0, "allow", "remote", "chat-2"], [0, "allow", "remote", "chat-1", "ask-2"], [0, "allow", "remote"]]);
  await run("high risk from a phone spends the code", { level: "HIGH", blocked: false }, [[0, "allow", "remote"], [0, "allow", "desktop"]]);
  await run("high risk denied from a phone", { level: "HIGH", blocked: false }, [[0, "deny", "remote"]]);
  await run("blocked from a phone", { level: "MEDIUM", blocked: true }, [[0, "allow", "remote"]]);
  await run("a changed signature", low, [[0, "allow", "remote"]], (t) => `${t.slice(0, -2)}${t.endsWith("AA") ? "BB" : "AA"}`);
  await run("not a token", low, [[0, "allow", "remote"]], () => "nonsense");
  return { part: "broker", now: T0, steps };
}

// ---------- the session's cards ----------

const tool = (name: string, risk: AgentTool["risk"], more: Partial<AgentTool> = {}): AgentTool => ({
  spec: { name, description: name, inputSchema: { type: "object", properties: {} } },
  risk,
  run: async () => ({ output: `${name} ran` }),
  ...more,
});

/** A session whose model calls the given steps one by one, then says "done". */
function sessionFor(calls: Array<[string, Obj]>, config: { permissions: GrantRule[]; browserSites: never[] }, gate?: { reason: string; noAlways?: boolean; timeoutMs?: number }) {
  const decided: string[] = [];
  const sites: string[] = [];
  const results: string[] = [];
  let i = 0;
  const model: ModelTurn = async (request) => {
    const last = request.messages.at(-1);
    if (last?.role === "tool") results.push(last.content);
    const next = calls[i++];
    return { text: next ? "" : "done", toolCalls: next ? [{ id: `call${i}`, name: next[0], arguments: next[1] }] : [] };
  };
  const tools = [
    tool("run_command", "exec", { commandOf: (x) => String(x.command) }),
    tool("write_file", "write"),
    tool("browser_click", "exec", {
      scopeOf: async () => "site:example.com",
      gate: async (): Promise<GateResult> => ({ action: "ask", reason: gate?.reason ?? "The browser wants to click.", control: { kind: "browser", site: "example.com", verb: "click", target: 'button "Send"', why: ["manual"], expiresAt: T0 + 300_000 }, ...(gate?.noAlways ? { noAlways: true } : {}), ...(gate?.timeoutMs ? { timeoutMs: gate.timeoutMs } : {}), decided: (d, by) => void decided.push(`${d}:${by}`) }),
    }),
    tool("browser_type", "exec", {
      run: async (x) => ({ output: `typed ${String(x.text)}` }),
      gate: async (): Promise<GateResult> => ({
        action: "ask",
        reason: "The browser wants to type.",
        control: { kind: "browser", site: "example.com", verb: "type", why: ["manual"], editField: "text", expiresAt: T0 + 300_000 },
        recheck: async (input, summary, by) => (input.text === "forbidden" ? { action: "deny", reason: `Not that text (${by}).` } : { action: "allow", reason: summary }),
        decided: (d, by) => void decided.push(`${d}:${by}`),
      }),
    }),
  ];
  const allows = (ConversationManager.prototype as unknown as { grantAllows: (this: unknown, id: string, tool: string, model: string, command?: string, scope?: string, input?: Obj) => boolean }).grantAllows;
  const session = new AgentSession({
    id: "chat-1",
    modelId: "fake/m",
    model,
    mode: "ask",
    tools,
    systemPrompt: "sys",
    isAlwaysAllowed: (name, modelId, command, scope, input) => allows.call({ deps: { config } }, "chat-1", name, modelId, command, scope, input),
    onAlwaysScope: (scope) => void sites.push(scope),
  });
  return { session, decided, sites, results };
}

async function until(cond: () => boolean): Promise<void> {
  for (let n = 0; !cond(); n++) {
    if (n > 2000) throw new Error("the session did not get there");
    await new Promise((done) => setTimeout(done, 5));
  }
}

type Ask = Extract<AgentSession["events"][number], { type: "approval_request" }>;
const asksOf = (s: AgentSession) => s.events.filter((e): e is Ask => e.type === "approval_request");
/** Waits for the card number `n` (from 0). */
const card = async (s: AgentSession, n: number) => {
  await until(() => asksOf(s).length > n);
  return asksOf(s)[n]!;
};
const finished = (s: AgentSession) => until(() => s.events.some((e) => e.type === "assistant" && e.text === "done") && !s.busy);

/** The events a card is made of, with the random request ids named in order. */
function cardEvents(s: AgentSession): Obj[] {
  const ids = new Map<string, string>();
  return (s.events as unknown as Obj[])
    .filter((e) => ["approval_request", "approval_result", "tool_call", "tool_result", "note"].includes(e.type as string))
    .map(({ seq: _seq, at: _at, ...e }) => {
      if (typeof e.requestId === "string") e.requestId = ids.get(e.requestId) ?? ids.set(e.requestId, `ask-${ids.size + 1}`).get(e.requestId);
      return e;
    });
}

async function session(): Promise<Obj> {
  const scenarios: Obj[] = [];
  type Parts = ReturnType<typeof sessionFor>;
  const run = async (name: string, calls: Array<[string, Obj]>, act: (p: Parts) => Promise<Obj | void>, gate?: Parameters<typeof sessionFor>[2], permissions: GrantRule[] = []) => {
    const p = sessionFor(calls, { permissions, browserSites: [] }, gate);
    p.session.send("go");
    const answers = (await act(p)) ?? {};
    scenarios.push({ name, calls, ...(gate ? { gate } : {}), permissions, events: cardEvents(p.session), toldModel: p.results, decided: p.decided, sitesKept: p.sites, ...answers });
  };
  const ls: [string, Obj] = ["run_command", { command: "ls", purpose: "See the files" }];
  const write: [string, Obj] = ["write_file", { path: "src/a.ts", content: "x" }];
  const click: [string, Obj] = ["browser_click", { ref: "1" }];

  await run("allow, then deny with a note", [ls, write], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "allow");
    s.approve((await card(s, 1)).requestId, "deny", "Not that file");
    await finished(s);
  });
  await run("always: the same tool is not asked again in this chat", [write, write], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "always");
    await finished(s);
  });
  await run("a dangerous command offers no always, and an always counts once", [["run_command", { command: "rm -rf /" }], ["run_command", { command: "rm -rf /" }]], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "always");
    s.approve((await card(s, 1)).requestId, "deny");
    await finished(s);
  });
  await run("a saved rule: no card", [["run_command", { command: "pnpm test" }], ["run_command", { command: "pnpm test && rm x" }]], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "deny");
    await finished(s);
  }, undefined, [{ tool: "run_command", scope: "conversation", conversationId: "chat-1", command: "pnpm test" }]);
  await run("a second answer changes nothing", [ls], async ({ session: s }) => {
    const id = (await card(s, 0)).requestId;
    const first = s.answerApproval(id, "deny");
    const second = s.answerApproval(id, "allow");
    await finished(s);
    return { answers: [first, second, s.answerApproval("unknown", "allow")], outcome: s.approvalOutcome(id) };
  });
  await run("Stop denies what waits", [ls], async ({ session: s }) => {
    await card(s, 0);
    s.stop();
    await until(() => !s.busy && s.events.some((e) => e.type === "approval_result"));
  });
  await run("a site card: always is for the site", [click], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "always");
    await finished(s);
  });
  await run("a sensitive card: always counts once", [click, click], async ({ session: s }) => {
    s.approve((await card(s, 0)).requestId, "always");
    s.approve((await card(s, 1)).requestId, "allow");
    await finished(s);
  }, { reason: "A sensitive site.", noAlways: true });
  await run("no answer in time counts as denied; a late answer is a duplicate", [click], async ({ session: s }) => {
    const id = (await card(s, 0)).requestId;
    await finished(s);
    return { answers: [s.answerApproval(id, "allow")] };
  }, { reason: "The browser wants to click.", timeoutMs: 20 });

  // A helper's card, shown in the chat, answered or ended with the helper.
  const relayed: Obj[] = [];
  for (const end of ["allow", "stopped"] as const) {
    const { session: s } = sessionFor([], { permissions: [], browserSites: [] });
    const abort = new AbortController();
    const answer = s.relayApproval({ callId: "h1", name: "run_command", input: { command: "ls" }, preview: "ls", reason: "asks", helper: { name: "Tester" }, requestId: "helper-ask" } as unknown as Parameters<typeof s.relayApproval>[0], abort.signal);
    const waiting = s.busy;
    if (end === "allow") s.approve("helper-ask", "allow");
    else abort.abort();
    relayed.push({ end, busy: waiting, answer: await answer, busyAfter: s.busy, events: cardEvents(s) });
  }
  return { part: "session", scenarios, relayed };
}

// ---------- the answer route ----------

/** A yes, a no or a grant from this computer or a phone, on a chat whose model asks the given steps. */
async function route(): Promise<Obj> {
  const scenarios: Obj[] = [];
  interface Send {
    why: string;
    from: "computer" | "phone";
    /** `match` "right" or "wrong" stands for the number shown or another one. */
    body?: Obj;
    /** Which card (from 0); -1: one that does not exist. */
    ask?: number;
    op?: "match" | "answer";
    chat?: string;
    /** Sent only after the card ended by itself. */
    late?: boolean;
  }
  const run = async (name: string, calls: Array<[string, Obj]>, sends: Send[], settings: { numberMatchAsk?: boolean; blockHighRiskPhone?: boolean; gate?: Parameters<typeof sessionFor>[2] } = {}) => {
    const config = { permissions: [] as GrantRule[], browserSites: [] as never[], taskInbox: { installWhenFree: false }, numberMatchAsk: !!settings.numberMatchAsk, blockHighRiskPhone: !!settings.blockHighRiskPhone };
    const p = sessionFor(calls, config, settings.gate);
    let saved = 0;
    const app = Fastify();
    await libraryRoutes(app, {
      paths: { root: "." },
      config,
      library: {},
      updater: {},
      conversations: { open: async (id: string) => (id === "chat-1" ? { session: p.session } : undefined), touch: () => undefined },
      saveConfig: async () => void saved++,
    } as unknown as KesherServices);
    p.session.send("go");
    const steps: Obj[] = [];
    let code = "";
    for (const send of sends) {
      const n = send.ask ?? 0;
      const id = n < 0 ? "no-such-ask" : (await card(p.session, n)).requestId;
      if (send.late) await until(() => p.session.events.some((e) => e.type === "approval_result" && e.requestId === id));
      const url = `/api/conversations/${send.chat ?? "chat-1"}/approvals/${id}${send.op === "match" ? "/match" : ""}`;
      const body = send.body && { ...send.body };
      if (body?.match === "right") body.match = code;
      if (body?.match === "wrong") body.match = code === "10" ? "11" : "10";
      const before = Date.now();
      const res = await app.inject({ method: send.op === "match" ? "GET" : "POST", url, remoteAddress: send.from === "phone" ? "192.168.7.20" : "127.0.0.1", ...(body ? { payload: body } : {}) });
      const out = res.json() as Obj;
      // The code and the choices are random each run: kept as their shape.
      if (typeof out.code === "string") {
        code = out.code;
        out.code = "<the code>";
      }
      if (Array.isArray(out.choices)) out.choices = `<${out.choices.length} numbers${out.choices.includes(code) ? ", the code among them" : ""}>`;
      if (typeof out.expiresAt === "number") out.expiresAt = `<now+${Math.round((out.expiresAt - before) / 60_000)}m>`;
      if (typeof out.askId === "string") out.askId = `ask-${n + 1}`;
      steps.push({ ...send, status: res.statusCode, reply: out });
    }
    // Rules carry the real time: named by how long they last.
    const kept = config.permissions.map(({ createdAt, until: end, ...rule }) => ({ ...rule, ...(end ? { lastsMinutes: Math.round((Date.parse(end) - Date.parse(createdAt!)) / 60_000) } : {}) }));
    p.session.stop();
    await until(() => !p.session.busy);
    await app.close();
    scenarios.push({ name, calls, settings, steps, events: cardEvents(p.session), rules: kept, saved, decided: p.decided, sitesKept: p.sites });
  };
  const ls: [string, Obj] = ["run_command", { command: "pnpm test --filter web" }];
  const write: [string, Obj] = ["write_file", { path: "src/a.ts", content: "x" }];
  const rm: [string, Obj] = ["run_command", { command: "rm -rf /" }];
  const click: [string, Obj] = ["browser_click", { ref: "1" }];
  const yes = { decision: "allow" };

  await run("refused answers, then a second tap", [ls], [
    { why: "no such chat", from: "computer", chat: "chat-9", body: yes },
    { why: "no decision", from: "computer", body: {} },
    { why: "an unknown grant", from: "computer", body: { decision: "allow", grant: "forever" } },
    { why: "an edit with a no", from: "computer", body: { decision: "deny", edit: "x" } },
    { why: "an edit of a card without an edit field", from: "computer", body: { decision: "allow", edit: "x" } },
    { why: "no such ask", from: "computer", ask: -1, body: yes },
    { why: "allow", from: "phone", body: yes },
    { why: "a late deny with a grant", from: "computer", body: { decision: "deny", grant: "revoke" } },
  ]);
  await run("this time: no rule, asked again", [ls, ls], [
    { why: "this time", from: "computer", body: { decision: "allow", grant: "once" } },
    { why: "asked again", from: "computer", ask: 1, body: { decision: "deny", feedback: "no" } },
  ]);
  await run("for this chat, limited to a command's start: not asked again", [ls, ls, write], [
    { why: "grant", from: "computer", body: { decision: "allow", grant: "chat", command: "pnpm test" } },
    { why: "another tool still asks", from: "computer", ask: 1, body: { decision: "allow", grant: "hour" } },
  ]);
  await run("24 hours and until revoked", [write, ls], [
    { why: "a day", from: "phone", body: { decision: "allow", grant: "day" } },
    { why: "until revoked", from: "phone", ask: 1, body: { decision: "always", grant: "revoke" } },
  ]);
  await run("always for a while (the older button)", [ls, ls], [{ why: "for an hour", from: "computer", body: { decision: "always", minutes: 60, scope: "model", command: "pnpm test" } }]);
  await run("always for good", [write, write], [{ why: "for good", from: "computer", body: { decision: "always" } }]);
  await run("a dangerous command is never granted", [rm, rm], [
    { why: "until revoked", from: "computer", body: { decision: "allow", grant: "revoke" } },
    { why: "asked again", from: "computer", ask: 1, body: { decision: "deny" } },
  ]);
  await run("a site card's always is kept by the app", [click], [{ why: "always", from: "computer", body: { decision: "always" } }]);
  await run("number match: the right number", [rm], [
    { why: "the computer sees the code", from: "computer", op: "match" },
    { why: "the phone sees the numbers", from: "phone", op: "match" },
    { why: "a yes without a number", from: "phone", body: yes },
    { why: "the right number", from: "phone", body: { decision: "allow", match: "right" } },
    { why: "asked again after the answer", from: "phone", op: "match" },
  ], { numberMatchAsk: true });
  await run("number match: a wrong number denies", [rm], [
    { why: "the computer sees the code", from: "computer", op: "match" },
    { why: "a wrong number", from: "phone", body: { decision: "allow", match: "wrong" } },
    { why: "then the right one", from: "phone", body: { decision: "allow", match: "right" } },
  ], { numberMatchAsk: true });
  await run("number match: a number without a code, then a deny and a computer need none", [rm, rm, ls], [
    { why: "no code was made", from: "phone", body: { decision: "allow", match: "10" } },
    { why: "a deny", from: "phone", body: { decision: "deny" } },
    { why: "the computer", from: "computer", ask: 1, body: yes },
    { why: "a plain command needs none", from: "phone", ask: 2, op: "match" },
  ], { numberMatchAsk: true });
  await run("number match off", [rm], [{ why: "not required", from: "phone", op: "match" }, { why: "a yes", from: "phone", body: yes }]);
  await run("high-risk steps blocked on the phone", [rm, ls], [
    { why: "the phone is told", from: "phone", op: "match" },
    { why: "a yes", from: "phone", body: yes },
    { why: "an always", from: "phone", body: { decision: "always" } },
    { why: "a deny", from: "phone", body: { decision: "deny" } },
    { why: "a plain command", from: "phone", ask: 1, body: yes },
  ], { numberMatchAsk: true, blockHighRiskPhone: true });
  await run("an edit: invalid, blocked by the gate, then allowed once", [["browser_type", { ref: "1", text: "hello" }]], [
    { why: "nothing changed", from: "computer", body: { decision: "allow", edit: "hello" } },
    { why: "blocked", from: "computer", body: { decision: "allow", edit: "forbidden" } },
    { why: "allowed", from: "computer", body: { decision: "always", edit: "hi there", grant: "revoke" } },
  ]);
  await run("a card that timed out", [click], [
    { why: "no number is asked for", from: "phone", op: "match", late: true },
    { why: "a late allow with a grant keeps nothing", from: "phone", late: true, body: { decision: "allow", grant: "revoke", match: "10" } },
  ], { numberMatchAsk: true, gate: { reason: "The browser wants to click.", timeoutMs: 20 } });
  return { part: "route", scenarios };
}

async function main(): Promise<void> {
  writeGolden("chat-asks", [grants(), rules(), match(), risk(), await hub(), await broker(), await session(), await route()]);
}
await main();
