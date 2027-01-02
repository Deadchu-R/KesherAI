/**
 * Who runs a chat while kesherd holds the chat turns (`hosted-turns.ts`). One writer at a time, chat by chat:
 *
 * - kesherd's are the chats the person's messages were sent to it ({@link Handback.sent});
 * - every other chat is the app's, which runs it as always, under its own checks: a chat the switch does not send
 *   (hooks, a persona, a team, tool switches, the gate, Auto, an outside agent, a task or a goal), one the app is still
 *   working on, and the app's own turns (tasks, schedules, bots, guests, helpers, going on after a restart).
 * - Before the app writes a chat kesherd holds (a rename, delete, pin or model change, or a message it does not take),
 *   kesherd lets it go (`/release`), which it does only when the chat rests. The mode and web settings of a held chat
 *   change in kesherd.
 *
 * Messages that arrive while kesherd answers wait here, not in kesherd, so each is checked again when it goes.
 */
import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Conversation } from "@kesher/shared";

/** An answer of kesherd's. */
export type Answer = { status: number; value: unknown };

/** What the handback needs of the switch. */
export interface Engine {
  readonly holds: boolean;
  ask(method: "GET" | "POST", path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer | undefined>;
  /** What goes with a run of the chat for these words: the keys handed again, and the app's system prompt. */
  brief(chat: Conversation, said: string): Promise<{ system?: string }>;
  /** What the app does for a message of the person (the counts it starts again). */
  spoke(id: string): void;
  /** Why this chat is not sent to kesherd; else the chat. */
  takes(id: string): Promise<{ chat: Conversation } | { why: string }>;
  chat(id: string): Promise<Conversation | undefined>;
  /** What says to kesherd that the chat was checked now. */
  checked(chat: Conversation): Record<string, string>;
  /** Follows a run: hooks switched on stop it, and what waits goes when it rests. */
  watch(id: string): void;
  unwatch(id: string): void;
  /** kesherd no longer has the turns; true once that is so. */
  lost(): Promise<boolean>;
  /** The app's own send. */
  send?: (id: string, text: string, web: boolean) => Promise<unknown>;
  /** The app's "continue what a restart cut", with another sender. */
  resume?: (id: string, by: (text: string) => Promise<void>) => Promise<boolean>;
  /** The refusal the person reads. */
  away: string;
  awayHe: string;
}

interface Waiting {
  id: string;
  text: string;
  web?: boolean;
  /** The app's own turn: run by the app once the chat is back with it. */
  run?: () => Promise<unknown>;
}

interface Queue {
  list: Waiting[];
  paused: boolean;
}

const CHAT = "/api/conversations/:id";
const MOST_WAITING = 50;
/** What the app does itself once kesherd has let the chat go. */
const APPS = new Set(["/goal", "/compact", "/branch", "/runs/:run/undo", "/checkpoints/:cp/restore"]);
const STOP_FIRST = "Stop the agent first.";

/** The app's and kesherd's chats, side by side. */
export class Handback {
  /** The chats whose turns are kesherd's now. */
  readonly sent = new Set<string>();
  private readonly mine = new Set<string>();
  private readonly waiting = new Map<string, Queue>();
  private readonly draining = new Set<string>();
  private readonly streams = new Map<string, Set<ServerResponse>>();

  /** @param e - The switch. */
  constructor(private readonly e: Engine) {}

  /** Whether the app took this chat back: kesherd's events stream of it ends. */
  taken(id: string): boolean {
    return this.mine.has(id);
  }

  /** What waits here, as the page shows a queue. */
  queue(id: string): { list: Array<{ id: string; text: string }>; paused: boolean } {
    const q = this.waiting.get(id);
    return { list: (q?.list ?? []).map(({ id: qid, text }) => ({ id: qid, text })), paused: !!q?.paused && q.list.length > 0 };
  }

  /** An events stream the app itself answers: ended when the chat goes to kesherd, and the page opens it again. */
  track(id: string, reply: FastifyReply): void {
    const open = this.streams.get(id) ?? new Set<ServerResponse>();
    this.streams.set(id, open.add(reply.raw));
    reply.raw.on("close", () => open.delete(reply.raw));
  }

  /** Before a message goes to kesherd: its old copy is dropped, and the app's streams of the chat end. */
  async give(id: string): Promise<void> {
    if (!this.sent.has(id)) await this.release(id);
    this.mine.delete(id);
    for (const stream of this.streams.get(id) ?? []) stream.end();
    this.streams.delete(id);
  }

  /** kesherd lets the chat go. `busy`: it is answering; `gone`: kesherd did not say. */
  async release(id: string): Promise<"ok" | "busy" | "gone"> {
    const r = await this.e.ask("POST", `/api/turns/chats/${id}/release`, {});
    if (r?.status === 409) return "busy";
    if (r?.status !== 200) return "gone";
    this.sent.delete(id);
    this.e.unwatch(id);
    this.mine.add(id);
    return "ok";
  }

  /** Whether the chat is the app's by what it is, whatever the request: kesherd holds none of it, and would not. */
  async appOwns(id: string): Promise<boolean> {
    return !this.sent.has(id) && "why" in (await this.e.takes(id));
  }

  /**
   * One of the app's own turns is about to run.
   *
   * @returns True when it was put in line, to run once kesherd's answer is done; false to run it now.
   * @throws Error when kesherd holds the turns and does not answer.
   */
  async away(id: string, text: string, later: () => Promise<unknown>): Promise<boolean> {
    if (!this.waiting.get(id)?.list.length) {
      const let_ = await this.release(id);
      if (let_ === "ok") return false;
      // A chat kesherd was never sent has no run there: it is the app's to run, whatever kesherd answered.
      if (!this.sent.has(id)) {
        this.mine.add(id);
        return false;
      }
      if (let_ === "gone") {
        if (await this.e.lost()) return false;
        throw new Error(this.e.away);
      }
    }
    this.push(id, { text, run: later });
    return true;
  }

  private push(id: string, item: Omit<Waiting, "id">): number {
    const q = this.waiting.get(id) ?? { list: [], paused: false };
    this.waiting.set(id, q);
    q.list.push({ id: randomUUID(), ...item });
    q.paused = false;
    // The chat may have come to rest meanwhile: the watch sees it and sends.
    this.sent.add(id);
    this.e.watch(id);
    return q.list.length;
  }

  /** The chat rests: the next message in line goes. */
  async rested(id: string): Promise<void> {
    const q = this.waiting.get(id);
    if (!q || q.paused || !q.list.length || this.draining.has(id)) return;
    this.draining.add(id);
    try {
      const head = q.list[0]!;
      const now = await this.e.chat(id);
      if (head.run || now?.run || now?.goal) return await this.handOver(id);
      const taken = await this.e.takes(id);
      // No longer kesherd's to run: the app sends what waits, under its own checks.
      if ("why" in taken) return await this.handOver(id);
      await this.give(id);
      q.list.shift();
      const body = { text: head.text, ...(head.web ? { web: true } : {}), ...(await this.e.brief(taken.chat, head.text)) };
      const r = await this.e.ask("POST", `/api/turns/chats/${id}/messages`, body, this.e.checked(taken.chat));
      // No answer: it may have been taken, so it is not sent again.
      if (r && r.status !== 200) {
        q.list.unshift(head);
        q.paused = true;
        return;
      }
      this.sent.add(id);
      this.e.watch(id);
    } finally {
      this.draining.delete(id);
    }
  }

  /** Everything in line goes to the app, in its order. */
  async handOver(id: string): Promise<void> {
    // Not let go yet: looked at again.
    if (this.e.holds && (await this.release(id)) !== "ok") return this.e.watch(id);
    const items = this.waiting.get(id)?.list ?? [];
    this.waiting.delete(id);
    for (const item of items) {
      try {
        await (item.run ? item.run() : this.e.send?.(id, item.text, !!item.web));
      } catch (err) {
        console.warn(`[hosted-turns] a waiting message of ${id} was not sent: ${(err as Error).message}`);
      }
    }
  }

  /** The turns went back to the app: so does everything in line. */
  async returned(): Promise<void> {
    this.sent.clear();
    for (const id of [...this.waiting.keys()]) await this.handOver(id);
  }

  /** The app closes: what was typed is not run. */
  drop(): void {
    this.waiting.clear();
  }

  /** The person's waiting messages are removed; the app's own turns stay. */
  clear(id: string): number {
    const q = this.waiting.get(id);
    if (!q) return 0;
    const before = q.list.length;
    q.list = q.list.filter((x) => x.run);
    return before - q.list.length;
  }

  private stopped(id: string, after: unknown): void {
    const q = this.waiting.get(id);
    if (after === "clear") this.clear(id);
    if (!q) return;
    q.paused = after !== "next" && q.list.some((x) => !x.run);
    if (!q.paused && q.list.length) this.e.watch(id);
  }

  /**
   * Before the switch's own handling of a chat route.
   *
   * @returns `app`: the app's route answers; `done`: answered here; `next`: the switch goes on.
   */
  async before(request: FastifyRequest, reply: FastifyReply, route: string, id: string): Promise<"app" | "done" | "next"> {
    const path = route.slice(CHAT.length);
    if (request.method === "GET" || request.method === "HEAD") {
      if (path !== "/events") return "next";
      if (await this.appOwns(id)) {
        this.track(id, reply);
        return "app";
      }
      this.mine.delete(id);
      return "next";
    }
    if (await this.appOwns(id)) {
      await this.release(id);
      return "app";
    }
    const refuse = (why: string) => {
      void reply.code(409).send({ error: why, errorHe: this.e.awayHe });
      return "done" as const;
    };
    const body = (request.body ?? {}) as { text?: unknown; web?: unknown; voice?: unknown; after?: unknown; dismiss?: unknown; to?: unknown };
    const here = this.sent.has(id);
    // The app answers, once kesherd has let the chat go.
    const toApp = async (busy = STOP_FIRST) => {
      const let_ = await this.release(id);
      if (let_ === "busy") return refuse(busy);
      if (let_ === "gone" && here && !(await this.e.lost())) return refuse(this.e.away);
      return "app" as const;
    };

    if (path === "" && (request.method === "PATCH" || request.method === "DELETE")) {
      const keys = Object.keys((request.body ?? {}) as object);
      // The mode and web settings of a chat kesherd holds change there, also while a run goes.
      if (here && request.method === "PATCH" && keys.length && keys.every((k) => k === "mode" || k === "web")) return "next";
      const by = await toApp();
      if (by === "app" && request.method === "DELETE") {
        this.waiting.delete(id);
        await this.endCommands(id);
      }
      return by;
    }
    if (path === "/queue" || path.startsWith("/queue/")) {
      if (!here && !this.waiting.has(id)) return "app";
      return this.queueRoute(request, reply, path, id, body);
    }
    if (path === "/messages") {
      const text = typeof body.text === "string" ? body.text.trim() : "";
      // Behind an answer, or behind what already waits: checked when it goes, by whoever sends it.
      if (text && !body.voice && (this.waiting.get(id)?.list.length || (here && (await this.busy(id))))) {
        if ((this.waiting.get(id)?.list.length ?? 0) >= MOST_WAITING) return refuse("Too many messages are waiting.");
        this.e.spoke(id);
        void reply.send({ ok: true, queued: this.push(id, { text, ...(body.web === true ? { web: true } : {}) }) });
        return "done";
      }
      const taken = await this.e.takes(id);
      // What kesherd does not take (also a voice message) is the app's, so the person goes on writing.
      if (text && ("why" in taken || body.voice)) return toApp(`${"why" in taken ? taken.why : this.e.away} Wait for the answer to end, or stop it, then send again.`);
      await this.give(id);
      return "next";
    }
    if (path === "/stop") {
      if (here || this.waiting.has(id)) this.stopped(id, body.after);
      return "next";
    }
    if (path === "/regenerate" || path === "/retry") {
      const taken = await this.e.takes(id);
      if ("why" in taken) return toApp();
      await this.give(id);
      const said = [...(taken.chat.events ?? [])].reverse().find((x) => x.type === "user");
      // The run's events may take numbers already seen: its cards are looked at afresh.
      this.e.unwatch(id);
      const r = await this.e.ask("POST", `/api/turns/chats/${id}${path}`, await this.e.brief(taken.chat, said?.type === "user" ? said.text : ""), this.e.checked(taken.chat));
      if (!r) void reply.code(502).send({ error: "The new engine did not answer. Check the chat and try again." });
      else if (r.status === 503) return refuse(this.e.away);
      else {
        if (r.status === 200) {
          this.sent.add(id);
          this.e.watch(id);
        }
        void reply.code(r.status).send(r.status === 200 ? { ok: true } : r.value);
      }
      return "done";
    }
    if (path === "/resume" && body.dismiss !== true && this.e.resume) return "why" in (await this.e.takes(id)) ? toApp() : this.goOn(reply, id, refuse);
    if (path === "/undo" || path === "/resume" || APPS.has(path)) {
      const by = await toApp();
      if (by !== "app") return by;
      // The writes of the runs kesherd made are known to it alone.
      if (path === "/undo" && here && this.e.holds) {
        const chat = await this.e.chat(id);
        const r = chat ? await this.e.ask("POST", `/api/conversations/${id}/undo`, {}, this.e.checked(chat)) : undefined;
        if (r?.status === 200) {
          void reply.send(r.value);
          return "done";
        }
      }
      return "app";
    }
    return "next";
  }

  /** A deleted chat leaves no background command of it running in kesherd. */
  private async endCommands(id: string): Promise<void> {
    const r = await this.e.ask("GET", `/api/turns/chats/${id}/commands`);
    const { commands } = (r?.value ?? {}) as { commands?: Array<{ id: string; state: string }> };
    for (const c of commands ?? []) if (c.state === "running") await this.e.ask("POST", `/api/turns/chats/${id}/commands/${encodeURIComponent(c.id)}/stop`, {});
  }

  private async busy(id: string): Promise<boolean> {
    const r = await this.e.ask("GET", `/api/turns/chats/${id}?after=${Number.MAX_SAFE_INTEGER}`);
    const status = (r?.value as { status?: string } | undefined)?.status;
    return status === "running" || status === "waiting";
  }

  /** "Continue what was running", run by kesherd when it takes the chat. */
  private async goOn(reply: FastifyReply, id: string, refuse: (why: string) => "done"): Promise<"done"> {
    const taken = await this.e.takes(id);
    if ("why" in taken) return refuse(`${taken.why} ${this.e.away}`);
    try {
      const found = await this.e.resume!(id, async (text) => {
        await this.give(id);
        const r = await this.e.ask("POST", `/api/turns/chats/${id}/messages`, { text, ...(await this.e.brief(taken.chat, text)) }, this.e.checked(taken.chat));
        if (r?.status !== 200) throw new Error(this.e.away);
        this.sent.add(id);
        this.e.watch(id);
      });
      void (found ? reply.send({ ok: true }) : reply.code(404).send({ error: "Nothing to continue in this chat." }));
    } catch (err) {
      void reply.code(400).send({ error: (err as Error).message });
    }
    return "done";
  }

  private queueRoute(request: FastifyRequest, reply: FastifyReply, path: string, id: string, body: { text?: unknown; to?: unknown }): "done" {
    const q = this.waiting.get(id) ?? { list: [], paused: false };
    const qid = (request.params as { qid?: string }).qid;
    const at = q.list.findIndex((x) => x.id === qid);
    const ok = (more: object = {}) => void reply.send({ ok: true, ...more });
    const missing = () => void reply.code(404).send({ error: "Not in the queue" });
    const goOn = () => {
      q.paused = false;
      if (q.list.length) this.e.watch(id);
    };
    if (path === "/queue") void reply.send({ removed: this.clear(id) });
    else if (path === "/queue/resume") {
      goOn();
      ok();
    } else if (at < 0) missing();
    else if (path === "/queue/:qid/now") {
      q.list.unshift(...q.list.splice(at, 1));
      goOn();
      ok();
    } else if (path === "/queue/:qid/move") {
      if (typeof body.to !== "number" || !Number.isInteger(body.to)) void reply.code(400).send({ error: "Bad position" });
      else {
        const [item] = q.list.splice(at, 1);
        q.list.splice(Math.max(0, Math.min(body.to, q.list.length)), 0, item!);
        ok();
      }
    } else if (request.method === "DELETE") {
      q.list.splice(at, 1);
      ok();
    } else if (typeof body.text !== "string" || !body.text.trim()) void reply.code(400).send({ error: "Empty message" });
    // The app's own turn keeps its words.
    else if (q.list[at]!.run) missing();
    else {
      q.list[at]!.text = body.text.trim();
      ok();
    }
    return "done";
  }
}
