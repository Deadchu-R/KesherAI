/**
 * A fake `SessionHost` over HTTP for tests: the documented wire shapes (docs/KESHERD.md "3.7.4 part 1"), one chat
 * map, the items handed out once, and every request kept in `calls`.
 */
import type { AgentEvent, AgentMessage, Conversation } from "@kesher/shared";
import type { HostedQueued, HostItem } from "./kesherd-session-host.js";
import type { KesherdPortOptions } from "./kesherd-port.js";

interface FakeChat {
  record: Conversation;
  queue: HostedQueued[];
  paused: boolean;
  busy: boolean;
  open: boolean;
  n: number;
  items: HostItem[];
}

/** The fake host. */
export class FakeHost {
  readonly chats = new Map<string, FakeChat>();
  readonly calls: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
  /** Chats `open` answers 503 for. */
  readonly keep = new Set<string>();
  private clock = 0;

  /** How the app reaches it. */
  readonly options = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: "t" }, fetch: this.fetch });

  /** Puts a chat on the fake's disk. */
  put(record: Conversation): void {
    this.chats.set(record.id, { record: structuredClone(record), queue: [], paused: false, busy: false, open: false, n: 0, items: [] });
  }

  /** @returns The fake's chat; throws for one it does not have. */
  chat(id: string): FakeChat {
    const c = this.chats.get(id);
    if (!c) throw new Error(`no chat ${id}`);
    return c;
  }

  /** Queues an item for the app; it goes with the next command's answer or `next`. */
  item(id: string, item: Omit<HostItem, "n">): void {
    const c = this.chat(id);
    c.items.push({ n: ++c.n, ...item });
  }

  /** The commands sent to a chat, by name. */
  commands(id: string): string[] {
    return this.calls.filter((c) => c.path === `/v1/sessions/${id}/command`).map((c) => String(c.body.cmd));
  }

  /** The host restarts: nothing is open any more, and `n` starts again. */
  restart(): void {
    for (const c of this.chats.values()) Object.assign(c, { open: false, busy: false, n: 0, items: [], queue: [] });
  }

  private queueItem(id: string): void {
    const c = this.chat(id);
    this.item(id, { queue: { list: [...c.queue], paused: c.paused } });
  }

  private command(id: string, body: Record<string, unknown>): { status: number; body: unknown } {
    const c = this.chat(id);
    switch (body.cmd) {
      case "send": {
        const own = body.body as { text: string; steer?: boolean; web?: boolean };
        const text = (body.prepared as string | undefined) ?? own.text.trim();
        const options = { ...(own.web ? { web: true } : {}), ...((body.options as Record<string, unknown> | undefined) ?? {}) };
        if (c.busy) {
          c.queue.push({ id: `q${c.queue.length + 1}-${++this.clock}`, text, data: options, ...(own.steer ? { steer: true } : {}) });
          this.queueItem(id);
          return { status: 200, body: { queued: c.queue.length } };
        }
        c.busy = true;
        this.item(id, { run: { text, options } });
        return { status: 200, body: {} };
      }
      case "begin":
        c.busy = true;
        return { status: 200, body: {} };
      case "done": {
        c.busy = false;
        const next = c.paused ? undefined : c.queue.shift();
        if (next) {
          this.queueItem(id);
          c.busy = true;
          this.item(id, { run: { text: next.text, options: next.data as Record<string, unknown> } });
        }
        return { status: 200, body: {} };
      }
      case "stop":
        c.paused = c.queue.length > 0;
        this.item(id, { stop: {} });
        return { status: 200, body: {} };
      case "append": {
        const events = ((body.events as AgentEvent[] | undefined) ?? []).map((e) => ({ ...e, seq: c.record.events.length + 1, at: new Date(Date.UTC(2026, 0, 1, 0, 0, ++this.clock)).toISOString() }));
        // One at a time, so each gets its own number.
        events.forEach((e) => c.record.events.push(Object.assign(e, { seq: c.record.events.length + 1 })));
        c.record.messages.push(...((body.messages as AgentMessage[] | undefined) ?? []));
        return { status: 200, body: { events } };
      }
      case "replace":
        c.record.messages = body.messages as AgentMessage[];
        return { status: 200, body: {} };
      case "set":
        for (const k of (body.nulls as string[] | undefined) ?? []) (c.record as unknown as Record<string, unknown>)[k] = null;
        for (const [k, v] of Object.entries(body.members as Record<string, unknown>)) {
          if (v === null) delete (c.record as unknown as Record<string, unknown>)[k];
          else (c.record as unknown as Record<string, unknown>)[k] = v;
        }
        return { status: 200, body: {} };
      case "steer.take": {
        const messages = c.queue.filter((q) => q.steer);
        c.queue = c.queue.filter((q) => !q.steer);
        this.queueItem(id);
        return { status: 200, body: { messages } };
      }
      case "queue.remove": {
        const before = c.queue.length;
        c.queue = c.queue.filter((q) => q.id !== body.id);
        this.queueItem(id);
        return { status: before === c.queue.length ? 404 : 200, body: {} };
      }
      default:
        return { status: 200, body: {} };
    }
  }

  private readonly fetch: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const json = (status: number, v: unknown = {}) => new Response(JSON.stringify(v), { status });
    const [, id, rest] = /^\/v1\/sessions\/([^/]+)(?:\/(\w+))?$/.exec(path) ?? [];
    if (!id) return json(404);
    const c = this.chats.get(id);
    if (rest !== "next") this.calls.push({ method, path, body });
    if (method === "DELETE") {
      if (!c?.open) return json(404);
      c.open = false;
      c.n = 0;
      c.items = [];
      if (body.discard) this.chats.delete(id);
      return json(200);
    }
    if (!rest) {
      if (!c) return json(404);
      if (this.keep.has(id)) return json(503);
      c.open = true;
      return json(200, { record: c.record, queue: { list: c.queue, paused: c.paused }, busy: c.busy });
    }
    if (!c?.open) return json(404);
    if (rest === "command") {
      const answer = this.command(id, body);
      return json(200, { ...answer, items: c.items.splice(0) });
    }
    // `next` waits a little while there is nothing, as the host does.
    if (!c.items.length) await new Promise((done) => setTimeout(done, 5));
    return json(200, { items: c.items.splice(0) });
  };
}
