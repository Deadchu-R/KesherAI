/**
 * The app's switch of the chat turns group (CP9, the smallest end to end): while kesherd holds `turns.owner`, a plain
 * chat's message, Stop and live events are kesherd's (`/api/turns/chats`), and the app runs no turn. Every other change
 * of a chat is refused then, as the app must not make it in kesherd's place. The app takes the turns only when the
 * group is ready (rust-groups/turns.ts), which it is not, and gives them back as soon as the settings say so.
 *
 * kesherd runs no plugin hook, task write guard or call gate: a chat any of them applies to is not sent there.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AgentEvent, AgentSessionInfo, Conversation } from "@kesher/shared";
import type { KesherConfig } from "./config.js";
import { keepTurnsWithApp } from "./kesherd-chat-engine.js";
import { isLoopbackUrl, kesherdTarget, pickKesherd, type KesherdLink } from "./kesherd-probe.js";
import { startSSE } from "./sse.js";

/** What the switch needs of the app. */
export interface HostedTurnsDeps {
  config: Pick<KesherConfig, "kesherd">;
  dataDir: string;
  link?: () => KesherdLink | undefined;
  /** The group's `ready` (tests set it). */
  ready: boolean;
  /** A self-work worker keeps its own chats. */
  worker?: boolean;
  /** How many commands of plugin hooks are on now. */
  hookCount: () => number;
  chat: (id: string) => Promise<Conversation | undefined>;
  /** Drops the app's own copy of the chat, so that kesherd is its only writer; else why it must stay. */
  leave: (id: string) => string | undefined;
  /** fetch (tests). */
  fetch?: typeof fetch;
  /** The wait between two looks at a running and at a resting chat (tests). */
  pollMs?: [number, number];
}

const OWNER = "/api/turns/owner";
const CHAT = "/api/conversations/:id";
/** The app's own statement to kesherd of what it checked (`port/turn_chats.rs`). */
const CLEAR = "hooks,guard,gate";

/** The refusal of what only the app does, while kesherd has the turns. */
export const TURNS_AWAY = "The new engine holds the chat turns, and it does not do this yet. Turn it off for chats to go on.";

const TURNS_AWAY_HE = "המנוע החדש מחזיק את תורות הצ'אט ועדיין לא עושה את זה. כדי להמשיך, כבו אותו עבור צ'אטים.";

type Answer = { status: number; value: unknown };

/** The app's side of the group. */
export class HostedTurns {
  private held = false;
  private started: Promise<void> = Promise.resolve();

  /** @param o - What the switch needs of the app. */
  constructor(private readonly o: HostedTurnsDeps) {}

  /** Whether kesherd holds the chat turns: the app starts no turn then. */
  get holds(): boolean {
    return this.held;
  }

  /** As {@link holds}, but settings that no longer choose kesherd give the turns back first. */
  async away(): Promise<boolean> {
    await this.started;
    return this.held && (this.chosen() || !(await this.giveBack()));
  }

  private chosen(): boolean {
    const k = this.o.config.kesherd;
    return !this.o.worker && k.enabled === true && k.owners?.["turns"] === "kesherd";
  }

  /** One request to kesherd; undefined when there is no answer. */
  private async ask(method: "GET" | "POST", path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer | undefined> {
    try {
      const link = this.o.link?.();
      const { target } = await pickKesherd(kesherdTarget(this.o.config.kesherd, process.env), link);
      if (!target.token || !isLoopbackUrl(target.url)) return undefined;
      const url = new URL(`${target.url}${path}`);
      if (url.pathname !== new URL(target.url).pathname.replace(/\/$/, "") + path.split("?")[0]) return undefined;
      const named = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, encodeURIComponent(v)]));
      const r = await (this.o.fetch ?? fetch)(url, {
        method,
        headers: { ...named, authorization: `Bearer ${target.token}`, "x-kesher-data": encodeURIComponent(this.o.dataDir), ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
      });
      return { status: r.status, value: await r.json().catch(() => undefined) };
    } catch {
      return undefined;
    }
  }

  private async owner(want?: "app" | "kesherd"): Promise<string | undefined> {
    const r = await this.ask(want ? "POST" : "GET", OWNER, want ? { owner: want } : undefined);
    return r?.status === 200 ? (r.value as { owner?: string } | undefined)?.owner : undefined;
  }

  /**
   * Call once when the app starts: takes the turns when they are chosen and the group is ready; else gives back a lock
   * kesherd still holds (asked only where a lock was ever taken: its file stays).
   */
  start(): Promise<void> {
    this.started = (async () => {
      if (this.chosen() && this.o.ready) {
        this.held = (await this.owner("kesherd")) === "kesherd";
        if (!this.held) console.warn("[hosted-turns] the new engine did not take the chat turns: the app keeps them.");
        return;
      }
      const link = this.o.link?.();
      await keepTurnsWithApp({ config: this.o.config, dataDir: this.o.dataDir, ...(this.o.worker ? { worker: true } : {}), ...(link ? { link } : {}), ...(this.o.fetch ? { fetch: this.o.fetch } : {}) });
      // No longer chosen: a lock from before is given back too.
      if (!this.o.worker && this.o.config.kesherd.enabled === true && !this.chosen() && existsSync(join(this.o.dataDir, "turns.owner.lock"))) {
        if ((await this.owner()) === "kesherd") await this.owner("app");
      }
    })();
    return this.started;
  }

  /** Gives the turns back; they stay kesherd's until it says so, or no longer holds them. */
  async giveBack(): Promise<boolean> {
    if (!this.held) return true;
    if ((await this.owner("app")) === "app") this.held = false;
    return !this.held;
  }

  /** Why this chat is not sent to kesherd; else the chat as the file has it. */
  private async takes(id: string): Promise<{ chat: Conversation } | { why: string }> {
    if (this.o.config.kesherd.sessions) return { why: "Chat storage runs in the new engine too." };
    if (this.o.hookCount()) return { why: "A plugin has hooks, which the new engine does not run." };
    const kept = this.o.leave(id);
    if (kept) return { why: kept };
    const chat = await this.o.chat(id);
    if (!chat) return { why: "Conversation not found" };
    if (!chat.modelId || chat.modelId.startsWith("agent/")) return { why: "The new engine runs only a model chosen in the chat." };
    if (chat.team?.length || chat.group?.length || chat.personaId || chat.toolsOff?.length) return { why: "This chat uses a team, a persona or tool switches." };
    return { chat };
  }

  /** Before the route's handler: answers what is kesherd's. */
  private async handle(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.started;
    if (!this.held) return;
    if (!this.chosen() && (await this.giveBack())) return;
    const route = request.routeOptions?.url ?? "";
    const id = (request.params as { id?: string }).id ?? "";
    const plain = /^[\w-]{1,100}$/.test(id);
    const refuse = (why: string) => reply.code(409).send({ error: why, errorHe: TURNS_AWAY_HE });
    if (request.method === "GET" || request.method === "HEAD") {
      // A read is the app's, from the file: its own copy of the chat is dropped first.
      if (route !== `${CHAT}/events`) return void (plain && this.o.leave(id));
      const taken = plain ? await this.takes(id) : undefined;
      return taken && "chat" in taken ? this.events(request, reply, taken.chat) : undefined;
    }
    const act = route === `${CHAT}/messages` ? "messages" : route === `${CHAT}/stop` ? "stop" : undefined;
    if (!act || request.method !== "POST" || !plain) return refuse(TURNS_AWAY);
    const taken = await this.takes(id);
    if ("why" in taken) return refuse(`${taken.why} ${TURNS_AWAY}`);
    const body = (request.body ?? {}) as { text?: unknown; web?: unknown; steer?: unknown; voice?: unknown; after?: unknown };
    if (act === "messages" && (typeof body.text !== "string" || !body.text.trim())) return reply.code(400).send({ error: "Empty message" });
    if (act === "messages" && body.voice) return refuse(TURNS_AWAY);
    const sent = act === "messages" ? { text: (body.text as string).trim(), ...(body.web === true ? { web: true } : {}), ...(body.steer === true ? { steer: true } : {}) } : body.after === "next" || body.after === "clear" ? { after: body.after } : {};
    const headers: Record<string, string> = act === "messages" ? { "x-kesher-clear": CLEAR, ...(taken.chat.workspace ? { "x-kesher-folder": taken.chat.workspace } : {}) } : {};
    const r = await this.ask("POST", `/api/turns/chats/${id}/${act}`, sent, headers);
    // No answer: it may have been taken, and the app must not run it too.
    if (!r) return reply.code(502).send({ error: "The new engine did not answer, so it is not known whether the message was taken. Check and try again." });
    if (r.status === 503) {
      // Declined: when kesherd no longer has the turns (it was restarted), the app answers.
      if ((await this.owner()) !== "app") return refuse(TURNS_AWAY);
      this.held = false;
      return;
    }
    return reply.code(r.status).send(r.status === 200 ? { ...(r.value as object), ok: true } : r.value);
  }

  /** The chat's events as the app streams them, read from kesherd by looking again and again. No text deltas. */
  private events(request: FastifyRequest, reply: FastifyReply, chat: Conversation): FastifyReply {
    let after = Number((request.query as { after?: string }).after ?? 0) || 0;
    const sse = startSSE(request, reply);
    const [busy, quiet] = this.o.pollMs ?? [300, 1500];
    let told = "";
    let since = Date.now();
    let pinged = Date.now();
    void (async () => {
      while (!sse.closed.aborted && this.held) {
        const r = await this.ask("GET", `/api/turns/chats/${chat.id}?after=${after}`);
        if (r?.status !== 200) break;
        const view = r.value as { status: AgentSessionInfo["status"]; queued?: AgentSessionInfo["queued"]; queuePaused?: boolean; events: AgentEvent[] };
        for (const e of view.events) {
          sse.send(e);
          after = Math.max(after, e.seq);
        }
        const state = JSON.stringify([view.status, view.queued, view.queuePaused]);
        if (state !== told || view.events.length) {
          if (state !== told) since = Date.now();
          told = state;
          const info: AgentSessionInfo = {
            id: chat.id,
            status: view.status,
            statusSince: since,
            modelId: chat.modelId,
            mode: chat.mode,
            ...(chat.workspace ? { workspace: chat.workspace } : {}),
            pendingApprovals: [],
            pendingQuestions: [],
            canUndo: false,
            grants: [],
            queued: view.queued ?? [],
            ...(view.queuePaused ? { queuePaused: true } : {}),
            contextTokens: 0,
          };
          sse.send({ type: "info", ...info });
        }
        if (Date.now() - pinged >= 10_000) {
          pinged = Date.now();
          sse.send({ type: "ping" });
        }
        await new Promise((done) => setTimeout(done, view.status === "idle" ? quiet : busy));
      }
      // The page opens it again, and is answered by whoever has the turns then.
      sse.end();
    })();
    return reply;
  }

  /**
   * Adds the switch to the chat's routes. Call it before they are registered, after the server's own checks: it runs as
   * each route's last preHandler, so a request refused there never gets here.
   */
  install(app: FastifyInstance): void {
    // A kesherd that runs on in the background must not run chats with no app to check them.
    app.addHook("onClose", async () => void (await this.giveBack()));
    app.addHook("onRoute", (opts) => {
      if (!opts.url.startsWith(CHAT)) return;
      const hook = async (request: FastifyRequest, reply: FastifyReply) => this.handle(request, reply);
      const before = opts.preHandler;
      opts.preHandler = before ? [...(Array.isArray(before) ? before : [before]), hook] : [hook];
    });
  }
}
