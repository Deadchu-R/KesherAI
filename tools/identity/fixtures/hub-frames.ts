/**
 * DH4.1 (docs/RUST_TASKS.md): a recording of the PC's link to the cloud hub as the TypeScript behaves today: the HTTP
 * calls, the socket, the frames and what they make the PC do. The hub, the socket, the paired devices and the app's
 * callbacks are stand-ins in this process; nothing leaves it. Made-up data only.
 *
 * Writes `hub-frames.jsonl`; `packages/core/src/hub-frames.scenarios.test.ts` holds it to the TypeScript. One line per
 * scenario, step by step: what was done, then what the PC asked over HTTP, did to the socket, sent and called, what it
 * saved and what its status shows. Sealed envelopes are written as the body they hold (keys, ids and ciphertext are
 * new each run); frames and calls of one step are sorted; task ids are `<task1>`…, the platform `<platform>`; the
 * reconnect jitter is fixed (`Math.random` = 0.5) and the clock is the recording's.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/hub-frames.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - HTTPS POST `/api/pair/start`, `/api/pair/poll`, `/api/ticket`, `/api/rotate` and GET `/api/diag` (15 s each).
 * - A WebSocket to `/ws/device?ticket=…`: open, message, error, close; send, close, kill (handshake 15 s, 64 KiB).
 * - The config's `hub` section and saving it; the PC's key pair; the clock, timers and random numbers.
 * - The envelope crypto (kc/hub.rs); the task board; `notify`, `onSync`, `saveDiag`, `busy`, `agents`, the approvals
 *   (`pending`, `answer`) and the activity runs (`has`, `cancel`, `slowDown`).
 * - Not in this recording: backup relays, research, the connector's queries, task chat, commands, the task inbox,
 *   board, quota and time-left reports (each needs its own callbacks).
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { writeGolden } from "../golden.mjs";

const realTimeout = globalThis.setTimeout;
const realWait = (ms: number) => new Promise((done) => realTimeout(done, ms));
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });
Math.random = () => 0.5;

const { HubClient } = await import("../../../packages/core/src/hub-client.js");
const { TaskBoard } = await import("../../../packages/core/src/task-board.js");
const { generateHubKeys, openEnvelope, sealMessage } = await import("../../../packages/shared/src/index.js");

type Obj = Record<string, unknown>;
type Keys = Awaited<ReturnType<typeof generateHubKeys>>;

/** The made-up devices: two paired phones, a desktop page, one the hub does not list, and the hub itself. */
const keys: Record<string, Keys> = {};
for (const id of ["dphone", "dtablet", "ddesk", "dstranger", "hub"]) keys[id] = await generateHubKeys(true);
const presence = (online: string[]) => [
  { id: "dpc", name: "Test PC", kind: "pc", online: true, publicKey: "" },
  { id: "dphone", name: "Phone", kind: "phone", online: online.includes("dphone"), publicKey: keys.dphone!.publicKey },
  { id: "dtablet", name: "Tablet", kind: "phone", online: online.includes("dtablet"), publicKey: keys.dtablet!.publicKey },
  { id: "ddesk", name: "Desk", kind: "desktop", online: true, publicKey: keys.ddesk!.publicKey },
];

type Step =
  | ["start"]
  | ["pair"]
  | ["stop"]
  | ["sayHello"]
  | ["beat"]
  | ["tick", number]
  | ["open"]
  | ["error", string]
  | ["close"]
  | ["frame", Obj | string]
  | ["welcome", string[], boolean?]
  | ["presence", string[]]
  | ["deliver", string, string, Obj]
  | ["again"]
  | ["approvals", Obj[]]
  | ["reply", string, number, unknown]
  | ["board", string, string]
  | ["busy", boolean];
interface Scenario {
  name: string;
  hub?: Obj;
  steps: Step[];
}

const paired = { token: "made-up-token", deviceId: "dpc" };
const up: Step[] = [["start"], ["open"], ["welcome", ["dphone"]]];
const task = (taskId: string, executor = "pc-local") => ({ type: "task", taskId, title: `Task ${taskId}`, spec: "Do the made-up thing.", executor });
const ask = (requestId: string, more: Obj = {}) => ({ conversationId: "c1", requestId, title: "Chat", tool: "run_command", preview: "echo made-up", reason: "Runs a command.", at: new Date(T0 - 1000).toISOString(), ...more });

const scenarios: Scenario[] = [
  { name: "pairing", hub: { token: undefined, deviceId: undefined, enabled: false }, steps: [["reply", "/api/pair/start", 200, { code: "ABCD-EFGH", pollSecret: "poll-secret", expiresIn: 300 }], ["reply", "/api/pair/poll", 200, { status: "pending" }], ["pair"], ["tick", 3000], ["reply", "/api/pair/poll", 429, { error: "slow down" }], ["tick", 3000], ["reply", "/api/pair/poll", 200, { status: "paired", deviceId: "dpc", token: "made-up-token" }], ["tick", 3000], ["open"]] },
  { name: "pairing refused", hub: { token: undefined, deviceId: undefined }, steps: [["reply", "/api/pair/start", 200, { code: "ABCD-EFGH", pollSecret: "poll-secret" }], ["reply", "/api/pair/poll", 410, { error: "The code expired." }], ["pair"], ["tick", 3000]] },
  { name: "pairing not started", hub: { token: undefined, deviceId: undefined }, steps: [["reply", "/api/pair/start", 500, { error: "No." }], ["pair"]] },
  { name: "off or unpaired does nothing", hub: { enabled: false }, steps: [["start"]] },
  { name: "connect, beat, ping, silence, reconnect", steps: [["start"], ["open"], ["sayHello"], ["tick", 30_000], ["busy", true], ["tick", 15_000], ["tick", 45_000], ["tick", 30_000], ["close"], ["tick", 749], ["tick", 1], ["open"], ["close"], ["tick", 750], ["close"], ["tick", 1500], ["stop"], ["tick", 600_000]] },
  { name: "a refused upgrade", steps: [["start"], ["error", "Unexpected server response: 500 {\"error\":\"x\"}"], ["close"], ["tick", 750], ["error", "connect ECONNREFUSED"], ["close"], ["tick", 1500], ["close"]] },
  { name: "ticket: the PC is unknown", steps: [["reply", "/api/ticket", 401, { error: "unknown device" }], ["start"]] },
  { name: "ticket: forbidden", steps: [["reply", "/api/ticket", 403, {}], ["start"]] },
  { name: "ticket: the daily limit", steps: [["reply", "/api/ticket", 503, { error: "hub-storage-limit", message: "quota" }], ["start"], ["tick", 3_600_000]] },
  { name: "ticket: storage error", steps: [["reply", "/api/ticket", 503, { error: "hub-unavailable", message: "try later" }], ["start"], ["tick", 750]] },
  { name: "ticket: paused", steps: [["reply", "/api/ticket", 503, {}], ["start"], ["tick", 750]] },
  { name: "ticket: too many", steps: [["reply", "/api/ticket", 429, {}], ["start"], ["tick", 750]] },
  { name: "ticket: an error page", steps: [["reply", "/api/ticket", 500, "<html><b>Error 1101</b> Worker threw</html>"], ["start"], ["tick", 750]] },
  { name: "ticket: no answer", steps: [["reply", "/api/ticket", 0, null], ["start"], ["tick", 750]] },
  { name: "ticket: rotate", steps: [["reply", "/api/ticket", 200, { ticket: "old", rotateDue: true }], ["reply", "/api/rotate", 200, { token: "made-up-token-2" }], ["start"]] },
  { name: "ticket: rotate, then refused", steps: [["reply", "/api/ticket", 200, { ticket: "old", rotateDue: true }], ["reply", "/api/rotate", 200, { token: "made-up-token-2" }], ["reply", "/api/ticket-next", 500, { error: "x" }], ["start"]] },
  { name: "frames that change state", steps: [...up, ["frame", "not json"], ["frame", { t: "unknown" }], ["frame", { t: "pause", paused: true }], ["frame", { t: "pause", paused: false }], ["frame", { t: "sync" }], ["frame", { t: "refused", code: "rate-limited" }], ["frame", { t: "refused", code: "bad-frame" }], ["welcome", [], true], ["presence", ["dphone", "dtablet"]], ["frame", { t: "revoked" }], ["tick", 600_000]] },
  { name: "approvals go to the phones when they change", steps: [...up, ["approvals", [ask("r1")]], ["tick", 3000], ["tick", 3000], ["presence", ["dphone", "dtablet"]], ["approvals", [ask("r1"), ask("r2", { kind: "run", title: "Run in Antigravity? Made-up", who: "Antigravity", forWhile: true, userOnly: true, at: new Date(T0 + 5000).toISOString() })]], ["tick", 3000], ["approvals", []], ["tick", 3000]] },
  { name: "answers to approvals", steps: [...up, ["approvals", [ask("r1")]], ["deliver", "dphone", "approval_answer", { type: "approval_answer", conversationId: "c1", requestId: "r1", decision: "allow", forMinutes: 30 }], ["again"], ["deliver", "ddesk", "approval_answer", { type: "approval_answer", conversationId: "c1", requestId: "r1", decision: "allow" }], ["deliver", "dstranger", "approval_answer", { type: "approval_answer", conversationId: "c1", requestId: "r1", decision: "allow" }], ["frame", { t: "deliver", env: { id: 5 } }]] },
  { name: "a task this PC does not take", steps: [...up, ["deliver", "dphone", "task", task("t1")]] },
  { name: "tasks, their results and a cancel", hub: { optIn: { appear: true, acceptTasks: true, acceptLocal: true, acceptAntigravity: true, reportLinks: false } }, steps: [...up, ["deliver", "dphone", "task", task("t1")], ["deliver", "dphone", "task", task("t1")], ["deliver", "dphone", "task", task("t2", "pc-antigravity")], ["board", "t1", "done"], ["beat"], ["beat"], ["deliver", "dphone", "cancel", { type: "cancel", taskId: "t2" }], ["deliver", "dphone", "cancel", { type: "cancel", taskId: "h-run1" }]] },
];

// The committed recording, to know how much each step is expected to do. Absent or older: only the quiet rule applies.
const recorded = await readFile(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/hub-frames.jsonl", import.meta.url), "utf8").then(
  (text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { name: string; steps: Array<{ out: unknown[] }> }),
  () => [],
);

const lines: unknown[] = [];
for (const scenario of scenarios) {
  mock.timers.setTime(T0);
  const dir = await mkdtemp(join(tmpdir(), "hub-frames-"));
  const hub: Obj = { enabled: true, url: "https://hub.example.test", reported: [], optIn: { appear: true, acceptTasks: false, acceptLocal: false, acceptAntigravity: false, reportLinks: false }, ...paired, ...(scenario.hub ?? {}) };
  for (const k of Object.keys(hub)) if (hub[k] === undefined) delete hub[k];
  const board = new TaskBoard(join(dir, "board.json"));
  const taskIds: string[] = [];
  let log: Array<[string, unknown]> = [];
  const note = (what: string, value: unknown = null) => void log.push([what, value]);
  const replies = new Map<string, Array<[number, unknown]>>();
  let tickets = 0;
  let events: { open(): void; message(t: string): void; close(): void; error?(m: string): void } | undefined;
  let pending: Obj[] = [];
  let busy = false;
  let last: Obj | undefined;
  let pcKey = "";
  const fake = (async (url: string, init: { method?: string; headers: Record<string, string>; body?: string }) => {
    const path = new URL(url).pathname;
    const body = init.body === undefined ? undefined : (JSON.parse(init.body) as Obj);
    if (typeof body?.publicKey === "string") {
      pcKey = body.publicKey;
      body.publicKey = "<pc key>";
    }
    note("http", { method: init.method ?? "GET", path, auth: init.headers.authorization ?? null, ...(body ? { body } : {}) });
    let queue = replies.get(path);
    if (path === "/api/ticket" && ++tickets > 1 && replies.get("/api/ticket-next")?.length) queue = replies.get("/api/ticket-next");
    // The reply given for a path stays until another is given; a ticket is handed out when none was given.
    const [status, data] = queue?.[0] ?? (path === "/api/ticket" ? [200, { ticket: "tick1" }] : [404, { error: "no" }]);
    if (!status) throw new Error("no network");
    return new Response(typeof data === "string" ? data : JSON.stringify(data), { status });
  }) as unknown as typeof fetch;

  const opened = async (env: Obj, to: string) => {
    const body = await openEnvelope(env as never, keys[to]!.privateKey, pcKey);
    const { id: _id, iv: _iv, ct: _ct, note: inner, ...rest } = env;
    return { ...rest, body, ...(inner ? { note: await opened(inner as Obj, to) } : {}) };
  };
  const frames: Array<Promise<unknown>> = [];
  const client = new HubClient({
    settings: () => hub as never,
    persist: async () => note("persist", { token: hub.token ?? null, deviceId: hub.deviceId ?? null, enabled: hub.enabled, reported: hub.reported }),
    board,
    version: "test",
    deviceName: "Test PC",
    fetch: fake,
    openSocket: (url, on) => {
      note("socket", { open: url });
      events = on;
      return {
        send: (text) => {
          const frame = JSON.parse(text) as Obj;
          if (frame.t === "send") frames.push(opened(frame.env as Obj, String((frame.env as Obj).to)).then((env) => note("sent", { t: "send", env })));
          else note("sent", "platform" in frame ? { ...frame, platform: "<platform>" } : frame);
        },
        close: () => note("socket", "close"),
        kill: () => note("socket", "kill"),
      };
    },
    notify: (title, body) => note("notify", [title, body]),
    onSync: () => note("onSync"),
    saveDiag: () => note("saveDiag"),
    busy: () => busy,
    agents: () => [],
    approvals: {
      pending: () => pending as never,
      answer: async (...args) => (note("answer", JSON.parse(JSON.stringify(args))), true),
    },
    activity: { has: (id) => id.startsWith("h-"), cancel: async (id) => (note("cancelRun", id), true), slowDown: () => note("slowDown") },
  });
  // The PC makes its key pair on first use; the made-up devices need its public half.
  const own = await (client as unknown as { ownKey(): Promise<Keys> }).ownKey();
  pcKey = own.publicKey;

  // On a loaded machine a step can be silent longer than the quiet rule while still under way, so what the recording
  // has for it is waited for first. A link that does not get there goes on after the wait, and the comparison fails.
  const settle = async (expected = 0) => {
    for (let i = 0; log.length < expected && i < 3000; i++) await realWait(10);
    let seen = -1;
    for (let quiet = 0; quiet < 4; ) {
      await realWait(10);
      await Promise.all(frames);
      quiet = log.length === seen ? quiet + 1 : 0;
      seen = log.length;
    }
  };
  const tidy = async (value: unknown) => {
    for (const t of (await board.read()).tasks) if (!taskIds.includes(t.id)) taskIds.push(t.id);
    let text = JSON.stringify(value);
    taskIds.forEach((id, i) => (text = text.replace(new RegExp(`(board as )${id}\\b`, "g"), `$1<task${i + 1}>`)));
    return JSON.parse(text) as unknown;
  };

  const steps: unknown[] = [];
  for (const step of scenario.steps) {
    const [op, a, b, c] = step as [string, never, never, never];
    log = [];
    let failed: string | undefined;
    if (op === "start") client.start();
    else if (op === "stop") client.stop();
    else if (op === "pair") await client.pair().then((p) => note("pairing", { code: p.code, expiresAt: p.expiresAt }), (e: Error) => (failed = e.message));
    else if (op === "sayHello") client.sayHello();
    else if (op === "beat") client.beat();
    else if (op === "tick") mock.timers.tick(a);
    else if (op === "open") events!.open();
    else if (op === "error") events!.error?.(a);
    else if (op === "close") events!.close();
    else if (op === "frame") events!.message(typeof a === "string" ? a : JSON.stringify(a));
    else if (op === "welcome") events!.message(JSON.stringify({ t: "welcome", hubKey: keys.hub!.publicKey, presence: presence(a), paused: b === true }));
    else if (op === "presence") events!.message(JSON.stringify({ t: "presence", presence: presence(a) }));
    else if (op === "deliver") {
      last = (await sealMessage({ from: a, to: "dpc", kind: b }, c, keys[a as string]!.privateKey, pcKey)) as unknown as Obj;
      events!.message(JSON.stringify({ t: "deliver", env: last }));
    } else if (op === "again") events!.message(JSON.stringify({ t: "deliver", env: last }));
    else if (op === "approvals") pending = a;
    else if (op === "reply") replies.set(a, [[b, c]]);
    else if (op === "board") {
      const item = (await board.read()).tasks.find((t) => t.details?.includes(`hub-task:${a as string}:`))!;
      await board.change("roee", [{ op: "done", id: item.id, result: "Made-up result." }]);
    } else if (op === "busy") busy = a;
    await settle(recorded.find((r) => r.name === scenario.name)?.steps[steps.length]?.out.length);
    // An ack names the envelope's random id.
    const out = (await tidy(log.map(([what, v]) => (what === "sent" && (v as Obj).t === "ack" ? [what, { t: "ack", id: "<id>" }] : [what, v])))) as Array<[string, unknown]>;
    out.sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y), "en"));
    const s = client.status();
    const status = { connected: s.connected, paused: s.paused, paired: s.paired, errorCode: s.errorCode ?? null, lastError: s.lastError ?? null, nextRetryAt: s.nextRetryAt ?? null, pairing: s.pairing?.code ?? null };
    steps.push({ step, ...(failed ? { failed } : {}), out, status });
  }
  client.stop();
  await settle();
  lines.push({ part: "link", name: scenario.name, hub: scenario.hub ?? null, steps });
  await rm(dir, { recursive: true, force: true });
}
mock.timers.reset();
writeGolden("hub-frames", lines);
