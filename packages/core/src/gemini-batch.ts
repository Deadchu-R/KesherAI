/**
 * The PC's side of "Copy many for Gemini" (Roee, 5.12; shared gemini-batch.ts): lists everything a Gemini chat could take
 * (design tasks, research normal and deep, Gemini code tasks), builds the batch prompt in copies for one selection that
 * may mix kinds, and remembers which items were already copied ("asked") so "only the waiting" skips them. The prompts are
 * the ones the single-task paths build (design-queue.ts, the reader's research prompts, chat-code.ts); a kind that has no
 * source on this PC is simply absent. Everything is privacy-scanned with the outbox's scan.
 *
 * ONE state model for every kind: waiting → sent ("in progress at Gemini", since a time) → done (hidden) or returned to
 * waiting. A sent item holds a slot until its answer is seen (a proposal for the design, the task done for code, the report
 * saved for research; {@link GeminiBatches} `settled`), the owner marks it done or returns it, or `GEMINI_BATCH.inFlightHours`
 * pass. Leaving its source is NOT enough (6.12: a research Gemini scheduled, a code queue at today's cap or a source that
 * failed once used to drop the mark and free the slot while Gemini was still working). The marks and the owner's limits are
 * one small JSON file; research is also marked sent in the reader (so the Research tab agrees). At most `maxInFlight` items
 * may be in progress at once.
 *
 * The handshake (6.12, shared gemini-batch-claim.ts): a clipboard copy marks its items "sent, unconfirmed"; Gemini claims the
 * ones it takes ({@link GeminiBatches.claim}) and says when they are delivered ({@link GeminiBatches.finish}). An unclaimed
 * copy is offered again after `BATCH_CLAIM.unconfirmedMinutes` (no slot held), so two chats never take the same task.
 */
import { BATCH_ID, BATCH_KEY, DEEP_STEP2_RULE, batchKey, buildGeminiBatches, geminiGemInstructions, textFingerprint, cleanBatchLimits, GEMINI_BATCH, GEMINI_BATCH_LIMITS, type GeminiBatchLimits, categoryOf, codeBatchEnding, codeRules, designBatchEnding, designRules, REVISION_CATEGORY, selectBatchRows, batchLabel, type BatchKind, type BatchSelection, type GeminiBatchCopy, type GeminiBatchItem, type GeminiBatchKindText, type GeminiBatchRow, type AgentPromptItem } from "@kesher/shared";
import { BATCH_REMOTE, connectorPrompt, DEFAULT_BATCH_MODE, docParts, isSecurityItem, linkPrompt, parseBatchMode, type BatchGetArgs, type BatchMode } from "@kesher/shared";
import { BATCH_DEFAULT_PROVIDER, batchClaimPhase, type BatchClaimArgs, type BatchClaimResult, type BatchDoneResult } from "@kesher/shared";
import { buildDesignQueue, REVISION_PREFIX, type DesignQueueInput } from "./design-queue.js";
import { submitEnding } from "./research-deep.js";
import { randomBytes } from "node:crypto";

/** The most items of one kind a list holds. */
export const GEMINI_BATCH_LIST_MAX = 60;

/** The research prompts the reader offers (gemini-reader.ts `batchSource`). */
export interface BatchResearchSource {
  /** Not-sent and sent research (an answered one is gone); `sentAt` is when a sent one was marked (ms). */
  items: Array<{ id: number; title: string; category: string; deep: boolean; prompt: string; sentAt?: number }>;
  context: string;
  rule: string;
}

/** Where the items come from and where the asked marks live. */
export interface GeminiBatchDeps {
  /** The tasks, proposals and boards the design queue reads (the inbox, the design store, boards.json). */
  source: () => Promise<Pick<DesignQueueInput, "tasks" | "proposals" | "boards">>;
  /** The research prompts not sent yet (normal and deep); absent: no research here. */
  research?: () => Promise<BatchResearchSource>;
  /** Marks research prompts as sent. */
  markResearch?: (ids: number[]) => Promise<number>;
  /** Puts research prompts back to waiting (clears the sent mark). */
  unmarkResearch?: (ids: number[]) => Promise<number>;
  /** Of these research prompts, the ones answered (report saved) or gone; absent: a sent research waits for the time limit. */
  researchDone?: (ids: number[]) => Promise<number[]>;
  /** The Gemini code queue (chat-code.ts); absent or empty: no code here. */
  code?: () => Promise<{ codes: AgentPromptItem[] }>;
  /** True when a text holds something private (the outbox privacy scan). */
  leaks: (text: string) => boolean;
  /** The saved state: the marks and the limits. */
  load: () => Promise<GeminiBatchSaved>;
  save: (state: GeminiBatchSaved) => Promise<void>;
  now?: () => number;
  /**
   * How long (ms) the slow sources (the inbox, the proposals, the boards and the Gemini code queue, which runs git) are
   * reused, so the build, the "sent" mark and the list that follow one press read them once (6.12: a copy of designs took
   * many seconds). Research is always read fresh (its sent marks change with every copy). 0 (default): never reused.
   */
  cacheMs?: number;
  /** Where the timing line goes (`[perf] gemini-batch build items=N chars=N copies=N ms=N`); absent: console.info. */
  log?: (line: string) => void;
  /**
   * The paired hub's address (connector and link modes, gemini-batch-remote.ts); undefined while there is none, and then
   * every copy is pasted as text.
   */
  hubUrl?: () => string | undefined;
  /** A new link id (22 base64url characters, 128 random bits); tests pass their own. */
  randomId?: () => string;
}

/** The most copies kept for fetching at once (older ones go first). */
export const MAX_PUBLISHED = 60;

/** The slow sources one press reads (see {@link GeminiBatchDeps.cacheMs}). */
interface Sources {
  src: Awaited<ReturnType<GeminiBatchDeps["source"]>>;
  codes: AgentPromptItem[];
}

/** What is saved: which items are in progress at Gemini (or done), and the owner's limits. */
export interface GeminiBatchSaved {
  /** `<kind>:<id>` → when it was sent (ISO time) and its title and category (shown while its source no longer offers it); `done` hides it until its answer arrives. */
  marks: Record<string, { at: string; done?: true; title?: string; category?: string; copied?: true; claimedAt?: string; by?: string; copy?: string; plan?: string }>;
  limits?: GeminiBatchLimits;
  /** 2 once the limits were saved with ten per copy as the default (older files kept the old default of 4). */
  limitsVersion?: number;
  /** The owner's own order of the automatic list (↑ / ↓ on the card), item keys first to last; kept on the PC (07.12). */
  order?: string[];
  /** How copies reach Gemini (gemini-batch-remote.ts); absent: {@link DEFAULT_BATCH_MODE}. */
  mode?: BatchMode;
  /**
   * The copies Gemini may fetch (connector or link mode), by copy id: their whole text, their items, when they were made
   * and the link id of a link copy. Each goes after {@link BATCH_REMOTE.ttlHours} hours or once all its items are done.
   */
  published?: Record<string, { at: string; ids: string[]; text: string; link?: string }>;
  /**
   * The fingerprint of the Gem instructions the owner marked as pasted into a Gemini Gem (7.12); while it matches the
   * current instructions, copies carry one pointer line instead of the rules. A changed text falls back to the full rules.
   */
  gem?: string;
}

/** The Gem instructions and whether the owner set them up (`GET /api/gemini-batch/gem`). */
export interface GeminiGemState {
  /** The rules of every kind, to paste once into a Gem's instructions; "" when no kind has rules here. */
  text: string;
  chars: number;
  /** True when the owner marked these exact instructions as set up: copies leave the rules out. */
  setUp: boolean;
  /** True when he marked an older text: the rules changed since, so copies carry them again until he pastes the new text. */
  stale: boolean;
}

/** The most keys a saved order holds (the waiting pool is a few hundred items, ~500 at the most seen). */
export const MAX_BATCH_ORDER = 2000;

/**
 * Checks an order sent by a card: a list of item keys (`<kind>:<id>`), each once, at most {@link MAX_BATCH_ORDER}.
 *
 * @param order - The body's `order`.
 * @returns The clean list, or undefined when it is not one.
 */
export function cleanBatchOrder(order: unknown): string[] | undefined {
  if (!Array.isArray(order) || order.length > MAX_BATCH_ORDER || order.some((k) => typeof k !== "string" || !BATCH_KEY.test(k))) return undefined;
  return [...new Set(order as string[])];
}

/** The per-copy default before 6.12; a file that still holds it gets the new default (he never chose 4 himself). */
const OLD_PER_COPY = 4;

/**
 * The owner's limits from the saved file: the old default per copy (4, from before 6.12) becomes the new one.
 *
 * @param st - The saved state.
 */
export function savedLimits(st: Pick<GeminiBatchSaved, "limits" | "limitsVersion">): GeminiBatchLimits {
  const l = cleanBatchLimits(st.limits);
  return (st.limitsVersion ?? 1) < 2 && l.perCopy === OLD_PER_COPY ? { ...l, perCopy: GEMINI_BATCH_LIMITS.defaults.perCopy } : l;
}

/** Inbox statuses after which a task's answer is in (or will never come): its slot is free. */
const FINISHED = new Set(["done", "partial", "failed", "declined", "skipped"]);

/** The actions on items. */
export type GeminiBatchAction = "sent" | "waiting" | "done";

/** What the list shows. */
export interface GeminiBatchList {
  rows: GeminiBatchRow[];
  /** The categories of the waiting items, in list order, with how many each holds. */
  categories: Array<{ id: string; count: number }>;
  /** How many waiting items of each kind. */
  kinds: Partial<Record<BatchKind, number>>;
  /** The owner's limits and the slots in use (items in progress at Gemini). */
  limits: GeminiBatchLimits;
  used: number;
  /** The owner's saved order of the automatic list (only keys still waiting); see {@link GeminiBatches.setOrder}. */
  order: string[];
  /** How copies reach Gemini, and whether a paired hub makes the connector and link modes possible now. */
  mode: BatchMode;
  remote: boolean;
}

/** What a build returns. */
export interface GeminiBatchBuilt {
  copies: GeminiBatchCopy[];
  /** Keys left out because their text is private. */
  held: string[];
  /** The items the selection matched (before holding back). */
  matched: number;
  /** How many of each kind the copies hold. */
  kinds: Partial<Record<BatchKind, number>>;
  /** The most items per copy this build used (the owner's setting, or the request's own). */
  perCopy: number;
  /** The size budget of one copy this build used (characters). */
  maxChars: number;
  /** True when the copies leave the rules out (the owner's Gem holds them). */
  gem: boolean;
  /** The mode the build used, and why it differs from the owner's (no paired hub). */
  mode: BatchMode;
  fallback?: string;
  /** Items of a connector or link build that went as pasted text instead (Deep Research; security tasks for a link). */
  pasted: string[];
}

/**
 * The published copies still fetchable: younger than {@link BATCH_REMOTE.ttlHours} hours and with an item not done yet,
 * at most {@link MAX_PUBLISHED} (the newest).
 *
 * @param pub - The saved copies.
 * @param marks - The saved marks (a `done` mark ends a copy's items).
 * @param now - The time (ms).
 */
export function livePublished(pub: GeminiBatchSaved["published"], marks: GeminiBatchSaved["marks"], now: number): NonNullable<GeminiBatchSaved["published"]> {
  const ok = Object.entries(pub ?? {}).filter(([, p]) => now - Date.parse(p.at) < BATCH_REMOTE.ttlHours * 3600_000 && p.ids.some((k) => !marks[k]?.done));
  return Object.fromEntries(ok.sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, MAX_PUBLISHED));
}

/** An item with the text to build and the row to show. */
interface Entry {
  item: GeminiBatchItem;
  category: string;
  /** When the source itself knows it was sent (research's own mark), ISO time. */
  sentAt?: string;
}

/**
 * The rules and ending of each kind (the same for a batch and for the Gem instructions).
 *
 * @param research - The reader's research context and output rule; absent: research has no rules here.
 */
function kindTexts(research: BatchResearchSource | undefined): Partial<Record<BatchKind, GeminiBatchKindText>> {
  return {
    design: { rules: designRules(), ending: designBatchEnding },
    code: { rules: codeRules(), ending: codeBatchEnding },
    research: { rules: research ? `Context: ${research.context}\nOutput rule: ${research.rule}` : "", ending: (xs) => submitEnding(xs.map((x) => Number(x.id)).filter(Number.isInteger)) },
    // A Deep Research prompt is the standalone one (its own rule and ending inside it); Google blocks Deep Research together with the connector.
    // Its only shared rule is where step 2 goes (DEEP_STEP2_RULE).
    deep: { rules: DEEP_STEP2_RULE, ending: () => "" },
  };
}

/** The bulk-copy service. One instance per PC. */
export class GeminiBatches {
  /** @param d - The sources, the privacy scan and where the asked marks are kept. */
  constructor(private readonly d: GeminiBatchDeps) {}

  /** The tail of the read-change-write chain: every change of the saved marks waits for the one before it. */
  private writes: Promise<unknown> = Promise.resolve();

  /**
   * Runs one read-change-write of the saved state after the previous one has finished. Without it two Gemini chats
   * claiming at the same moment both read the same marks, both get the item accepted and the last save wins.
   *
   * @param fn - The change (loads, changes, saves).
   * @returns What `fn` returns.
   */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writes.then(fn, fn);
    this.writes = run.catch(() => undefined);
    return run;
  }

  /** The last read of the slow sources (shared by callers while it is fresh or still being read). */
  private snap?: { at: number; p: Promise<Sources> };

  /** The slow sources, read in parallel, reused for {@link GeminiBatchDeps.cacheMs}; a failed read is never reused. */
  private sources(): Promise<Sources> {
    const now = (this.d.now ?? Date.now)();
    if (this.snap && now - this.snap.at < (this.d.cacheMs ?? 0)) return this.snap.p;
    // The remembered privacy scans live as long as one read, so a changed "never send" list counts at the next one.
    this.scanned.clear();
    const p = Promise.all([this.d.source(), this.d.code?.().catch(() => undefined)]).then(([src, cq]) => ({ src, codes: cq?.codes ?? [] }));
    this.snap = { at: now, p };
    p.catch(() => {
      if (this.snap?.p === p) this.snap = undefined;
    });
    return p;
  }

  /** Every item of every kind, in list order: designs, research, deep research, code. */
  private async entries(): Promise<{ entries: Entry[]; research: BatchResearchSource | undefined; src: Awaited<ReturnType<GeminiBatchDeps["source"]>> }> {
    const [{ src, codes }, research] = await Promise.all([this.sources(), this.d.research?.().catch(() => undefined)]);
    const out: Entry[] = [];
    const dq = buildDesignQueue({ ...src, limit: GEMINI_BATCH_LIST_MAX });
    const cat = new Map(src.tasks.map((t) => [t.id, t.category ?? categoryOf(t)] as const));
    for (const i of dq.designs) out.push({ item: { kind: "design", id: i.id, title: i.title, prompt: i.prompt }, category: i.id.startsWith(REVISION_PREFIX) ? REVISION_CATEGORY : (cat.get(i.id) ?? "") });
    for (const deep of [false, true]) for (const r of research?.items ?? []) if (r.deep === deep) out.push({ item: { kind: deep ? "deep" : "research", id: String(r.id), title: r.title, prompt: r.prompt }, category: r.category, ...(r.sentAt ? { sentAt: new Date(r.sentAt).toISOString() } : {}) });
    for (const c of codes.slice(0, GEMINI_BATCH_LIST_MAX)) out.push({ item: { kind: "code", id: c.id, title: c.title, prompt: c.prompt }, category: cat.get(c.id.replace(/-r2$/, "")) ?? "" });
    return { entries: out, research, src };
  }

  /**
   * The marks whose item its source no longer offers, split into those still in flight (shown as "sent", holding a slot)
   * and those settled (answer seen, task finished or gone, or older than {@link GEMINI_BATCH.inFlightHours}: dropped).
   *
   * @param live - The keys the sources offer now.
   * @param src - The tasks and proposals (to see a design's or a code task's answer).
   * @param marks - The saved marks.
   */
  private async away(live: ReadonlySet<string>, src: Awaited<ReturnType<GeminiBatchDeps["source"]>>, marks: GeminiBatchSaved["marks"]): Promise<{ rows: GeminiBatchRow[]; settled: Set<string> }> {
    const gone = Object.entries(marks).filter(([k]) => !live.has(k));
    const settled = new Set<string>();
    if (!gone.length) return { rows: [], settled };
    const now = (this.d.now ?? Date.now)();
    const tasks = new Map(src.tasks.map((t) => [t.id, t.status] as const));
    const proposals = new Map(src.proposals.map((p) => [p.id, p.state] as const));
    const answered = new Set(src.proposals.flatMap((p) => (p.taskId ? [p.taskId] : [])));
    const researchIds = gone.filter(([k]) => /^(?:research|deep):/.test(k)).map(([k]) => Number(k.split(":")[1])).filter(Number.isInteger);
    // A failing reader answers nothing: the research stays in flight (never freed by an error).
    const researchDone = new Set(researchIds.length ? await this.d.researchDone?.(researchIds).catch(() => []) ?? [] : []);
    const rows: GeminiBatchRow[] = [];
    for (const [key, m] of gone) {
      const [kind, id = ""] = key.split(":") as [BatchKind, string];
      let done = now - Date.parse(m.at) > GEMINI_BATCH.inFlightHours * 3600_000;
      if (kind === "design" && id.startsWith(REVISION_PREFIX)) done ||= proposals.get(id.slice(REVISION_PREFIX.length)) !== "changes";
      else if (kind === "design") done ||= answered.has(id) || !tasks.has(id) || FINISHED.has(tasks.get(id)!);
      else if (kind === "code") {
        const base = id.replace(/-r2$/, "");
        done ||= !tasks.has(base) || FINISHED.has(tasks.get(base)!);
      } else done ||= researchDone.has(Number(id));
      if (done) settled.add(key);
      // A "done" mark stays hidden (no row, no slot) but is kept until its answer is seen, so a source that failed once
      // cannot bring the item back as waiting.
      if (done || m.done) continue;
      // An unclaimed copy whose item left its source holds no slot once the claim window passed.
      const phase = batchClaimPhase(m, now);
      if (phase === "stale") continue;
      rows.push({ key, kind, id, title: m.title ?? `#${id}`, category: m.category ?? "", state: "sent", sentAt: m.at, chars: 0, claim: phase === "claimed" ? "claimed" : "unconfirmed" });
    }
    return { rows, settled };
  }

  /** Earlier privacy scans by text (the list, the build and the copy scan the same prompts again and again). */
  private readonly scanned = new Map<string, boolean>();

  /** The privacy scan, remembered by text (at most 500 texts; then it starts again). */
  private leaks(text: string): boolean {
    const hit = this.scanned.get(text);
    if (hit !== undefined) return hit;
    const r = this.d.leaks(text);
    if (this.scanned.size >= 500) this.scanned.clear();
    this.scanned.set(text, r);
    return r;
  }

  /** The row of an entry; undefined when the owner marked it done (hidden until its answer arrives). */
  private rowOf(e: Entry, marks: GeminiBatchSaved["marks"]): GeminiBatchRow | undefined {
    const key = batchKey(e.item.kind, e.item.id);
    const m = marks[key];
    if (m?.done) return undefined;
    // A copy Gemini never claimed is offered again after the claim window (it keeps its mark, so a late claim still counts).
    const phase = m ? batchClaimPhase(m, (this.d.now ?? Date.now)()) : undefined;
    const sentAt = phase === "stale" ? undefined : (m?.at ?? e.sentAt);
    return {
      key,
      kind: e.item.kind,
      id: e.item.id,
      title: batchLabel(e.item.title).slice(0, 120),
      category: e.category,
      state: sentAt ? "sent" : "waiting",
      ...(sentAt ? { sentAt } : {}),
      ...(phase ? { claim: phase === "claimed" ? "claimed" : "unconfirmed" } : {}),
      ...(this.leaks(`${e.item.title}\n${e.item.prompt}`) ? { held: true } : {}),
      chars: e.item.prompt.length,
    };
  }

  /** @returns The owner's limits (the defaults until he changes them). */
  async limits(): Promise<GeminiBatchLimits> {
    return savedLimits(await this.d.load());
  }

  /**
   * Changes the limits (only the given fields).
   *
   * @param patch - `maxInFlight` and / or `perCopy`; checked and clamped.
   * @returns The new limits.
   */
  setLimits(patch: unknown): Promise<GeminiBatchLimits> {
    return this.serial(async () => {
      const st = await this.d.load();
      const limits = cleanBatchLimits(patch, savedLimits(st));
      await this.d.save({ ...st, limits, limitsVersion: 2 });
      return limits;
    });
  }

  /** @returns The list: waiting items first, then those in progress at Gemini, with their kind, category, send time and whether they are held back. */
  async list(): Promise<GeminiBatchList> {
    const [{ entries, src }, st] = await Promise.all([this.entries(), this.d.load()]);
    // Sent items their source no longer offers still hold their slot until their answer is seen (shown as "sent").
    const away = await this.away(new Set(entries.map((e) => batchKey(e.item.kind, e.item.id))), src, st.marks);
    const rows = [...entries.flatMap((e) => this.rowOf(e, st.marks) ?? []), ...away.rows];
    const cats = new Map<string, number>();
    const kinds: Partial<Record<BatchKind, number>> = {};
    for (const r of rows) {
      if (r.state !== "waiting") continue;
      cats.set(r.category, (cats.get(r.category) ?? 0) + 1);
      kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    }
    const waiting = new Set(rows.filter((r) => r.state === "waiting").map((r) => r.key));
    const order = (st.order ?? []).filter((k) => waiting.has(k));
    return { rows, categories: [...cats].map(([id, count]) => ({ id, count })), kinds, limits: savedLimits(st), used: rows.filter((r) => r.state === "sent").length, order, mode: st.mode ?? DEFAULT_BATCH_MODE, remote: !!this.d.hubUrl?.() };
  }

  /**
   * Saves the owner's order of the automatic list (↑ / ↓ on the card), so the PC, the phone and the chat card show the
   * same order and it outlives the card. Keys no longer waiting are dropped when the list is read.
   *
   * @param order - Item keys, first to last (checked by {@link cleanBatchOrder}).
   * @returns The saved order, or undefined when it is not a list of item keys.
   */
  setOrder(order: unknown): Promise<string[] | undefined> {
    const clean = cleanBatchOrder(order);
    if (!clean) return Promise.resolve(undefined);
    return this.serial(async () => {
      const st = await this.d.load();
      await this.d.save({ ...st, order: clean });
      return clean;
    });
  }

  /**
   * The batch prompt for a selection, in copies. Does not mark anything: the page marks a copy when it is copied
   * ({@link markAsked}), so a copy that never reached the clipboard is not counted.
   *
   * @param sel - What to take.
   * @param o - Optional limits (a smaller copy for a small window).
   * @throws When nothing matches or a kind's rules hold something private.
   */
  async build(sel: BatchSelection, o: { maxChars?: number; maxItems?: number; mode?: BatchMode } = {}): Promise<GeminiBatchBuilt> {
    const t0 = performance.now();
    const [{ entries, research, src }, st] = await Promise.all([this.entries(), this.d.load()]);
    const limits = savedLimits(st);
    const rows = entries.flatMap((e) => this.rowOf(e, st.marks) ?? []).map((r) => ({ ...r, held: false }));
    const picked = new Set(selectBatchRows(rows, sel).map((r) => r.key));
    if (!picked.size) throw new Error("Nothing matches. Add a task, or pick another group or kind.");
    // Items already in progress cost no slot ("Copy again"); new ones must fit under the owner's cap. Sent items their
    // source no longer offers still count (their answer is not in yet).
    const away = await this.away(new Set(entries.map((e) => batchKey(e.item.kind, e.item.id))), src, st.marks);
    const fresh = [...picked].filter((k) => rows.find((r) => r.key === k)?.state !== "sent").length;
    const free = Math.max(0, limits.maxInFlight - rows.filter((r) => r.state === "sent").length - away.rows.length);
    if (fresh > free) throw new Error(`Only ${free} of ${limits.maxInFlight} slots at Gemini are free, and ${fresh} were picked. Pick fewer, mark some as done, or raise the limit.`);
    // Keys asked for by name keep the asked order (the automatic list's priority, or the owner's own moves).
    const asked = new Map((sel.ids ?? []).map((k, i) => [k, i] as const));
    const items = entries.filter((e) => picked.has(batchKey(e.item.kind, e.item.id))).map((e) => e.item).sort((a, b) => (asked.get(batchKey(a.kind, a.id)) ?? asked.size) - (asked.get(batchKey(b.kind, b.id)) ?? asked.size));
    const kinds = kindTexts(research);
    const gemText = geminiGemInstructions(kinds);
    const gem = !!st.gem && !!gemText && st.gem === textFingerprint(gemText);
    // The owner's "Most per copy" (a saved value below the default is shown in the card with a one-tap "use 10").
    const perCopy = o.maxItems ?? limits.perCopy;
    // The stamp names each copy (`<stamp>-<n>`) for Gemini's claim (gemini-batch-claim.ts).
    const stamp = (this.d.now ?? Date.now)().toString(36);
    const maxChars = o.maxChars ?? limits.copyChars;
    // The mode (gemini-batch-remote.ts): without a paired hub every copy is pasted text.
    const want = o.mode ?? st.mode ?? DEFAULT_BATCH_MODE;
    const hub = want === "text" ? undefined : this.d.hubUrl?.();
    const mode: BatchMode = hub ? want : "text";
    const fallback = want !== mode ? "No paired Kesher Cloud hub, so the copies are pasted text." : undefined;
    // Deep Research never reaches a connector (Google blocks it there) and a security task never goes out by link.
    const remote = mode === "text" ? [] : items.filter((i) => i.kind !== "deep" && !(mode === "link" && isSecurityItem(i)));
    const remoteKeys = new Set(remote.map((i) => batchKey(i.kind, i.id)));
    const pasted = items.filter((i) => !remoteKeys.has(batchKey(i.kind, i.id)));
    const leaks = (t: string) => this.leaks(t);
    // A fetched copy has no size problem: it holds the full rules and up to the per-copy count (60,000 characters at most).
    const far = remote.length ? buildGeminiBatches(remote, { kinds, leaks, maxItems: perCopy, stamp, maxChars: GEMINI_BATCH.maxChars }) : { copies: [], held: [] };
    const near = pasted.length ? buildGeminiBatches(pasted, { kinds, leaks, maxItems: perCopy, stamp: remote.length ? `${stamp}t` : stamp, maxChars, gem }) : { copies: [], held: [] };
    const published: NonNullable<GeminiBatchSaved["published"]> = {};
    const at = new Date((this.d.now ?? Date.now)()).toISOString();
    const sent = far.copies.map((c): GeminiBatchCopy => {
      const parts = docParts(c.text).length;
      const link = mode === "link" ? (this.d.randomId ?? (() => randomBytes(16).toString("base64url")))() : undefined;
      published[c.copyId!] = { at, ids: c.ids, text: c.text, ...(link ? { link } : {}) };
      const text = link ? linkPrompt(`${hub}${BATCH_REMOTE.linkPath}/${link}`, c.copyId!, c.ids) : connectorPrompt(c.copyId!, c.ids, parts);
      const { over: _over, ...rest } = c;
      return { ...rest, text, chars: text.length, via: mode as "connector" | "link", fullChars: c.text.length, parts };
    });
    const all = [...sent, ...near.copies];
    const r = { copies: all.map((c, n) => ({ ...c, index: n + 1, total: all.length })), held: [...far.held, ...near.held] };
    if (r.copies.some((c) => this.leaks(c.text))) throw new Error("A copy holds something private; nothing was copied.");
    if (sent.length) {
      // Kept on the PC for the connector's kesher_batch_get and the hub link; old and finished copies are dropped.
      await this.serial(async () => {
        const cur = await this.d.load();
        await this.d.save({ ...cur, published: livePublished({ ...cur.published, ...published }, cur.marks, (this.d.now ?? Date.now)()) });
      });
    }
    if (!r.copies.length) throw new Error("Every matching item holds something private, so none was copied.");
    const count: Partial<Record<BatchKind, number>> = {};
    for (const c of r.copies) for (const k of c.ids) count[k.split(":")[0] as BatchKind] = (count[k.split(":")[0] as BatchKind] ?? 0) + 1;
    const chars = r.copies.reduce((n, c) => n + c.chars, 0);
    (this.d.log ?? console.info)(`[perf] gemini-batch build items=${items.length} chars=${chars} copies=${r.copies.length} ms=${Math.round(performance.now() - t0)}`);
    return { copies: r.copies, held: r.held, matched: items.length, kinds: count, perCopy, maxChars, gem, mode, ...(fallback ? { fallback } : {}), pasted: mode === "text" ? [] : pasted.map((i) => batchKey(i.kind, i.id)) };
  }

  /**
   * Saves how copies reach Gemini (the card's mode choice).
   *
   * @param mode - connector, link or text.
   * @returns The saved mode, or undefined when it is not one.
   */
  setMode(mode: unknown): Promise<BatchMode | undefined> {
    const m = parseBatchMode(mode);
    if (!m) return Promise.resolve(undefined);
    return this.serial(async () => {
      await this.d.save({ ...(await this.d.load()), mode: m });
      return m;
    });
  }

  /**
   * One part of a published copy, for the connector's `kesher_batch_get` (by copy id) or the hub link (by link id). A copy
   * is gone after {@link BATCH_REMOTE.ttlHours} hours or once all its items are done; a link copy is never served by its
   * copy id alone through the link, and a connector copy has no link.
   *
   * @param a - The copy id or link id, and the part (from 1).
   * @returns The part's text with its place, or an error in words.
   */
  async get(a: BatchGetArgs): Promise<{ doc: string; part: number; parts: number } | { error: string }> {
    const st = await this.d.load();
    const live = livePublished(st.published, st.marks, (this.d.now ?? Date.now)());
    const hit = a.link ? Object.values(live).find((p) => p.link === a.link) : a.copy ? live[a.copy] : undefined;
    if (!hit) return { error: a.link ? "This link has expired or its tasks are done." : `Copy ${a.copy ?? ""} is not offered any more (done, older than ${BATCH_REMOTE.ttlHours} hours, or never made on this PC).` };
    // The privacy scan again at every read: a "never send" word added since the copy was made counts.
    if (this.d.leaks(hit.text)) return { error: "This copy now holds something private, so it is not served." };
    const parts = docParts(hit.text);
    if (a.part > parts.length) return { error: `This copy has ${parts.length} part(s).` };
    return { doc: parts[a.part - 1]!, part: a.part, parts: parts.length };
  }

  /**
   * The Gem instructions (every kind's rules as one text to paste once into a Gemini Gem) and whether the owner set them up.
   *
   * @throws When the rules hold something private (the text never leaves the PC then).
   */
  async gem(): Promise<GeminiGemState> {
    const [research, st] = await Promise.all([this.d.research?.().catch(() => undefined), this.d.load()]);
    const text = geminiGemInstructions(kindTexts(research));
    if (text && this.leaks(text)) throw new Error("The rules hold something private, so the Gem instructions cannot be shown.");
    const fp = text ? textFingerprint(text) : "";
    return { text, chars: text.length, setUp: !!st.gem && st.gem === fp, stale: !!st.gem && st.gem !== fp };
  }

  /**
   * Marks the current Gem instructions as pasted into a Gem (copies then leave the rules out), or clears the mark.
   *
   * @param on - True: set up; false: copies carry the full rules again.
   * @returns The new state.
   */
  setGem(on: boolean): Promise<GeminiGemState> {
    return this.serial(async () => {
      const cur = await this.gem();
      const st = await this.d.load();
      const { gem: _old, ...rest } = st;
      await this.d.save(on && cur.text ? { ...rest, gem: textFingerprint(cur.text) } : rest);
      return { ...cur, setUp: on && !!cur.text, stale: false };
    });
  }

  /**
   * Changes the state of items: "sent" (a copy reached the clipboard, or the owner sent it by hand), "waiting" (returned: the
   * mark is cleared) or "done" (hidden until its answer arrives). Keys that are not in the list any more are dropped from
   * the file, so it never grows. Research is also marked (or cleared) in the reader, so the Research tab agrees.
   *
   * @param keys - The item keys.
   * @param action - The new state.
   * @returns How many items changed.
   */
  setState(keys: readonly string[], action: GeminiBatchAction): Promise<number> {
    return this.serial(async () => {
      const good = [...new Set(keys)].filter((k) => /^(?:design|research|deep|code):/.test(k) && BATCH_ID.test(k.split(":")[1] ?? ""));
      const [{ entries, src }, st] = await Promise.all([this.entries(), this.d.load()]);
      const byKey = new Map(entries.map((e) => [batchKey(e.item.kind, e.item.id), e] as const));
      const at = new Date((this.d.now ?? Date.now)()).toISOString();
      // Only settled marks are dropped (answer seen, or too old), so the file never grows and a sent item keeps its slot.
      const { settled } = await this.away(new Set(byKey.keys()), src, st.marks);
      const marks: GeminiBatchSaved["marks"] = {};
      for (const [k, v] of Object.entries(st.marks)) if (!settled.has(k)) marks[k] = v;
      // An item is known when its source offers it, or it is still in flight from an earlier copy.
      const mine = good.filter((k) => byKey.has(k) || k in marks);
      const research = mine.filter((k) => k.startsWith("research:") || k.startsWith("deep:")).map((k) => Number(k.split(":")[1])).filter(Number.isInteger);
      for (const k of mine) {
        const e = byKey.get(k);
        if (action === "waiting") delete marks[k];
        else if (action === "done") marks[k] = { ...marks[k], at: marks[k]?.at ?? at, done: true };
        // The title and category go with the mark, so the row still shows if its source stops offering it before the answer.
        // A copy is "sent, unconfirmed" until Gemini claims it; copying a claimed item again keeps its claim.
        else {
          const prev = marks[k];
          const claim = prev?.claimedAt ? { claimedAt: prev.claimedAt, ...(prev.by ? { by: prev.by } : {}), ...(prev.copy ? { copy: prev.copy } : {}), ...(prev.plan ? { plan: prev.plan } : {}) } : { copied: true as const };
          marks[k] = { at, ...claim, ...(e ? { title: batchLabel(e.item.title).slice(0, 120), category: e.category } : { ...(prev?.title ? { title: prev.title } : {}), ...(prev?.category ? { category: prev.category } : {}) }) };
        }
      }
      if (research.length) {
        if (action === "waiting") await this.d.unmarkResearch?.(research);
        else await this.d.markResearch?.(research);
      }
      await this.d.save({ ...st, marks });
      return mine.length;
    });
  }

  /**
   * Gemini's claim (the connector's `kesher_batch_claim`): the copied items it takes become in progress, claimed by Gemini.
   * Only copied items can be claimed; an item another copy claimed first is refused, so no task is done twice. Repeating
   * the same claim (same copy) accepts it again and changes nothing (idempotent).
   *
   * @param a - The keys, the copy's id and Gemini's optional short plan (checked by `parseBatchClaim`).
   * @returns What happened to each key.
   */
  claim(a: BatchClaimArgs): Promise<BatchClaimResult> {
    return this.serial(async () => {
      const st = await this.d.load();
      const at = new Date((this.d.now ?? Date.now)()).toISOString();
      const marks = { ...st.marks };
      const r: BatchClaimResult = { accepted: [], taken: [], unknown: [] };
      for (const k of new Set(a.ids)) {
        const m = marks[k];
        if (!m || m.done) r.unknown.push(k);
        // Claimed before: the same copy again is a repeat; another copy (or an old claim without one) is refused.
        else if (m.claimedAt) (a.copy && m.copy === a.copy ? r.accepted : r.taken).push(k);
        else {
          const { copied: _copied, ...rest } = m;
          marks[k] = { ...rest, claimedAt: at, by: a.by ?? BATCH_DEFAULT_PROVIDER, ...(a.copy ? { copy: a.copy } : {}), ...(a.plan ? { plan: a.plan } : {}) };
          r.accepted.push(k);
        }
      }
      if (r.accepted.length) await this.d.save({ ...st, marks });
      return r;
    });
  }

  /**
   * Gemini's "delivered" (the connector's `kesher_batch_done`): the items leave "in progress" (hidden until their answer is
   * seen, like the owner's Mark done). Repeating it changes nothing.
   *
   * Only the claimer may finish: an item claimed by a copy (or provider) other than the caller's is refused, so one chat
   * cannot close another's tasks. A claim from before copy ids (no copy saved) matches any copy.
   *
   * @param a - The keys, and the copy's id and provider that claimed them.
   * @returns Which keys matched, were done already, are not in progress here, or belong to another claimer.
   */
  finish(a: Pick<BatchClaimArgs, "ids" | "copy" | "by">): Promise<BatchDoneResult> {
    return this.serial(async () => {
      const st = await this.d.load();
      const marks = { ...st.marks };
      const r: BatchDoneResult = { matched: [], already: [], unmatched: [], mismatched: [] };
      for (const k of new Set(a.ids)) {
        const m = marks[k];
        if (!m) r.unmatched.push(k);
        else if (m.done) r.already.push(k);
        else if (m.claimedAt && ((m.copy && m.copy !== a.copy) || (m.by ?? BATCH_DEFAULT_PROVIDER) !== (a.by ?? BATCH_DEFAULT_PROVIDER))) (r.mismatched ??= []).push(k);
        else {
          marks[k] = { ...m, done: true };
          r.matched.push(k);
        }
      }
      if (r.matched.length) await this.d.save({ ...st, marks });
      return r;
    });
  }
}
