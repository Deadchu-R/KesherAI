/**
 * The task inbox's line order, moved into kesherd (docs/KESHERD.md). With `kesherd.enabled` on and kesherd running, its
 * `POST /v1/line-order` orders the waiting tasks and keeps the line in its saved state. Only the ordering keys are sent,
 * never a task's text. Off (the default), not running, too old, too slow or an odd answer: the task inbox orders them
 * itself with {@link lineOrder} as before.
 */
import { isKesherdLineOrderSave, type LineInput } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";

/** How to reach kesherd, when the setting is on. */
export interface KesherdLineOptions {
  /** `kesherd.enabled`; off makes no request. */
  enabled: boolean;
  /** From kesherdTarget (kesherd started by hand). */
  target: KesherdTarget;
  /** The desktop app's own kesherd; used first when it runs. */
  link?: KesherdLink;
  /** fetch (a fake in tests). */
  fetch?: typeof fetch;
  /** How long to wait for kesherd (default 1.5 s: the list waits for this). */
  timeoutMs?: number;
}

/** kesherd's limits for one line (line_order.rs). */
const MAX_TASKS = 5000;
const MAX_BODY = 1024 * 1024;

/**
 * The waiting tasks' ids in line order, from kesherd.
 *
 * @param tasks - The waiting tasks, in the queue file's order (as {@link lineOrder} takes them).
 * @param o - Whether and where kesherd runs.
 * @returns undefined when kesherd cannot answer, or answered other tasks than these.
 */
export async function askKesherdLineOrder(tasks: readonly LineInput[], o: KesherdLineOptions): Promise<string[] | undefined> {
  if (!o.enabled) return undefined;
  try {
    const ids = new Set(tasks.map((t) => t.id));
    if (!tasks.length || tasks.length > MAX_TASKS || ids.size !== tasks.length || ids.has("")) return undefined;
    const body = JSON.stringify({ tasks });
    if (Buffer.byteLength(body) > MAX_BODY) return undefined;
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const r = await (o.fetch ?? fetch)(`${target.url}/v1/line-order`, { method: "POST", headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" }, body, signal: AbortSignal.timeout(o.timeoutMs ?? 1500) });
    if (!r.ok) {
      await r.body?.cancel();
      return undefined;
    }
    const answer: unknown = await r.json();
    if (!isKesherdLineOrderSave(answer) || answer.order.length !== ids.size) return undefined;
    const order = answer.order.map((x) => x.id);
    return new Set(order).size === order.length && order.every((id) => ids.has(id)) ? order : undefined;
  } catch {
    return undefined;
  }
}
