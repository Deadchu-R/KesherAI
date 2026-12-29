/**
 * The task inbox's Batch API runner (r-20261205-236): in the autonomous (night) hours, research tasks that may wait go to
 * a provider's batch endpoint (about half price, answers within a day) instead of a normal run, and their answers are
 * collected later. Off unless Settings › Task inbox › "Night research through the Batch API" (`taskInbox.batchApi`) is
 * on: it spends API money and needs a paid key in the Anthropic or Gemini connection.
 *
 * - Which tasks: shared `planBatch` decides (not urgent, no tools, not sensitive, a batchable kind, a provider with a
 *   key; a cloud service, so at any hour). Here a candidate is a waiting research task that is not "only this executor"; a task
 *   whose text is sensitive (its stored mark, a security subject, or the privacy scan) is never sent.
 * - A task is written `waiting-batch`, under the queue file's lock, before it is sent, so two writers never send one
 *   task and nothing else starts it meanwhile. A send whose answer never came (a restart) goes back to waiting after
 *   {@link BATCH_SEND_GIVE_UP_MS}.
 * - A sent task is `waiting-batch`; the open batches (provider, batch id, task ids) live in the inbox's saved state, so
 *   collecting goes on after a restart.
 * - Collecting: each open batch is polled at most every {@link BATCH_POLL_MS}; an answer becomes the task's report, a
 *   failed item fails its task with the provider's reason. A batch past {@link BATCH_GIVE_UP_MS} is cancelled and its
 *   tasks go back to waiting.
 * - Cost: tokens answered through batches and the estimated saving against the normal price are kept as counters
 *   (`batchTokens`, `batchSavedUsd`) for the quota card and `kesher_quotas`.
 *
 * No network here: the providers come from the caller (packages/providers batch adapters with the connection's key).
 */
import { randomUUID } from "node:crypto";
import { anthropicBatch, geminiBatch, type BatchFetch, type BatchItemResult, type BatchProvider } from "@kesher/providers";
import { planBatch, touchesSecurity, type BatchCandidate, type InboxBatchView, type InboxTaskView } from "@kesher/shared";

/** How often an open batch is polled. */
export const BATCH_POLL_MS = 5 * 60_000;
/** After a failed submit, the next try waits this long. */
export const BATCH_RETRY_MS = 60 * 60_000;
/** A send with no batch id after this long was cut off: its tasks go back to waiting. */
export const BATCH_SEND_GIVE_UP_MS = 15 * 60_000;
/** A batch still open after this long is cancelled (providers end them at 24 h). */
export const BATCH_GIVE_UP_MS = 30 * 60 * 60_000;

/**
 * The model each provider's batch uses, and its normal price per million tokens (input, output) for the saving
 * estimate. UNVERIFIED: model ids and prices as known when this was written (docs/RESEARCH_LOG.md, 2026-12-20).
 */
export const BATCH_MODELS: Record<string, { model: string; inUsd: number; outUsd: number }> = {
  anthropic: { model: "claude-sonnet-4-5", inUsd: 3, outUsd: 15 },
  gemini: { model: "gemini-2.5-flash", inUsd: 0.3, outUsd: 2.5 },
};
/** The batch price as a share of the normal one. */
export const BATCH_PRICE_FACTOR = 0.5;

/** One batch sent and not collected yet. */
export interface OpenBatch {
  provider: string;
  /** The provider's batch id (Anthropic `msgbatch_…`, Gemini `batches/…`); a made-up one while `sending`. */
  id: string;
  /** Written before the send: the provider has not answered with its id yet. */
  sending?: boolean;
  /** The tasks in it, in the order they were sent (a Gemini answer without its key maps back by place). */
  taskIds: string[];
  model: string;
  at: number;
  polledAt?: number;
  /** Each task's state before it was sent (restored when it goes back to the queue). */
  was?: Record<string, "waiting" | "queued" | "deferred-quota">;
}

/** What the inbox saves for the runner (Saved.batch in inbox-runner.ts). */
export interface BatchSaved {
  open: OpenBatch[];
  batchTokens: number;
  batchSavedUsd: number;
  /** No submit before this (after a failed submit). */
  retryAt?: number;
  /** The last error (no key, no prompt). */
  lastError?: string;
}

/** What the runner needs from the inbox. */
export interface BatchRunnerDeps {
  /** Settings › Task inbox › batchApi. */
  enabled: () => boolean;
  /** The adapter for a provider when it has a key; undefined otherwise. */
  provider: (name: string) => BatchProvider | undefined;
  /** The inbox's live task list (changed in place). */
  tasks: () => InboxTaskView[];
  /** The saved state (created on first use). */
  saved: () => BatchSaved;
  /** The prompt a research task sends. */
  question: (t: InboxTaskView) => string;
  /** True when a text holds private content (the privacy scan). */
  leaks: (text: string) => boolean;
  /** Writes an answer as the task's report and ends it done. */
  finish: (t: InboxTaskView, text: string, model: string) => Promise<void>;
  /** Saves the inbox. */
  save: () => Promise<void>;
  /**
   * Runs `decide` on the newest queue under the queue file's lock and writes it; rejects when it cannot be written.
   */
  hold: (decide: () => void) => Promise<void>;
  notify?: (title: string, body: string) => void;
  now?: () => number;
}

/** Runs the batches of one inbox. */
export class BatchRunner {
  private busy = false;

  /** @param d - What it needs from the inbox. */
  constructor(private readonly d: BatchRunnerDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  /**
   * One pass: collect what is ready, then (setting on) send what may wait. Never throws.
   *
   * @returns Whether anything changed.
   */
  async tick(): Promise<boolean> {
    if (this.busy) return false;
    this.busy = true;
    try {
      const a = await this.collect();
      const b = this.d.enabled() ? await this.submit() : false;
      const c = this.reconcile();
      if (a || b || c) await this.d.save();
      return a || b || c;
    } catch (e) {
      this.d.saved().lastError = (e as Error).message.slice(0, 300);
      return false;
    } finally {
      this.busy = false;
    }
  }

  /** The numbers for the inbox state and the quota card. */
  view(): InboxBatchView {
    const s = this.d.saved();
    return { open: s.open.length, tasks: s.open.reduce((n, b) => n + b.taskIds.length, 0), batchTokens: s.batchTokens, batchSavedUsd: Math.round(s.batchSavedUsd * 10_000) / 10_000 };
  }

  /** The waiting research tasks as planner candidates, with the provider each would use. */
  private candidates(): { items: BatchCandidate[]; providers: string[] } {
    const have = Object.keys(BATCH_MODELS).filter((p) => !!this.d.provider(p));
    const items: BatchCandidate[] = [];
    for (const t of this.d.tasks()) {
      if (!MAY_BATCH.has(t.status) || (t.status === "queued" && t.runBy !== "opus") || t.kind !== "research" || t.onlyThis || t.handoff) continue;
      const preferred = t.runBy === "gemini" ? "gemini" : "anthropic";
      const provider = have.includes(preferred) ? preferred : (have[0] ?? preferred);
      const q = this.d.question(t);
      const sensitive = t.sensitivity?.level === "sensitive" || touchesSecurity(t) || this.d.leaks(q);
      items.push({ id: t.id, kind: "research", provider, urgent: t.priority === "high", sensitive, chars: q.length });
    }
    return { items, providers: have };
  }

  private async submit(): Promise<boolean> {
    const s = this.d.saved();
    if ((s.retryAt ?? 0) > this.now()) return false;
    const { items, providers } = this.candidates();
    if (!items.length || !providers.length) return false;
    const plan = planBatch(items, { providers, maxItems: 50 });
    let changed = false;
    for (const g of plan.groups) {
      const p = this.d.provider(g.provider);
      const m = BATCH_MODELS[g.provider];
      if (!p || !m) continue;
      const key = `sending-${randomUUID()}`;
      const was: NonNullable<OpenBatch["was"]> = {};
      const notes = new Map<string, string | undefined>();
      let tasks: InboxTaskView[] = [];
      /** Nothing was sent: the tasks are as before, and no batch holds them. */
      const undo = () => {
        for (const [id, note] of notes) {
          const t = this.d.tasks().find((k) => k.id === id);
          if (t?.status !== "waiting-batch") continue;
          t.status = was[id]!;
          if (note === undefined) delete t.note;
          else t.note = note;
        }
        const now = this.d.saved();
        now.open = now.open.filter((o) => o.id !== key);
      };
      try {
        await this.d.hold(() => {
          // Asked again on the newest queue: another writer may have started, changed or sent some of them.
          const still = new Set(this.candidates().items.filter((i) => !i.urgent && !i.sensitive && i.provider === g.provider).map((i) => i.id));
          tasks = g.ids.filter((id) => still.has(id)).map((id) => this.d.tasks().find((t) => t.id === id)!);
          if (!tasks.length) return;
          for (const t of tasks) {
            was[t.id] = t.status as "waiting" | "queued" | "deferred-quota";
            notes.set(t.id, t.note);
            Object.assign(t, { status: "waiting-batch" as const, note: `Waiting for the Batch API (${g.provider}, about half price); the answer comes within a day.` });
          }
          this.d.saved().open.push({ provider: g.provider, id: key, sending: true, taskIds: tasks.map((t) => t.id), model: m.model, at: this.now(), was });
        });
      } catch (e) {
        undo();
        this.d.saved().lastError = `Nothing sent, the queue could not be written: ${(e as Error).message}`.slice(0, 300);
        continue;
      }
      if (!tasks.length) continue;
      changed = true;
      try {
        const id = await p.submit(tasks.map((t) => ({ id: t.id, model: m.model, prompt: this.d.question(t), system: RESEARCH_SYSTEM })));
        const now = this.d.saved();
        const sent = now.open.find((o) => o.id === key);
        if (sent) {
          sent.id = id;
          sent.at = this.now();
          delete sent.sending;
          delete now.lastError;
          this.d.notify?.("⏳ Sent to the Batch API", `${tasks.length} research task${tasks.length === 1 ? "" : "s"} (${g.provider})`);
        } else {
          // Given up on meanwhile (a very slow send): the tasks are back in the queue, so nobody waits for this batch.
          await p.cancel(id).catch(() => undefined);
        }
      } catch (e) {
        undo();
        const now = this.d.saved();
        now.lastError = (e as Error).message.slice(0, 300);
        now.retryAt = this.now() + BATCH_RETRY_MS;
      }
      // Written at once: a restart must find the batch's id.
      await this.d.save();
    }
    return changed;
  }

  private async collect(): Promise<boolean> {
    const s = this.d.saved();
    let changed = false;
    for (const b of [...s.open]) {
      if (b.sending) {
        if (this.now() - b.at > BATCH_SEND_GIVE_UP_MS) {
          this.close(b, () => ({ back: true, note: "Its send to the Batch API was cut off; back in the queue." }));
          changed = true;
        }
        continue;
      }
      if (b.polledAt && this.now() - b.polledAt < BATCH_POLL_MS) continue;
      const p = this.d.provider(b.provider);
      b.polledAt = this.now();
      changed = true;
      if (!p) {
        s.lastError = `No key for ${b.provider}: its batch waits until the key is back.`;
        continue;
      }
      try {
        const r = await p.poll(b.id);
        if (r.state === "running") {
          if (this.now() - b.at > BATCH_GIVE_UP_MS) {
            await p.cancel(b.id).catch(() => undefined);
            this.close(b, () => ({ back: true, note: "The Batch API did not answer within a day; back in the queue." }));
          }
          continue;
        }
        if (r.state !== "ended") {
          const why = r.error ?? `the batch ${r.state}`;
          this.close(b, () => ({ fail: `Batch API (${b.provider}): ${why}` }));
          continue;
        }
        const byId = new Map<string, BatchItemResult>();
        for (const x of r.results ?? []) byId.set(/^#\d+$/.test(x.id) ? (b.taskIds[Number(x.id.slice(1))] ?? x.id) : x.id, x);
        const m = BATCH_MODELS[b.provider];
        for (const id of b.taskIds) {
          const x = byId.get(id);
          const t = this.d.tasks().find((k) => k.id === id);
          if (!t || t.status !== "waiting-batch") continue;
          if (x?.ok && x.text) {
            const tin = x.inputTokens ?? 0;
            const tout = x.outputTokens ?? 0;
            s.batchTokens += tin + tout;
            if (m) s.batchSavedUsd += ((tin * m.inUsd + tout * m.outUsd) / 1e6) * (1 - BATCH_PRICE_FACTOR);
            await this.d.finish(t, `${x.text}\n\n_(Answered through the ${b.provider} Batch API, without a web search.)_`, b.model);
          } else this.fail(t, `Batch API (${b.provider}): ${x?.error ?? "no answer for this task"}`);
        }
        s.open = s.open.filter((o) => o !== b);
      } catch (e) {
        // A network or provider error: try again at the next poll.
        s.lastError = (e as Error).message.slice(0, 300);
      }
    }
    return changed;
  }

  /** Ends an open batch: each of its tasks fails with a reason or goes back to waiting. */
  private close(b: OpenBatch, what: () => { fail?: string; back?: boolean; note?: string }): void {
    const s = this.d.saved();
    const w = what();
    for (const id of b.taskIds) {
      const t = this.d.tasks().find((k) => k.id === id);
      if (!t || t.status !== "waiting-batch") continue;
      if (w.fail) this.fail(t, w.fail);
      else Object.assign(t, { status: b.was?.[id] ?? "waiting", note: w.note ?? "" });
    }
    s.open = s.open.filter((o) => o !== b);
  }

  private fail(t: InboxTaskView, note: string): void {
    Object.assign(t, { status: "failed" as const, endedAt: this.now(), note: note.slice(0, 400) });
  }

  /** A task left `waiting-batch` without an open batch (a lost save) goes back to waiting. */
  private reconcile(): boolean {
    const held = new Set(this.d.saved().open.flatMap((b) => b.taskIds));
    let changed = false;
    for (const t of this.d.tasks()) {
      if (t.status === "waiting-batch" && !held.has(t.id)) {
        Object.assign(t, { status: "waiting" as const, note: "Its batch was lost; back in the queue." });
        changed = true;
      }
    }
    return changed;
  }
}

/** The states a research task may be sent from: waiting, queued for Claude's Opus, or put off by a quota. */
const MAY_BATCH = new Set<string>(["waiting", "queued", "deferred-quota"]);

/** The system prompt of a batched research task (no tools: one answer from what the model knows). */
export const RESEARCH_SYSTEM = "You write a research report in Markdown for a software project. You have no tools and no web access in this run: answer from what you know, say clearly what should be checked against current sources, and end with a short list of concrete next tasks.";

/**
 * A fresh saved state, or the stored one cleaned (an old or hand-edited file never breaks the runner).
 *
 * @param v - The stored value.
 * @returns The state.
 */
export function cleanBatchSaved(v: unknown): BatchSaved {
  const o = (v && typeof v === "object" ? v : {}) as Partial<BatchSaved>;
  const open = (Array.isArray(o.open) ? o.open : []).filter((b): b is OpenBatch => !!b && typeof b.provider === "string" && typeof b.id === "string" && Array.isArray(b.taskIds) && typeof b.at === "number");
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
  return { open, batchTokens: num(o.batchTokens), batchSavedUsd: num(o.batchSavedUsd), ...(typeof o.retryAt === "number" ? { retryAt: o.retryAt } : {}), ...(typeof o.lastError === "string" ? { lastError: o.lastError } : {}) };
}

/** A connection as the config keeps it (only what the batch adapters read). */
export interface BatchConnection {
  id: string;
  type: string;
  baseUrl?: string;
  apiKey?: string;
  /** Free-Tier Safe Mode (`options.freeTierSafeMode`): batch endpoints are paid-only, so no adapter. */
  options?: Record<string, unknown>;
}

/**
 * The batch adapter for a provider, from the user's connections: Anthropic (a connection of type "anthropic" on the
 * official API) and Gemini (the "gemini" connection on Google's API). The key is read from the connection at each
 * request, never copied. A connection that points elsewhere (a relay, a proxy) gets no adapter.
 *
 * @param connections - The config's connections (read each time).
 * @param fetch - The fetch (tests).
 * @returns The lookup: an adapter, or undefined when that provider has no usable key.
 */
export function batchProvidersFrom(connections: () => readonly BatchConnection[], fetch?: BatchFetch): (name: string) => BatchProvider | undefined {
  const host = (u: string | undefined) => {
    try {
      return u ? new URL(u).hostname : undefined;
    } catch {
      return "?";
    }
  };
  const find = (name: string) =>
    connections().find((c) => (name === "anthropic" ? c.type === "anthropic" && (!c.baseUrl || host(c.baseUrl) === "api.anthropic.com") : c.id === "gemini" && (!c.baseUrl || host(c.baseUrl) === "generativelanguage.googleapis.com")) && !!c.apiKey && c.options?.freeTierSafeMode !== true);
  const made: Record<string, BatchProvider> = {};
  return (name) => {
    const c = find(name);
    if (!c) return undefined;
    const key = () => find(name)?.apiKey;
    made[name] ??= name === "anthropic" ? anthropicBatch({ key, ...(fetch ? { fetch } : {}) }) : geminiBatch({ key, ...(fetch ? { fetch } : {}) });
    return made[name];
  };
}
