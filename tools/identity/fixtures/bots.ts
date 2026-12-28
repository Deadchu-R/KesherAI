/**
 * DH6.1 (docs/RUST_TASKS.md): a recording of what the Telegram bot and the Tailscale part say and do, as the TypeScript
 * does them today. Telegram is a stand-in `fetch` and the Tailscale program a stand-in that answers from a script; the
 * chats, names and addresses are made up. No network and no program.
 *
 * Writes `bots.jsonl`; `packages/core/src/bots.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `split` (long texts), `telegram` (one line per story: each step with what was sent to Telegram, what KesherAI was
 * asked and what was saved), `poll` (the long polling and its waits), `routes` (/api/telegram), `tailscale` (the
 * arguments and answers of each call) and `watch` (TailscaleWatch). Pairing codes and button ids are random: each is
 * written as `<codeN>` / `<buttonN>` in the order of first use.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/bots.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Telegram: the `telegram` settings and saving them; POST to `api.telegram.org` (JSON or a form) and a file GET;
 *   new conversation, send, decide, answer, a picture by id, save a file, speech to text, alert, "allowed" (business
 *   mode); the clock, random codes and ids, the wait after a failed poll.
 * - Tailscale: run the command line with arguments (20 s), the clock (status memory), a 10 minute timer, who hears
 *   about an address change, one console warning.
 */
import { mock } from "node:test";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;
mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: T0 });

const { TelegramBridge, splitText, COMMAND_TOOLS } = await import("../../../packages/core/src/telegram.js");
const { Tailscale } = await import("../../../packages/core/src/tailscale.js");
const { TailscaleWatch } = await import("../../../packages/core/src/tailscale-watch.js");
const { telegramRoutes } = await import("../../../packages/core/src/routes/telegram.js");

const lines: Obj[] = [];
const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done));
};

lines.push({
  part: "split",
  cases: [
    ["", 10], ["short", 10], ["one two three four five", 10], ["a".repeat(25), 10], ["first part\n\nsecond part\nthird", 16], ["line one\nline two\nline three", 12], ["  padded  ", 40],
  ].map(([text, limit]) => ({ text, limit, out: splitText(text as string, limit as number) })),
  commandTools: ["run_command", "build_executable", "learn_skill", "computer_screenshot", "browser_click", "browser_type", "browser_open", "browser_read", "write_file"].map((name) => [name, COMMAND_TOOLS.test(name)]),
});

// ---------- Telegram ----------

const TOKEN = `123456789:${"example-made-up-token-".padEnd(35, "x")}`;
const names = new Map<string, string>();
const counts = new Map<string, number>();
const alias = (value: string, kind: string): string => {
  let name = names.get(value);
  if (!name) {
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    names.set(value, (name = `<${kind}${counts.get(kind)}>`));
  }
  return name;
};
let buttons: string[] = [];
/** Names the random button ids (16 url characters) and the pairing codes. */
const named = <T>(v: T): T => {
  if (v === undefined) return v;
  return JSON.parse(
    JSON.stringify(v)
      .replace(/"callback_data":"([A-Za-z0-9_-]{16})"/g, (_a, id: string) => {
        if (!names.has(id)) buttons.push(id);
        return `"callback_data":"${alias(id, "button")}"`;
      })
      .replace(/"code":"([A-Z2-9]{8})"/g, (_a, code: string) => `"code":"${alias(code, "code")}"`),
  ) as T;
};

interface World {
  /** What Telegram answers per method; the default is `{ ok: true, result: true }`. */
  answers?: Record<string, Obj>;
  file?: { status?: number; bytes?: number };
  allowed?: boolean;
  send?: string;
  noSave?: boolean;
  noTranscribe?: boolean;
  heard?: string;
  config?: Obj;
}
let log: unknown[] = [];
function bridge(world: World) {
  const config = { enabled: true, token: TOKEN, chats: [] as number[], conversations: {} as Record<string, string>, ...structuredClone(world.config ?? {}) };
  let conversations = 0;
  const http = (async (url: string, request: { method?: string; body?: unknown }) => {
    const path = url.replace(TOKEN, "<token>").replace("https://api.telegram.org", "");
    if (path.startsWith("/file/")) {
      log.push({ get: path });
      const status = world.file?.status ?? 200;
      return { ok: status === 200, status, arrayBuffer: async () => new ArrayBuffer(world.file?.bytes ?? 3) };
    }
    const method = path.split("/").pop()!;
    const body = request.body instanceof FormData ? { form: await Promise.all([...request.body].map(async ([k, v]) => [k, typeof v === "string" ? v : { name: v.name, type: v.type, bytes: v.size }])) } : (JSON.parse(String(request.body)) as Obj);
    log.push({ post: method, body });
    const answer = world.answers?.[method] ?? { ok: true, result: method === "getMe" ? { username: "example_bot" } : method === "getFile" ? { file_path: "voice/file_1.oga" } : true };
    if (answer.throws) throw new Error(String(answer.throws));
    return { status: Number(answer.status ?? 200), json: async () => answer };
  }) as never;
  const it = new TelegramBridge(config, async () => void log.push({ save: structuredClone({ ...config, token: config.token ? "<token>" : null }) }), {
    newConversation: async (title) => (log.push({ newConversation: title }), `conv-${++conversations}`),
    send: async (id, text) => {
      log.push({ send: [id, text] });
      if (world.send) throw new Error(world.send);
    },
    decide: async (c, r, d) => (log.push({ decide: [c, r, d] }), r !== "gone"),
    answer: async (c, q, t) => (log.push({ answer: [c, q, t] }), true),
    image: async (id) => (log.push({ image: id }), id === "missing" ? undefined : { data: new Uint8Array([1, 2, 3, 4]), mimeType: "image/png" }),
    alert: (title, body) => void log.push({ alert: [title, body] }),
    allowed: () => world.allowed !== false,
    ...(world.noSave ? {} : { saveFile: async (id: string, name: string, data: Uint8Array) => (log.push({ saveFile: [id, name, data.length] }), `uploads/${name}`) }),
    ...(world.noTranscribe ? {} : { transcribe: async (data: Uint8Array, ext: string) => (log.push({ transcribe: [data.length, ext] }), world.heard ?? "  heard example words  ") }),
  }, http);
  return { it, config };
}

type Bridge = ReturnType<typeof bridge>["it"];
let updates = 0;
const person = { first_name: "Example", last_name: "Person", username: "example_person" };
const msg = (text: string | undefined, more: Obj = {}, chat = 1001) => ({ update_id: ++updates, message: { chat: { id: chat, type: "private" }, from: person, ...(text === undefined ? {} : { text }), ...more } });
const press = (button: number, chat = 1001, more: Obj = {}) => ({ button, chat, more });
type Step = [string, ...unknown[]];
const paired = { chats: [1001], conversations: { "1001": "conv-a" }, chatInfo: { "1001": { name: "Example Person", pairedAt: "2026-12-01T10:00:00.000Z" } } };

async function story(name: string, world: World, steps: Step[]): Promise<void> {
  mock.timers.setTime(T0);
  names.clear();
  counts.clear();
  buttons = [];
  updates = 0;
  const { it } = bridge(world);
  let code = "";
  const out: unknown[] = [];
  for (const [op, a, b] of steps) {
    log = [];
    let result: unknown = null;
    let step: unknown = [op, ...(a === undefined ? [] : [a]), ...(b === undefined ? [] : [b])];
    try {
      if (op === "update") await it.handle(a as never);
      else if (op === "pairing") {
        const p = it.startPairing();
        code = p.code;
        result = p;
      } else if (op === "code") {
        // `/start <code>`: the right one, or a wrong one of the same shape.
        const right = a === "right" ? code : a === "lower" ? code.toLowerCase() : code === "AAAAAAAA" ? "BBBBBBBB" : "AAAAAAAA";
        await it.handle(msg(`/start ${right}`, {}, (b as number) ?? 1001) as never);
      } else if (op === "press") {
        const p = a as ReturnType<typeof press>;
        await it.handle({ update_id: ++updates, callback_query: { id: `q${updates}`, data: buttons[p.button] ?? "nothing", from: {}, message: { chat: { id: p.chat }, message_id: 50 }, ...p.more } } as never);
      } else if (op === "event") it.onConversationEvent(a as string, b as never);
      else if (op === "time") mock.timers.setTime(Date.now() + (a as number));
      else if (op === "start") it.start();
      else if (op === "stop") it.stop();
      else if (op === "status") result = it.status();
      else result = await (it[op as keyof Bridge] as (...args: unknown[]) => unknown).call(it, ...(a === undefined ? [] : [a]));
    } catch (e) {
      result = { error: (e as Error).message };
    }
    await settle();
    // The polling itself is recorded in `poll`: here only that it was asked for.
    const seen = log.filter((l) => !["getUpdates", "getMe"].includes((l as { post?: string }).post ?? "") || op === "setToken");
    step = named(step);
    out.push({ step, ...(result === null || result === undefined ? {} : { result: named(result) }), ...(seen.length ? { log: named(seen) } : {}) });
  }
  it.stop();
  lines.push({ part: "telegram", name, world, steps: out });
}

// Long polling never answers here unless the world scripts it.
const idle = { getUpdates: { throws: "no updates in this story" } };

await story("pairing", { answers: idle }, [
  ["update", msg("/start AAAAAAAA")],
  ["pairing"],
  ["status"],
  ["update", msg("hello")],
  ["update", msg("/start abc")],
  ["code", "wrong"],
  ["code", "lower"],
  ["status"],
  ["code", "right", 1002],
  ["unpair", 9],
  ["unpair", 1001],
  ["status"],
]);
await story("pairing closes", { answers: idle }, [["pairing"], ["code", "wrong"], ["code", "wrong"], ["code", "wrong"], ["code", "wrong"], ["code", "wrong"], ["code", "right"], ["pairing"], ["time", 10 * MIN + 1], ["status"], ["code", "right"], ["pairing"], ["stopPairing"], ["code", "right"]]);
await story("pairing with no name", { answers: idle }, [["pairing"], ["code", "right"], ["update", msg("hi", { from: {} }, 1003)], ["pairing"], ["update", { update_id: 90, message: { chat: { id: 1003, type: "private" }, text: "/start NOPENOPE" } }]]);
await story("who is not heard", { config: paired }, [
  ["update", msg("hi", { chat: { id: 1001, type: "group" } })],
  ["update", msg("hi", { from: { is_bot: true } })],
  ["update", msg("hi", { forward_origin: {} })],
  ["update", msg("hi", { forward_from: {} })],
  ["update", msg("hi", { via_bot: {} })],
  ["update", { update_id: 1 }],
  ["update", msg("hi", {}, 4242)],
]);
await story("commands and text", { config: { ...paired, conversations: {} } }, [
  ["update", msg("/help")], ["update", msg("/start")], ["update", msg("/start AAAAAAAA")], ["update", msg("  ")], ["update", msg(undefined, { sticker: {} })],
  ["update", msg("Please fold an example boat, the long way round, with a sail on top")], ["update", msg("and paint it")], ["update", msg("/new")], ["update", msg("again")],
  ["update", msg("/lock")], ["status"],
]);
await story("rate limit", { config: paired }, [...Array.from({ length: 22 }, (_v, i): Step => ["update", msg(`m${i + 1}`)]), ["time", 10 * MIN], ["update", msg("later")]]);
await story("voice and pictures", { config: paired }, [
  ["update", msg(undefined, { voice: { file_id: "v1", file_size: 10 } })],
  ["update", msg("note this", { audio: { file_id: "a1" } })],
  ["update", msg(undefined, { photo: [{ file_id: "small" }, { file_id: "big", file_size: 20 }] })],
  ["update", msg("what is it", { document: { file_id: "d1", mime_type: "image/png" } })],
  ["update", msg(undefined, { document: { file_id: "d2", mime_type: "image/webp" } })],
  ["update", msg(undefined, { document: { file_id: "d3", mime_type: "application/pdf" } })],
  ["update", msg(undefined, { voice: { file_id: "v2", file_size: 21 * 1024 * 1024 } })],
]);
await story("no speech, no files", { config: paired, noSave: true, noTranscribe: true }, [["update", msg(undefined, { voice: { file_id: "v" } })], ["update", msg(undefined, { photo: [{ file_id: "p" }] })]]);
await story("nothing heard", { config: paired, heard: "   " }, [["update", msg(undefined, { voice: { file_id: "v" } })]]);
for (const [name, file, getFile] of [
  ["a path out of the folder", {}, { file_path: "../x" }],
  ["a path with a space", {}, { file_path: "a b" }],
  ["no path", {}, {}],
  ["too big by Telegram", {}, { file_path: "a/b", file_size: 21 * 1024 * 1024 }],
  ["download refused", { status: 404 }, { file_path: "a/b" }],
  ["download too big", { bytes: 20 * 1024 * 1024 + 1 }, { file_path: "a/b" }],
] as const) await story(name, { config: paired, file, answers: { getFile: { ok: true, result: getFile } } }, [["update", msg(undefined, { voice: { file_id: "v" } })]]);
await story("the chat is gone", { config: paired, send: "Conversation not found" }, [["update", msg("hi")], ["status"]]);
await story("sending fails", { config: paired, send: "busy" }, [["update", msg("hi")]]);

const running: World = { config: paired, answers: idle };
const approval = (requestId: string, name: string, preview?: string) => ({ type: "approval_request", requestId, name, reason: "Example reason.", ...(preview ? { preview } : {}) });
await story("what the chat sees", running, [
  ["event", "conv-a", { type: "assistant", text: "before the start" }],
  ["start"],
  ["event", "other", { type: "status", status: "running" }],
  ["event", "conv-a", { type: "status", status: "running" }],
  ["event", "conv-a", { type: "assistant", text: "first" }],
  ["event", "conv-a", { type: "assistant", text: "   " }],
  ["event", "conv-a", { type: "assistant", text: `${"A long example paragraph.\n\n".repeat(200)}end` }],
  ["event", "conv-a", { type: "status", status: "idle" }],
  ["event", "conv-a", { type: "status", status: "idle" }],
  ["event", "conv-a", { type: "status", status: "error", message: "It broke." }],
  ["event", "conv-a", { type: "status", status: "error" }],
  ["event", "conv-a", { type: "tool_result", ok: true, assetIds: ["p1", "missing"] }],
  ["event", "conv-a", { type: "tool_result", ok: false, assetIds: ["p2"] }],
  ["broadcast", "A made-up routine result."],
  ["stop"],
  ["broadcast", "nobody hears"],
]);
await story("approvals", running, [
  ["start"],
  ["event", "conv-a", approval("r1", "write_file", "p".repeat(700))],
  ["press", press(0, 4242)],
  ["press", press(0, 1001, { from: { is_bot: true } })],
  ["press", press(0)],
  ["press", press(1)],
  ["event", "conv-a", approval("r2", "run_command", "make example")],
  ["event", "conv-a", approval("gone", "write_file")],
  ["press", press(3)],
  ["event", "conv-a", approval("r3", "write_file")],
  ["time", 15 * MIN + 1],
  ["press", press(4)],
  ["setApproveCommands", true],
  ["event", "conv-a", approval("r4", "run_command", "make example")],
  ["press", press(6)],
]);
await story("questions", running, [
  ["start"],
  ["event", "conv-a", { type: "question", questionId: "q1", question: "Which one?", options: ["One", "T".repeat(70)] }],
  ["press", press(1)],
  ["press", press(0)],
  ["event", "conv-a", { type: "question", questionId: "q2", question: "Free words?" }],
  ["event", "conv-a", { type: "question", questionId: "q3", question: "ignored", items: [{ question: "Colour?", options: [{ label: "Red", description: "warm" }, { label: "Blue" }] }, { question: "Size?", options: [] }] }],
  ["event", "conv-a", { type: "question", questionId: "q4", question: "Pick some", items: [{ question: "Pick", multiSelect: true, options: [{ label: "A" }] }] }],
  ["event", "conv-a", { type: "question", questionId: "q5", question: "One item", items: [{ question: "One item", options: Array.from({ length: 10 }, (_v, i) => ({ label: `o${i}` })) }] }],
]);
await story("token", { config: { ...paired, enabled: false, token: undefined }, answers: idle }, [["setEnabled", true], ["setToken", "not a token"], ["setToken", `  ${TOKEN}  `], ["status"], ["setEnabled", false], ["setEnabled", true], ["forget"], ["status"]]);
await story("token refused", { config: paired, answers: { getMe: { ok: false, status: 401, description: "Unauthorized" } } }, [["setToken", TOKEN], ["status"]]);
await story("token, no words", { config: paired, answers: { getMe: { ok: false, status: 502 } } }, [["setToken", TOKEN]]);
await story("not allowed", { config: paired, allowed: false }, [["start"], ["status"]]);

// ---------- long polling ----------

{
  mock.timers.setTime(T0);
  const script: Array<Obj | "hang"> = [
    { ok: true, result: [msg("/help"), { update_id: 40 }] },
    { throws: "offline" }, { ok: false, status: 409, description: "Conflict: example" }, { throws: "offline" }, { ok: true, result: [] }, { throws: "offline" }, "hang",
  ];
  const world = { allowed: true };
  const polls: unknown[] = [];
  let release: (() => void) | undefined;
  const it = new TelegramBridge({ enabled: true, token: TOKEN, chats: [1001], conversations: {} }, async () => undefined, { allowed: () => world.allowed } as never, (async (url: string, request: { body: string }) => {
    const method = url.split("/").pop()!;
    if (method !== "getUpdates") {
      polls.push({ at: Date.now() - T0, post: method });
      return { status: 200, json: async () => ({ ok: true, result: { username: "example_bot" } }) };
    }
    const next = script.shift() ?? "hang";
    polls.push({ at: Date.now() - T0, post: method, body: JSON.parse(request.body), answer: next });
    if (next === "hang") await new Promise<void>((done) => (release = done));
    else if (next.throws) throw new Error(String(next.throws));
    return { status: Number((next as Obj).status ?? 200), json: async () => (next === "hang" ? { ok: true, result: [] } : next) };
  }) as never);
  it.start();
  it.start();
  const states: unknown[] = [];
  for (let second = 0; second < 12; second++) {
    await settle();
    const s = it.status();
    states.push({ second, running: s.running, error: s.error ?? null });
    mock.timers.tick(1000);
  }
  await settle();
  world.allowed = false;
  release!();
  await settle();
  const end = it.status();
  lines.push({ part: "poll", polls, states, stopped: { running: end.running, log: end.log } });
  it.stop();
}

// ---------- routes ----------

{
  mock.timers.setTime(T0);
  names.clear();
  counts.clear();
  log = [];
  const { it } = bridge({ config: paired, answers: idle });
  const app = Fastify();
  await telegramRoutes(app, it);
  const calls: unknown[] = [];
  const requests: Array<[string, string, string, Obj?]> = [
    ["POST", "/api/telegram/pair", "127.0.0.1"], ["GET", "/api/telegram", "127.0.0.1"], ["GET", "/api/telegram", "192.0.2.7"], ["PUT", "/api/telegram", "192.0.2.7", { enabled: false }],
    ["POST", "/api/telegram/pair", "192.0.2.7"], ["DELETE", "/api/telegram/pair", "192.0.2.7"], ["DELETE", "/api/telegram/chats/1001", "192.0.2.7"], ["DELETE", "/api/telegram", "192.0.2.7"],
    ["DELETE", "/api/telegram/pair", "127.0.0.1"], ["PUT", "/api/telegram", "127.0.0.1", { token: "bad" }], ["PUT", "/api/telegram", "127.0.0.1", { approveCommands: true, enabled: false }],
    ["DELETE", "/api/telegram/chats/1001", "127.0.0.1"], ["DELETE", "/api/telegram", "127.0.0.1"],
  ];
  for (const [method, url, from, body] of requests) {
    const r = await app.inject({ method: method as "GET", url, remoteAddress: from, ...(body ? { payload: body } : {}) });
    calls.push({ method, url, from, body: body ?? null, status: r.statusCode, answer: named(r.json()) });
  }
  lines.push({ part: "routes", calls });
  it.stop();
  await app.close();
}

// ---------- Tailscale ----------

const STATUS = JSON.stringify({ BackendState: "Running", Self: { DNSName: "example-pc.example-net.ts.net.", TailscaleIPs: ["fd7a:115c:a1e0::1", "100.64.0.10"] } });
type Cli = Record<string, string | { fails: string }>;
const serveOn = JSON.stringify({ Web: { "example-pc.example-net.ts.net:443": { Handlers: { "/": { Proxy: "http://100.64.0.10:4100" } } } } });
const HTTPS_LINK = "HTTPS is off. Visit https://login.tailscale.com/f/serve?node=example to turn it on.";
function tailscale(cli: Cli, ran: unknown[]) {
  return new Tailscale(async (args) => {
    const key = args.join(" ");
    ran.push(key);
    const out = cli[key] ?? "";
    if (typeof out !== "string") throw new Error(out.fails);
    return out;
  }, 60_000, () => Date.now());
}
const running0: Cli = { "status --json": STATUS, "serve status --json": "{}" };
const worlds: Array<[string, Cli, Array<[string, ...unknown[]]>]> = [
  ["not installed", { "status --json": { fails: "spawn tailscale ENOENT" } }, [["status", 4100], ["self"], ["direct", 4100], ["funnelActive"], ["closeFunnel", 4100, "100.64.0.10"]]],
  ["installed, broken", { "status --json": { fails: "daemon not reachable" } }, [["status", 4100]]],
  ["stopped", { "status --json": JSON.stringify({ BackendState: "Stopped", Self: {} }), "serve status --json": "{}" }, [["status", 4100], ["self"], ["direct", 4100]]],
  ["running, not served", running0, [["status", 4100], ["self"], ["direct", 4100], ["funnelActive"], ["enable", 4100, "100.64.0.10"], ["disable", 4100], ["funnel", 4100, "100.64.0.10"], ["funnelOff"], ["game", 4200, "127.0.0.1", false], ["game", 4200, "127.0.0.1", true], ["gameOff"]]],
  ["served", { ...running0, "serve status --json": serveOn }, [["status", 4100], ["status", 4200], ["direct", 4100]]],
  ["old, no serve status", { "status --json": STATUS, "serve status --json": { fails: "unknown command" } }, [["status", 4100], ["funnelActive"]]],
  ["https not turned on", { ...running0, "serve --bg --https=443 http://100.64.0.10:4100": { fails: HTTPS_LINK }, "funnel --bg --https=443 http://100.64.0.10:4100": { fails: HTTPS_LINK } }, [["enable", 4100, "100.64.0.10"], ["funnel", 4100, "100.64.0.10"]]],
  ["refused", { ...running0, "serve --bg --https=443 http://100.64.0.10:4100": { fails: "e".repeat(500) }, "funnel --bg --https=443 http://100.64.0.10:4100": { fails: "no" }, "serve --bg --https=8443 http://127.0.0.1:4200": { fails: "no" }, "serve --https=443 off": { fails: "no" } }, [["enable", 4100, "100.64.0.10"], ["funnel", 4100, "100.64.0.10"], ["game", 4200, "127.0.0.1", false], ["disable", 4100]]],
  ["a funnel left on", { "status --json": STATUS, "serve status --json": JSON.stringify({ AllowFunnel: { "example-pc.example-net.ts.net:443": true } }) }, [["funnelActive"], ["closeFunnel", 4100, "100.64.0.10"], ["closeFunnel", 4100]]],
  ["status is kept a minute", running0, [["self"], ["self"], ["wait", 59_999], ["self"], ["wait", 1], ["self"], ["funnelOff"], ["self"]]],
];
for (const [name, cli, calls] of worlds) {
  mock.timers.setTime(T0);
  const ran: unknown[] = [];
  const ts = tailscale(cli, ran);
  const steps: unknown[] = [];
  for (const [op, ...args] of calls) {
    ran.length = 0;
    let result: unknown;
    if (op === "wait") mock.timers.setTime(Date.now() + (args[0] as number));
    else {
      try {
        result = await (ts[op as "status"] as (...a: unknown[]) => Promise<unknown>).call(ts, ...args);
      } catch (e) {
        result = { error: (e as Error).message };
      }
    }
    steps.push({ call: [op, ...args], ran: [...ran], result: result ?? null });
  }
  lines.push({ part: "tailscale", name, cli, steps });
}

for (const [name, funnel, o] of [
  ["a funnel is closed", true, { allowFunnel: false, remoteOn: true }],
  ["closed with remote access off", true, { allowFunnel: false, remoteOn: false }],
  ["the user allowed it", true, { allowFunnel: true, remoteOn: true }],
  ["nothing to close", false, { allowFunnel: false, remoteOn: true }],
] as const) {
  mock.timers.setTime(T0);
  const ran: unknown[] = [];
  const cli: Cli = { "status --json": STATUS, "serve status --json": funnel ? JSON.stringify({ AllowFunnel: { x: true } }) : "{}" };
  const changes: unknown[] = [];
  const warned: unknown[] = [];
  const warn = console.warn;
  console.warn = (text: string) => void warned.push(text);
  const watch = new TailscaleWatch(tailscale(cli, ran), { port: () => 4100, allowFunnel: () => o.allowFunnel, remoteOn: () => o.remoteOn, onChange: (d) => void changes.push(d ?? null) });
  const closed = await watch.start();
  const steps: unknown[] = [{ start: { closed, ran: [...ran], changes: changes.splice(0), current: watch.current() ?? null, warned: warned.splice(0) } }];
  for (const [what, edit] of [["same", {}], ["served now", { "serve status --json": serveOn }], ["gone", { "status --json": { fails: "daemon not reachable" }, "serve status --json": "{}" }]] as const) {
    Object.assign(cli, edit);
    ran.length = 0;
    mock.timers.tick(10 * MIN);
    await settle();
    steps.push({ [what]: { ran: [...ran], changes: changes.splice(0), current: watch.current() ?? null } });
  }
  watch.stop();
  ran.length = 0;
  mock.timers.tick(10 * MIN);
  await settle();
  steps.push({ stopped: { ran: [...ran] } });
  console.warn = warn;
  lines.push({ part: "watch", name, o, steps });
}
mock.timers.reset();
writeGolden("bots", lines);
