/**
 * The app's switch of the chat turns group (CP9): while kesherd holds `turns.owner`, a plain chat's message, Stop, live
 * events, cards and questions are kesherd's (`/api/turns/chats`), and the app runs no turn. Every other change
 * of a chat is refused then, as the app must not make it in kesherd's place. The app takes the turns only when the
 * group is ready (rust-groups/turns.ts), which it is not, and gives them back as soon as the settings say so.
 *
 * kesherd runs no plugin hook, task write guard or call gate: a chat any of them applies to is not sent there, a run is
 * stopped when a hook is switched on while it goes, and no message waits in a queue there (it would not be checked again).
 * Stop is always passed on, whatever the chat became since its message.
 *
 * A change, a command or a web request runs in kesherd only after a card, or after a pass: the chat's mode or a saved
 * rule lets it through and the app, asked while it watches the run, made the checks of a message again for that call.
 * A yes to a card and an answer to a question go only after those checks too; a no always goes. "Always" and grants are
 * answered with the rules to keep, which the app saves: the settings file is its own. The chat's mode and web settings
 * change in kesherd, also while a run goes, and its background commands are listed, read and stopped there.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { AgentEvent, AgentSessionInfo, Conversation } from "@kesher/shared";
import type { KesherConfig } from "./config.js";
import type { Kept } from "./hosted-rules.js";
import { keepTurnsWithApp } from "./kesherd-chat-engine.js";
import { isLoopbackUrl, kesherdTarget, pickKesherd, type KesherdLink } from "./kesherd-probe.js";
import { isLocalRequest } from "./request-origin.js";
import { startSSE } from "./sse.js";

/** What the switch needs of the app. */
export interface HostedTurnsDeps {
  config: Pick<KesherConfig, "kesherd" | "numberMatchAsk" | "blockHighRiskPhone">;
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
  /** Whether the chat gate runs for a chat with this setting. */
  gateOn?: (chatGate: boolean) => boolean;
  /** What the app's message route does for a message of the person (the counts it starts again). */
  spoke?: (id: string) => void;
  /** Takes the picture a Game Helper key left for the chat's next message; empty when there is none. */
  gameShot?: (id: string) => string;
  /** Saves the rules a card's "Always" or grant keeps. Without it such an answer is not taken. */
  keep?: (keep: Kept[]) => Promise<void>;
  /** The chat's web settings as the app's PATCH route saves them. Without it they are not changed here. */
  cleanWeb?: (web: unknown) => unknown;
  /** fetch (tests). */
  fetch?: typeof fetch;
  /** The wait between two looks at a running and at a resting chat (tests). */
  pollMs?: [number, number];
}

const OWNER = "/api/turns/owner";
const CHAT = "/api/conversations/:id";
/** The app's own statement to kesherd of what it checked (`port/turn_chats.rs`). */
const CLEAR = "hooks,guard,gate";
const COMMANDS = `${CHAT}/commands`;

/** A card or question id, as kesherd names them. */
const ID = /^[\w-]{1,100}$/;

/** The refusal of what only the app does, while kesherd has the turns. */
export const TURNS_AWAY = "The new engine holds the chat turns, and it does not do this yet. Turn it off for chats to go on.";

const TURNS_AWAY_HE = "המנוע החדש מחזיק את תורות הצ'אט ועדיין לא עושה את זה. כדי להמשיך, כבו אותו עבור צ'אטים.";

type Answer = { status: number; value: unknown };

/** What says to kesherd that this chat was checked now, and names its folder. */
function checkedFor(chat: Conversation): Record<string, string> {
  return { "x-kesher-clear": CLEAR, "x-kesher-pass": "1", ...(chat.workspace ? { "x-kesher-folder": chat.workspace } : {}) };
}

/** The members of `body` named in `keys` that it has. */
function only(body: object, keys: string[]): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([k, v]) => keys.includes(k) && v !== undefined));
}

/** The app's side of the group. */
export class HostedTurns {
  private held = false;
  private started: Promise<void> = Promise.resolve();
  /** The chats given a message since the turns were taken: their events are kesherd's. */
  private readonly sent = new Set<string>();
  private readonly watching = new Map<string, symbol>();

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
        // A lock left by an app that ended without giving it back: what still runs was checked by that app, so it stops.
        if ((await this.owner()) === "kesherd") await this.owner("app");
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
    // The mark of a task's run: its limits live in the app's memory, and a restart does not leave them to be seen.
    if (chat.run) return { why: "This chat has a task's limits." };
    if (chat.goal) return { why: "This chat has a goal, which the new engine would go on with unchecked." };
    if (chat.auto || this.o.gateOn?.(!!chat.gate)) return { why: "This chat uses Auto or the gate." };
    return { chat };
  }

  /** Before the route's handler: answers what is kesherd's. */
  private async handle(request: FastifyRequest, reply: FastifyReply): Promise<unknown> {
    await this.started;
    if (!this.held) return;
    if (!this.chosen() && (await this.giveBack())) return;
    const route = request.routeOptions?.url ?? "";
    const id = (request.params as { id?: string }).id ?? "";
    const plain = ID.test(id);
    const refuse = (why: string) => reply.code(409).send({ error: why, errorHe: TURNS_AWAY_HE });
    if (request.method === "GET" || request.method === "HEAD") {
      if (route === `${CHAT}/approvals/:requestId/match` && plain && this.sent.has(id)) return this.numbers(request, reply, id);
      if (route.startsWith(COMMANDS) && plain && this.sent.has(id)) return this.commands(request, reply, id);
      // A read is the app's, from the file: its own copy of the chat is dropped first.
      if (route !== `${CHAT}/events`) return void (plain && this.o.leave(id));
      if (!plain) return;
      // A chat that was sent stays kesherd's to tell of, also when it would not be sent again.
      const known = this.sent.has(id) ? await this.o.chat(id) : undefined;
      if (known) return this.events(request, reply, known);
      const taken = await this.takes(id);
      return "chat" in taken ? this.events(request, reply, taken.chat) : undefined;
    }
    if (request.method === "PATCH" && plain && route === CHAT) return this.settings(request, reply, id);
    if (request.method === "POST" && plain && route === `${COMMANDS}/:cid/stop`) return this.commands(request, reply, id);
    const act = route === `${CHAT}/messages` ? "messages" : route === `${CHAT}/stop` ? "stop" : undefined;
    if (request.method === "POST" && plain && (route === `${CHAT}/approvals/:requestId` || route === `${CHAT}/answers/:questionId`)) return this.card(request, reply, id);
    if (!act || request.method !== "POST" || !plain) return refuse(TURNS_AWAY);
    // Stop asks nothing of the chat: a run must stay stoppable whatever became of it since its message.
    const taken = act === "messages" ? await this.takes(id) : undefined;
    if (taken && "why" in taken) return refuse(`${taken.why} ${TURNS_AWAY}`);
    const body = (request.body ?? {}) as { text?: unknown; web?: unknown; steer?: unknown; voice?: unknown; after?: unknown };
    if (act === "messages" && (typeof body.text !== "string" || !body.text.trim())) return reply.code(400).send({ error: "Empty message" });
    if (act === "messages" && body.voice) return refuse(TURNS_AWAY);
    if (taken && this.o.gameShot?.(id)) return refuse(`The new engine does not take the picture of the game: send again to ask without it. ${TURNS_AWAY}`);
    const sent = act === "messages" ? { text: (body.text as string).trim(), ...(body.web === true ? { web: true } : {}) } : body.after === "next" || body.after === "clear" ? { after: body.after } : {};
    const headers: Record<string, string> = taken ? checkedFor(taken.chat) : {};
    if (taken) this.o.spoke?.(id);
    const r = await this.ask("POST", `/api/turns/chats/${id}/${act}`, sent, headers);
    if (taken && (!r || r.status === 200)) {
      this.sent.add(id);
      this.watch(id);
    }
    // No answer: it may have been taken, and the app must not run it too.
    if (!r) return reply.code(502).send({ error: "The new engine did not answer, so it is not known whether the message was taken. Check and try again." });
    return this.answered(reply, r);
  }

  /** kesherd's answer as the app's; nothing when it declined because it no longer has the turns: the app answers then. */
  private async answered(reply: FastifyReply, r: Answer): Promise<unknown> {
    if (r.status === 503) {
      // Declined: when kesherd no longer has the turns (it was restarted), the app answers.
      if ((await this.owner()) !== "app") return reply.code(409).send({ error: TURNS_AWAY, errorHe: TURNS_AWAY_HE });
      this.held = false;
      return;
    }
    return reply.code(r.status).send(r.status === 200 ? { ...(r.value as object), ok: true } : r.value);
  }

  /** The answer to a card or a question. A yes and an answer let the run go on, so the chat is checked again. */
  private async card(request: FastifyRequest, reply: FastifyReply, id: string): Promise<unknown> {
    const params = request.params as { requestId?: string; questionId?: string };
    const card = params.requestId ?? params.questionId ?? "";
    const refuse = (why: string) => reply.code(409).send({ error: why, errorHe: TURNS_AWAY_HE });
    if (!ID.test(card)) return refuse(TURNS_AWAY);
    const body = (request.body ?? {}) as { decision?: unknown; match?: unknown; feedback?: unknown; grant?: unknown; scope?: unknown; minutes?: unknown; command?: unknown; edit?: unknown; text?: unknown };
    const approval = params.requestId !== undefined;
    const decision = body.decision;
    if (approval && decision !== "allow" && decision !== "always" && decision !== "deny") return reply.code(400).send({ error: "decision must be allow, always or deny" });
    // Only a browser or computer step can be edited, and none of those runs in the new engine.
    if (approval && body.edit !== undefined) return reply.code(400).send({ error: "This action cannot be edited." });
    const keeps = approval && decision !== "deny" && (decision === "always" || body.grant !== undefined);
    if (keeps && !this.o.keep) return refuse("The new engine takes only Allow or Deny for this one time.");
    const taken = !approval || decision !== "deny" ? await this.takes(id) : undefined;
    if (taken && "why" in taken) return refuse(`${taken.why} ${TURNS_AWAY}`);
    const sent = approval
      ? {
          decision,
          ...(keeps ? only(body, ["grant", "scope", "minutes", "command"]) : {}),
          ...(typeof body.match === "string" ? { match: body.match } : {}),
          ...(typeof body.feedback === "string" ? { feedback: body.feedback } : {}),
          local: isLocalRequest(request),
          facts: { numberMatch: this.o.config.numberMatchAsk, blockHighRiskPhone: this.o.config.blockHighRiskPhone },
        }
      : { text: typeof body.text === "string" ? body.text : "" };
    const r = await this.ask("POST", `/api/turns/chats/${id}/${approval ? "approvals" : "answers"}/${card}`, sent, taken ? checkedFor(taken.chat) : {});
    if (!r) return reply.code(502).send({ error: "The new engine did not answer. Check the card and try again." });
    this.watchOn(id, r);
    const { keep, ...value } = (r.value ?? {}) as { keep?: Kept[] };
    if (r.status === 200 && keep?.length && keeps) await this.o.keep!(keep);
    return this.answered(reply, { status: r.status, value });
  }

  /** A card taken lets the run go on: watched again. */
  private watchOn(id: string, r: Answer): void {
    if (r.status !== 200) return;
    this.sent.add(id);
    this.watch(id);
  }

  /** PATCH of the mode or the web settings, which kesherd writes; a run that goes reads them at its next call. */
  private async settings(request: FastifyRequest, reply: FastifyReply, id: string): Promise<unknown> {
    const refuse = (why: string) => reply.code(409).send({ error: why, errorHe: TURNS_AWAY_HE });
    const body = (request.body ?? {}) as Record<string, unknown>;
    const keys = Object.keys(body);
    if (!keys.length || keys.some((k) => k !== "mode" && !(k === "web" && this.o.cleanWeb))) return refuse(TURNS_AWAY);
    const mode = body["mode"];
    if (mode !== undefined && mode !== "plan" && mode !== "ask" && mode !== "auto-edit" && mode !== "auto") return reply.code(400).send({ error: "Unknown mode" });
    // A mode that lets more run without a card is a yes: the chat is checked as for one.
    const taken = mode === "auto" || mode === "auto-edit" ? await this.takes(id) : undefined;
    if (taken && "why" in taken) return refuse(`${taken.why} ${TURNS_AWAY}`);
    const kept = this.o.leave(id);
    if (kept) return refuse(`${kept} ${TURNS_AWAY}`);
    const sent = { ...(mode !== undefined ? { mode } : {}), ...("web" in body ? { web: this.o.cleanWeb!(body["web"]) ?? null } : {}) };
    const r = await this.ask("POST", `/api/turns/chats/${id}/settings`, sent, taken ? checkedFor(taken.chat) : {});
    if (!r) return reply.code(502).send({ error: "The new engine did not answer. Try again." });
    if (r.status !== 200) return this.answered(reply, r);
    const chat = await this.o.chat(id);
    if (!chat) return reply.code(404).send({ error: "Conversation not found" });
    const { messages: _m, events: _e, ...summary } = chat;
    return reply.send(summary);
  }

  /** The chat's background commands in kesherd: the list, one's output, and Stop of one. */
  private async commands(request: FastifyRequest, reply: FastifyReply, id: string): Promise<unknown> {
    const cid = (request.params as { cid?: string }).cid;
    const route = request.routeOptions?.url ?? "";
    if (cid !== undefined && !ID.test(cid)) return reply.code(404).send({ error: "No such command" });
    const tail = Number((request.query as { tail?: string }).tail);
    const path = `/api/turns/chats/${id}/commands${cid === undefined ? "" : `/${cid}/${route.endsWith("/stop") ? "stop" : "output"}`}`;
    const r = await this.ask(request.method === "POST" ? "POST" : "GET", Number.isFinite(tail) ? `${path}?tail=${tail}` : path, request.method === "POST" ? {} : undefined);
    return r ? reply.code(r.status).send(r.value) : reply.code(502).send({ error: "The new engine did not answer. Try again." });
  }

  /** Makes the checks of a message again for one call that waits for a pass, and says what they found. */
  private async pass(id: string, pass: string): Promise<void> {
    const taken = await this.takes(id);
    const ok = "chat" in taken;
    await this.ask("POST", `/api/turns/chats/${id}/passes/${pass}`, { ok }, ok ? checkedFor(taken.chat) : {});
  }

  /** Gives a resting chat a turn for a background command that ended, checked as a message is. */
  private async wake(id: string): Promise<void> {
    const taken = await this.takes(id);
    if ("chat" in taken) await this.ask("POST", `/api/turns/chats/${id}/wake`, {}, checkedFor(taken.chat));
  }

  /** The numbers of a high-risk ask; the code itself only to this computer. */
  private async numbers(request: FastifyRequest, reply: FastifyReply, id: string): Promise<unknown> {
    const card = (request.params as { requestId?: string }).requestId ?? "";
    if (!ID.test(card)) return reply.code(409).send({ error: TURNS_AWAY, errorHe: TURNS_AWAY_HE });
    const query = `local=${isLocalRequest(request) ? 1 : 0}&numberMatch=${this.o.config.numberMatchAsk}&blockHighRiskPhone=${this.o.config.blockHighRiskPhone}`;
    const r = await this.ask("GET", `/api/turns/chats/${id}/approvals/${card}/match?${query}`);
    return r ? reply.code(r.status).send(r.value) : reply.code(502).send({ error: "The new engine did not answer. Try again." });
  }

  /**
   * While the run of a sent message goes: answers the calls that wait for a pass, and stops the run when a plugin's
   * hooks are switched on, as kesherd runs none. While a background command of the chat runs: wakes it when it ends.
   */
  private watch(id: string): void {
    const mine = Symbol(id);
    this.watching.set(id, mine);
    const [busy, quiet] = this.o.pollMs ?? [300, 1500];
    let wait = busy;
    void (async () => {
      while (this.held && this.watching.get(id) === mine) {
        await new Promise((done) => setTimeout(done, wait));
        if (this.o.hookCount()) {
          const stopped = await this.ask("POST", `/api/turns/chats/${id}/stop`, { after: "clear" });
          if (stopped) return;
          continue;
        }
        // Only the state is wanted: no event is after this one.
        const r = await this.ask("GET", `/api/turns/chats/${id}?after=${Number.MAX_SAFE_INTEGER}`);
        const view = (r?.value ?? {}) as { status?: string; pendingPasses?: string[]; commandsRunning?: boolean; commandsEnded?: boolean };
        for (const pass of view.pendingPasses ?? []) if (ID.test(pass)) await this.pass(id, pass);
        const active = view.status === "running" || view.status === "waiting";
        wait = active ? busy : quiet;
        if (r && (r.status !== 200 || (!active && !view.commandsRunning && !view.commandsEnded))) return;
        if (!active && view.commandsEnded) await this.wake(id);
      }
    })();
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
        const view = r.value as { status: AgentSessionInfo["status"]; queued?: AgentSessionInfo["queued"]; queuePaused?: boolean; events: AgentEvent[]; pendingApprovals?: string[]; pendingQuestions?: string[] };
        for (const e of view.events) {
          sse.send(e);
          after = Math.max(after, e.seq);
        }
        const state = JSON.stringify([view.status, view.queued, view.queuePaused, view.pendingApprovals, view.pendingQuestions]);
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
            pendingApprovals: view.pendingApprovals ?? [],
            pendingQuestions: view.pendingQuestions ?? [],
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
