/**
 * Only the changed tasks in `GET /api/task-inbox` (2026-12-06, loop blocker 1): the page, the lead panel and the
 * phone poll the list every few seconds, and with 300 tasks each answer was the whole list even when one task moved.
 *
 * Every answer carries `rev`, a tag of the state. A poll that sends `?since=<rev>` gets only the tasks whose light form
 * changed since that state, plus `delta.order` (the task ids in list order) when the list's order or membership changed;
 * the rest of the state (counts, quotas, relay...) is small and always sent whole. The server remembers the last few
 * states (task id -> hash), so several devices at different states are served; an unknown `since` gets the whole list.
 * The client side is apps/web/src/inbox-delta.ts.
 */
import { createHash } from "node:crypto";

/** One remembered state: its tag, each task's hash and the list order. */
interface Snapshot {
  rev: string;
  hashes: Map<string, string>;
  order: string[];
}

/** The answer to one poll. */
export interface InboxAnswer {
  /** The JSON to send. */
  body: string;
  /** The state's tag (also in the body as `rev`). */
  rev: string;
  /** Whether the body holds only the changed tasks. */
  delta: boolean;
}

/** A short hash of a string (sha1, base64url, 22 characters). */
function shortHash(s: string): string {
  return createHash("sha1").update(s).digest("base64url").slice(0, 22);
}

/**
 * Adds already-serialized fields to a serialized object.
 *
 * @param objJson - `JSON.stringify` of a plain object.
 * @param fields - `"key":value` pairs joined by commas.
 */
function withFields(objJson: string, fields: string): string {
  return objJson === "{}" ? `{${fields}}` : `${objJson.slice(0, -1)},${fields}}`;
}

/** Remembers the last task-inbox states and builds whole or changed-only answers. One instance per server. */
export class InboxDeltas {
  private ring: Snapshot[] = [];

  /** @param keep - How many states to remember (each is only ids and hashes). */
  constructor(private readonly keep = 16) {}

  /**
   * The answer for a poll.
   *
   * @param rest - The state without its tasks (counts included); must not hold `tasks`, `rev` or `delta`.
   * @param tasks - The tasks as the list sends them (light), in list order.
   * @param since - The `rev` the client already has, if any.
   * @returns The body, its tag and whether it is a delta.
   */
  answer(rest: Record<string, unknown>, tasks: ReadonlyArray<{ id: string }>, since?: string): InboxAnswer {
    const jsons = tasks.map((t) => JSON.stringify(t));
    const order = tasks.map((t) => t.id);
    const hashes = new Map<string, string>();
    jsons.forEach((j, i) => hashes.set(order[i]!, shortHash(j)));
    const restJson = JSON.stringify(rest);
    const rev = shortHash(`${restJson}\n${order.map((id) => `${id}:${hashes.get(id)}`).join(",")}`);
    const old = since ? this.ring.find((s) => s.rev === since) : undefined;
    this.remember({ rev, hashes, order });
    if (!old) return { body: withFields(restJson, `"tasks":[${jsons.join(",")}],"rev":${JSON.stringify(rev)}`), rev, delta: false };
    const changed = jsons.filter((_, i) => old.hashes.get(order[i]!) !== hashes.get(order[i]!));
    const sameOrder = old.order.length === order.length && old.order.every((id, i) => id === order[i]);
    const delta = JSON.stringify(sameOrder ? { since } : { since, order });
    return { body: withFields(restJson, `"tasks":[${changed.join(",")}],"rev":${JSON.stringify(rev)},"delta":${delta}`), rev, delta: true };
  }

  /** Keeps a state (once), dropping the oldest past `keep`. */
  private remember(s: Snapshot): void {
    if (this.ring.some((x) => x.rev === s.rev)) return;
    this.ring.push(s);
    if (this.ring.length > this.keep) this.ring.shift();
  }
}
