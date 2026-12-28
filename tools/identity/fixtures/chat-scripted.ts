/**
 * What the CP1 chat recordings (chat-open.ts and the others) share: the real server on a new data folder, a scripted
 * model, and the cleaning that makes a recording the same on every computer (no paths, clocks or random ids in it).
 * The home folder is moved into the data folder, so nothing of the computer's user is read. Made-up data only.
 */
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "../../../packages/providers/src/index.js";
import { createKesherServer } from "../../../packages/core/src/server.js";
import { writeGolden } from "../golden.mjs";

export type Obj = Record<string, unknown>;
/** A route's answer: read as the recording needs it, without a type per route. */
export type Json = ReturnType<typeof JSON.parse>;

/** One scripted answer: text and tool calls, an error, or `hold` (waits for `release` or Stop). */
export interface Reply {
  text?: string;
  tools?: Array<[name: string, input: Obj]>;
  error?: string;
  hold?: boolean;
  /** The tokens the model reports; without it KesherAI estimates them from the prompt. */
  usage?: [input: number, output: number];
}

/** A message as the model is given it. */
export interface Heard {
  role: string;
  content: string;
}

/** The scripted model: the queue of answers, and what each call asked. */
export class Script {
  readonly queue: Reply[] = [];
  /** One entry per call that took an answer: the last message's role and the user's own words or the tool's output. */
  readonly heard: Heard[] = [];
  private held: Array<() => void> = [];
  private calls = 0;
  /** A call that is answered here and takes nothing from the queue (summaries, checks, memory). */
  side: (system: string, last: string, hasTools: boolean) => Reply | undefined = (_system, _last, hasTools) => (hasTools ? undefined : { text: "ok" });

  push(...replies: Reply[]): void {
    this.queue.push(...replies);
  }

  /** Lets every held answer go. */
  release(): void {
    for (const done of this.held.splice(0)) done();
  }

  async turn(messages: Heard[], hasTools: boolean, signal?: AbortSignal): Promise<{ text: string; toolCalls: Array<{ id: string; name: string; arguments: Obj }>; usage?: { inputTokens: number; outputTokens: number } }> {
    const last = messages.at(-1)!;
    const system = messages[0]?.role === "system" ? messages[0].content : "";
    let reply = this.side(system, last.content, hasTools);
    if (!reply) {
      this.heard.push({ role: last.role, content: typed(last.content) });
      reply = this.queue.shift() ?? { text: "done" };
    }
    if (reply.hold)
      await new Promise<void>((done, fail) => {
        this.held.push(done);
        signal?.addEventListener("abort", () => fail(new Error("aborted")), { once: true });
      });
    if (reply.error) throw new Error(reply.error);
    // A held answer with nothing to say would make the agent ask once more: it says something.
    return { text: reply.text ?? (reply.hold && !reply.tools ? "done" : ""), toolCalls: (reply.tools ?? []).map(([name, input]) => ({ id: `call${++this.calls}`, name, arguments: input })), ...(reply.usage ? { usage: { inputTokens: reply.usage[0], outputTokens: reply.usage[1] } } : {}) };
  }
}

/** A message without what KesherAI itself puts around the user's words (it names folders, dates and the computer). */
export function typed(content: string): string {
  return content
    .replace(/^\[Instructions and context for this chat\][\s\S]*?\[End of the instructions and context\]\n\n/, "")
    .replace(/\n*\[KesherAI\][^\n]*/g, "")
    .trim();
}

function factory(script: Script): ProviderFactory {
  return {
    type: "scripted",
    displayName: "Scripted",
    categories: ["chat"],
    create: (config) => ({
      id: config.id,
      name: "Scripted",
      location: "cloud",
      capabilities: { chat: true, tools: true },
      checkHealth: async () => true,
      listModels: async () => ["m", "n"].map((m) => ({ id: `${config.id}/${m}`, providerId: config.id, providerModelId: m, name: m, category: "chat" as const, location: "cloud" as const, contextLength: 200_000 })),
      chatWithTools: async (req, signal) => script.turn(req.messages as Heard[], !!req.tools?.length, signal),
    }),
  };
}

export async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what = "the recording's step", ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== false) return v;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

/** A short pause for the work a route starts and does not wait for. */
export const settle = (ms = 150) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * The checkpoint host in memory: the real one runs git. It numbers what it is asked to save, keeps who was asked for
 * what in `calls`, and restores nothing.
 */
function fakeCheckpoints(calls: Obj[]) {
  const saved = new Map<string, string[]>();
  let n = 0;
  return {
    snapshot: async (key: string, folder: string, label: string) => {
      const id = String(++n).padStart(40, "0");
      saved.set(key, [...(saved.get(key) ?? []), id]);
      calls.push({ host: "checkpoints.snapshot", key, folder, label, id });
      return { id, files: 1 };
    },
    has: async (key: string, id: string) => !!saved.get(key)?.includes(id),
    restore: async (key: string, folder: string, id: string) => void calls.push({ host: "checkpoints.restore", key, folder, id }),
    forget: async (chat: string) => void calls.push({ host: "checkpoints.forget", chat }),
    usage: async () => ({ bytes: 0, shared: 0, legacy: 0, checkpoints: n }),
    cleanup: async () => ({ freed: 0, removed: 0 }),
  };
}

export interface World {
  /** The data folder. */
  dir: string;
  /** The scripted model's state. */
  script: Script;
  server: Awaited<ReturnType<typeof createKesherServer>>;
  /** What the fake checkpoint host was asked, in order. */
  hostCalls: Obj[];
  /** One request, from this computer or (`phone`) from another device's address with this computer's key. */
  call(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: unknown, from?: "phone", headers?: Record<string, string>): Promise<{ status: number; reply: Json }>;
  /** A new chat or code chat on the scripted model. Code chats get their own made-up folder. */
  chat(body?: Obj): Promise<string>;
  /** The chat as `GET /api/conversations/:id` gives it. */
  get(id: string): Promise<Json>;
  /** Waits until the chat is not answering and nothing waits in its queue (or the queue is paused). */
  idle(id: string): Promise<void>;
  /** A new made-up folder under the data folder. */
  folder(name: string): Promise<string>;
  /** Stops the server and starts it again on the same data folder. */
  restart(): Promise<void>;
  close(): Promise<void>;
}

/** A new world (in UTC): its own data folder and home, the scripted model as the chat and code model, coach learning off. */
export async function world(): Promise<World> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "kesher-rec-")));
  const home = join(dir, "home");
  await mkdir(home, { recursive: true });
  // PATH is emptied too: the start looks for programs (a graphics card's, an editor's), and none is to run.
  Object.assign(process.env, { HOME: home, USERPROFILE: home, APPDATA: join(home, "AppData"), LOCALAPPDATA: join(home, "Local"), PATH: home, TZ: "UTC" });
  const script = new Script();
  const hostCalls: Obj[] = [];
  const checkpoints = fakeCheckpoints(hostCalls);
  const start = async () => {
    const server = await createKesherServer({ dataDir: join(dir, "data"), autodetect: false, pluginRoots: [] });
    (server.services.conversations as unknown as { deps: Obj }).deps.checkpoints = checkpoints;
    server.services.registry.registerFactory(factory(script));
    return server;
  };
  const w: World = {
    dir,
    script,
    server: await start(),
    hostCalls,
    async call(method, url, payload, from, headers = {}) {
      const res = await w.server.app.inject({
        method,
        url,
        remoteAddress: from === "phone" ? "192.168.7.20" : "127.0.0.1",
        headers: { ...(from === "phone" ? { authorization: `Bearer ${w.server.services.config.remote.token}` } : {}), ...headers },
        ...(payload !== undefined ? { payload: payload as object } : {}),
      });
      let reply: unknown = res.body;
      try {
        reply = JSON.parse(res.body);
      } catch {
        // Not JSON: kept as text.
      }
      return { status: res.statusCode, reply };
    },
    async chat(body = {}) {
      const code = body.kind === "code";
      const workspace = code && !body.workspace ? { workspace: await w.folder("example-project") } : {};
      const r = await w.call("POST", "/api/conversations", { kind: "chat", modelId: "scripted/m", auto: false, ...workspace, ...body });
      if (r.status !== 200) throw new Error(`chat not made: ${JSON.stringify(r.reply)}`);
      return r.reply.id as string;
    },
    get: async (id) => (await w.call("GET", `/api/conversations/${id}`)).reply,
    async idle(id) {
      await until(async () => {
        const s = (await w.get(id)).session;
        return !s.busy && (!s.queued?.length || s.queuePaused);
      }, "the chat did not finish");
      await settle();
    },
    async folder(name) {
      const path = join(dir, name);
      await mkdir(path, { recursive: true });
      return path;
    },
    async restart() {
      await w.server.close();
      w.server = await start();
      // The saved connection was made before the scripted type was known again.
      w.server.services.registry.add({ id: "scripted", type: "scripted" });
    },
    async close() {
      script.release();
      await w.server.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    },
  };
  await w.call("POST", "/api/providers", { id: "scripted", type: "scripted" });
  await w.call("PUT", "/api/settings", { activeModels: { chat: "scripted/m", code: "scripted/m" } });
  await w.call("PUT", "/api/coach/settings", { learn: false });
  return w;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const HEX40 = /\b[0-9a-f]{40}\b/g;
const SHORT = /\b(?:(?:h|p)-[0-9a-f]{8}|cc-\d{8}-\d{4}-[0-9a-f]{4})\b/g;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g;
/** A date of 2020 is made-up input (an imported chat's): it is data, and stays in the recording. */
const MADE_UP = /^2020-/;
/** Members whose value is a clock reading or a length of time. */
const CLOCK = new Set(["at", "createdAt", "updatedAt", "startedAt", "endedAt", "askedAt", "interruptedAt", "expiresAt", "lastAt", "since", "statusSince", "ts", "queuedAt", "labelAt"]);
const TIMING = new Set(["ms", "durationMs", "elapsedMs", "genMs", "firstTokenMs", "tookMs", "waitedMs", "seconds"]);
/** Members that count the system prompt, which names folders and the computer: their size differs from PC to PC. */
const SIZES = new Set(["inputTokens", "outputTokens", "cachedTokens", "contextTokens", "tokens", "promptTokens", "usedTokens", "systemTokens", "toolTokens", "savedTokens", "before", "after", "input"]);

const NOISE = new Set(["assistant_delta", "thinking_delta", "usage", "context", "ping"]);

/**
 * A copy of what happened that is the same on every computer: the data folder reads `<data>` (with `/`), random ids are
 * named in the order they appear, and clocks, durations and token counts read `<time>`, `<ms>` and `<n>`.
 */
export function cleaner(w: Pick<World, "dir">): <T>(value: T) => T {
  const names = new Map<string, string>();
  const named = (kind: string, found: string) => names.get(found) ?? names.set(found, `<${kind}-${names.size + 1}>`).get(found)!;
  const roots = [w.dir, w.dir.replaceAll("\\", "/")];
  const text = (s: string): string => {
    let out = s.replaceAll("\r\n", "\n");
    for (const root of roots) out = out.replaceAll(root, "<data>");
    out = out.replace(/<data>[^\s"'`)\]]*/g, (p) => p.replaceAll("\\", "/"));
    // The time of the turn, which KesherAI tells the model.
    out = out.replace(/\[KesherAI\] Now: [^\n]*/g, "[KesherAI] Now: <now>");
    for (const [run, kind] of runs) if (out.includes(run)) out = out.replaceAll(run, named(kind, run));
    // How long helpers took, as the model is told.
    out = out.replace(/(\(\d+ helpers?, )\d+ s\)/g, "$1<s> s)");
    // A helper run's, its plan's and a chat-check run's ids.
    out = out.replace(SHORT, (id) => named(id.startsWith("cc-") ? "checks" : "helper", id));
    return out.replace(UUID, (id) => named("id", id)).replace(HEX40, (id) => named("sha", id)).replace(ISO, (date) => (MADE_UP.test(date) ? date : "<time>"));
  };
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") return CLOCK.has(key) && !MADE_UP.test(v) ? "<time>" : text(v);
    if (typeof v === "number") return CLOCK.has(key) ? "<time>" : TIMING.has(key) ? "<ms>" : SIZES.has(key) ? "<n>" : v;
    // Events that count the prompt (see SIZES) or stream it piece by piece are left out wherever a list holds them.
    if (Array.isArray(v)) return v.filter((x) => !NOISE.has((x as Obj | null)?.type as string)).map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [text(k), walk(x, k)]));
    return v;
  };
  // A run's and a background command's short random ids are also part of addresses and texts, so they are collected
  // first. "00000000" is made up.
  const runs = new Map<string, "run" | "command">();
  const collect = (v: unknown, key: string): void => {
    if ((key === "run" || key === "id") && typeof v === "string" && /^(?!0{8})[0-9a-f]{8}$/.test(v)) runs.set(v, key === "run" ? "run" : "command");
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) collect(x, k);
  };
  return <T>(value: T) => {
    collect(value, "");
    return walk(value, "") as T;
  };
}

/** A chat's events as the recording keeps them: without the text deltas and the token counts. */
export function eventsOf(chat: { events: Obj[] }): Obj[] {
  return chat.events.filter((e) => !NOISE.has(e.type as string));
}

/** What a chat shows after a step: its status and queue, and the events that are new since the last look. */
export function watcher(w: World, id: string): () => Promise<Obj> {
  let seen = 0;
  return async () => {
    const chat = await w.get(id);
    const all = chat.events as Obj[];
    const events = eventsOf({ events: all.filter((e) => (e.seq as number) > seen) });
    seen = Math.max(seen, ...all.map((e) => e.seq as number));
    const s = chat.session;
    return { status: s.status, queued: (s.queued ?? []).map((q: Obj) => ({ text: q.text, ...(q.steer ? { steer: true } : {}) })), ...(s.queuePaused ? { queuePaused: true } : {}), ...(chat.interruptedAt ? { interrupted: true } : {}), events };
  };
}

/** A list of requests and their answers. */
export function steps(w: World) {
  const list: Obj[] = [];
  const ask = async (why: string, method: Parameters<World["call"]>[0], url: string, payload?: unknown, from?: "phone", keep: (reply: Json) => unknown = (reply) => reply) => {
    const r = await w.call(method, url, payload, from);
    list.push({ why, ...(from ? { from } : {}), method, url, ...(payload !== undefined ? { payload } : {}), status: r.status, reply: keep(r.reply) });
    return r.reply;
  };
  return { list, ask };
}

/**
 * Writes `<name>.jsonl`: one line per part, each played in its own new world and cleaned (see {@link cleaner}).
 */
export async function record(name: string, parts: Array<[part: string, play: (w: World) => Promise<Obj>]>): Promise<void> {
  const lines: Obj[] = [];
  const out = { ...process.env };
  for (const [part, play] of parts) {
    const w = await world();
    try {
      const played = await play(w);
      lines.push(cleaner(w)({ part, ...played }));
    } finally {
      await w.close();
      Object.assign(process.env, { HOME: out.HOME, PATH: out.PATH });
    }
  }
  writeGolden(name, lines);
  // The server's own timers would keep the process open.
  process.exit(0);
}
