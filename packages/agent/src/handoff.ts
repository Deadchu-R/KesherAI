/**
 * Quota/429 orchestrator handoff (research r-20261219-49): when the lead provider runs out of quota, the next provider
 * is probed for the capabilities the run needs, the outgoing loop is cancelled (its AbortSignal fires and we wait for
 * it to stop), and the new lead resumes from the last saved checkpoint instead of starting over.
 */

/** What a provider must support to take over as lead. */
export interface LeadCapabilities {
  tools: boolean;
  streaming: boolean;
  /** Context window in tokens. */
  contextTokens: number;
}

/** One provider that can lead the run. */
export interface LeadCandidate<C> {
  id: string;
  /** Asks the provider what it can do; rejects or returns null when unreachable. */
  probe(signal: AbortSignal): Promise<LeadCapabilities | null>;
  /** Runs the loop from `checkpoint` (null = fresh start); must stop soon after `signal` aborts. Saves via `save`. */
  run(checkpoint: C | null, signal: AbortSignal, save: (c: C) => void): Promise<void>;
}

/** What the new lead has to be able to do. */
export interface LeadNeeds {
  tools?: boolean;
  streaming?: boolean;
  contextTokens?: number;
}

/** Thrown by a loop when the provider answered quota exhausted (HTTP 429 or a quota error). */
export class QuotaExhaustedError extends Error {
  /** @param message - What to show. */
  constructor(message = "quota exhausted") {
    super(message);
    this.name = "QuotaExhaustedError";
  }
}

/** True for a quota/429 failure. */
export function isQuotaError(err: unknown): boolean {
  if (err instanceof QuotaExhaustedError) return true;
  const e = err as { status?: number; statusCode?: number; message?: string } | null;
  if (!e || typeof e !== "object") return false;
  if (e.status === 429 || e.statusCode === 429) return true;
  return /\b429\b|quota|rate.?limit|resource.?exhausted/i.test(String(e.message ?? ""));
}

/** True when `caps` meets `needs`. */
export function meetsNeeds(caps: LeadCapabilities | null, needs: LeadNeeds): boolean {
  if (!caps) return false;
  if (needs.tools && !caps.tools) return false;
  if (needs.streaming && !caps.streaming) return false;
  return caps.contextTokens >= (needs.contextTokens ?? 0);
}

/** One step of the handoff, for showing and testing. */
export type HandoffEvent =
  | { type: "lead"; id: string; resumed: boolean }
  | { type: "quota"; id: string }
  | { type: "cancelled"; id: string }
  | { type: "skipped"; id: string; reason: "capabilities" | "unreachable" };

/** Options for {@link runWithHandoff}. */
export interface HandoffOptions<C> {
  candidates: LeadCandidate<C>[];
  needs?: LeadNeeds;
  /** A checkpoint to start from (null = fresh). */
  initial?: C | null;
  signal?: AbortSignal;
  /** Max ms to wait for the outgoing loop to stop (default 5000). */
  cancelWaitMs?: number;
  onEvent?: (e: HandoffEvent) => void;
}

/**
 * Probes a candidate and says whether it can take over as lead.
 *
 * @param cand - The provider to probe.
 * @param needs - What the run needs.
 * @param signal - Aborts the probe.
 * @returns The capabilities when it qualifies, otherwise why not.
 */
export async function probeLead<C>(cand: LeadCandidate<C>, needs: LeadNeeds, signal: AbortSignal): Promise<{ ok: true; caps: LeadCapabilities } | { ok: false; reason: "capabilities" | "unreachable" }> {
  let caps: LeadCapabilities | null;
  try {
    caps = await cand.probe(signal);
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (!caps) return { ok: false, reason: "unreachable" };
  return meetsNeeds(caps, needs) ? { ok: true, caps } : { ok: false, reason: "capabilities" };
}

/**
 * Cancels the outgoing loop after quota exhaustion: fires its signal and waits (bounded) for it to stop.
 *
 * @param ctl - The outgoing loop's abort controller.
 * @param running - The outgoing loop's promise.
 * @param waitMs - Max ms to wait for it to stop.
 */
export async function cancelOutgoing(ctl: AbortController, running: Promise<unknown>, waitMs: number): Promise<void> {
  ctl.abort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    running.catch(() => {}),
    new Promise<void>((r) => { timer = setTimeout(r, waitMs); }),
  ]);
  clearTimeout(timer);
}

/**
 * Runs the first candidate; on a quota error cancels it, probes the next candidates and resumes on the first that
 * qualifies, from the latest checkpoint. Other errors are rethrown. Returns the id of the lead that finished.
 */
export async function runWithHandoff<C>(opts: HandoffOptions<C>): Promise<{ lead: string; checkpoint: C | null }> {
  const emit = opts.onEvent ?? (() => {});
  const needs = opts.needs ?? {};
  let checkpoint: C | null = opts.initial ?? null;
  let resumed = checkpoint !== null;
  const queue = [...opts.candidates];
  while (queue.length > 0) {
    const cand = queue.shift()!;
    if (opts.signal?.aborted) throw new Error("aborted");
    const probed = await probeLead(cand, needs, opts.signal ?? new AbortController().signal);
    if (!probed.ok) {
      emit({ type: "skipped", id: cand.id, reason: probed.reason });
      continue;
    }
    const ctl = new AbortController();
    const onOuter = (): void => ctl.abort();
    opts.signal?.addEventListener("abort", onOuter, { once: true });
    emit({ type: "lead", id: cand.id, resumed });
    const running = cand.run(checkpoint, ctl.signal, (c) => { checkpoint = c; });
    try {
      await running;
      return { lead: cand.id, checkpoint };
    } catch (err) {
      if (!isQuotaError(err)) throw err;
      emit({ type: "quota", id: cand.id });
      await cancelOutgoing(ctl, running, opts.cancelWaitMs ?? 5000);
      emit({ type: "cancelled", id: cand.id });
      resumed = true;
    } finally {
      opts.signal?.removeEventListener("abort", onOuter);
    }
  }
  throw new QuotaExhaustedError("no provider left that can take over");
}
