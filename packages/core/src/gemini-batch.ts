/**
 * The PC's side of "Copy many for Gemini" (Roee, 5.12; shared gemini-batch.ts): lists everything a Gemini chat could take
 * (design tasks, research normal and deep, Gemini code tasks), builds the batch prompt in copies for one selection that
 * may mix kinds, and remembers which items were already copied ("asked") so "only the waiting" skips them. The prompts are
 * the ones the single-task paths build (design-queue.ts, the reader's research prompts, chat-code.ts); a kind that has no
 * source on this PC is simply absent. Everything is privacy-scanned with the outbox's scan.
 *
 * ONE state model for every kind: waiting → sent ("in progress at Gemini", since a time) → done (hidden) or returned to
 * waiting; an item whose answer arrives (a proposal, a report, a diff) is no longer offered by its source, so it leaves the
 * list by itself and its mark is dropped. The marks and the owner's limits are one small JSON file; research is also marked
 * sent in the reader (so the Research tab agrees). At most `maxInFlight` items may be in progress at once.
 */
import { BATCH_ID, batchKey, buildGeminiBatches, cleanBatchLimits, type GeminiBatchLimits, categoryOf, codeBatchEnding, codeRules, designBatchEnding, designRules, REVISION_CATEGORY, selectBatchRows, batchLabel, type BatchKind, type BatchSelection, type GeminiBatchCopy, type GeminiBatchItem, type GeminiBatchKindText, type GeminiBatchRow, type AgentPromptItem } from "@kesher/shared";
import { buildDesignQueue, REVISION_PREFIX, type DesignQueueInput } from "./design-queue.js";
import { submitEnding } from "./research-deep.js";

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
  /** The Gemini code queue (chat-code.ts); absent or empty: no code here. */
  code?: () => Promise<{ codes: AgentPromptItem[] }>;
  /** True when a text holds something private (the outbox privacy scan). */
  leaks: (text: string) => boolean;
  /** The saved state: the marks and the limits. */
  load: () => Promise<GeminiBatchSaved>;
  save: (state: GeminiBatchSaved) => Promise<void>;
  now?: () => number;
}

/** What is saved: which items are in progress at Gemini (or done), and the owner's limits. */
export interface GeminiBatchSaved {
  /** `<kind>:<id>` → when it was sent (ISO time); `done` hides it from the list until its answer arrives. */
  marks: Record<string, { at: string; done?: true }>;
  limits?: GeminiBatchLimits;
}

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
}

/** An item with the text to build and the row to show. */
interface Entry {
  item: GeminiBatchItem;
  category: string;
  /** When the source itself knows it was sent (research's own mark), ISO time. */
  sentAt?: string;
}

/** The bulk-copy service. One instance per PC. */
export class GeminiBatches {
  /** @param d - The sources, the privacy scan and where the asked marks are kept. */
  constructor(private readonly d: GeminiBatchDeps) {}

  /** Every item of every kind, in list order: designs, research, deep research, code. */
  private async entries(): Promise<{ entries: Entry[]; research: BatchResearchSource | undefined }> {
    const src = await this.d.source();
    const out: Entry[] = [];
    const dq = buildDesignQueue({ ...src, limit: GEMINI_BATCH_LIST_MAX });
    const cat = new Map(src.tasks.map((t) => [t.id, t.category ?? categoryOf(t)] as const));
    for (const i of dq.designs) out.push({ item: { kind: "design", id: i.id, title: i.title, prompt: i.prompt }, category: i.id.startsWith(REVISION_PREFIX) ? REVISION_CATEGORY : (cat.get(i.id) ?? "") });
    const research = await this.d.research?.().catch(() => undefined);
    for (const deep of [false, true]) for (const r of research?.items ?? []) if (r.deep === deep) out.push({ item: { kind: deep ? "deep" : "research", id: String(r.id), title: r.title, prompt: r.prompt }, category: r.category, ...(r.sentAt ? { sentAt: new Date(r.sentAt).toISOString() } : {}) });
    const cq = await this.d.code?.().catch(() => undefined);
    for (const c of (cq?.codes ?? []).slice(0, GEMINI_BATCH_LIST_MAX)) out.push({ item: { kind: "code", id: c.id, title: c.title, prompt: c.prompt }, category: cat.get(c.id.replace(/-r2$/, "")) ?? "" });
    return { entries: out, research };
  }

  /** The row of an entry; undefined when the owner marked it done (hidden until its answer arrives). */
  private rowOf(e: Entry, marks: GeminiBatchSaved["marks"]): GeminiBatchRow | undefined {
    const key = batchKey(e.item.kind, e.item.id);
    const m = marks[key];
    if (m?.done) return undefined;
    const sentAt = m?.at ?? e.sentAt;
    return {
      key,
      kind: e.item.kind,
      id: e.item.id,
      title: batchLabel(e.item.title).slice(0, 120),
      category: e.category,
      state: sentAt ? "sent" : "waiting",
      ...(sentAt ? { sentAt } : {}),
      ...(this.d.leaks(`${e.item.title}\n${e.item.prompt}`) ? { held: true } : {}),
      chars: e.item.prompt.length,
    };
  }

  /** @returns The owner's limits (the defaults until he changes them). */
  async limits(): Promise<GeminiBatchLimits> {
    return cleanBatchLimits((await this.d.load()).limits);
  }

  /**
   * Changes the limits (only the given fields).
   *
   * @param patch - `maxInFlight` and / or `perCopy`; checked and clamped.
   * @returns The new limits.
   */
  async setLimits(patch: unknown): Promise<GeminiBatchLimits> {
    const st = await this.d.load();
    const limits = cleanBatchLimits(patch, cleanBatchLimits(st.limits));
    await this.d.save({ ...st, limits });
    return limits;
  }

  /** @returns The list: waiting items first, then those in progress at Gemini, with their kind, category, send time and whether they are held back. */
  async list(): Promise<GeminiBatchList> {
    const [{ entries }, st] = await Promise.all([this.entries(), this.d.load()]);
    const rows = entries.flatMap((e) => this.rowOf(e, st.marks) ?? []);
    const cats = new Map<string, number>();
    const kinds: Partial<Record<BatchKind, number>> = {};
    for (const r of rows) {
      if (r.state !== "waiting") continue;
      cats.set(r.category, (cats.get(r.category) ?? 0) + 1);
      kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    }
    return { rows, categories: [...cats].map(([id, count]) => ({ id, count })), kinds, limits: cleanBatchLimits(st.limits), used: rows.filter((r) => r.state === "sent").length };
  }

  /**
   * The batch prompt for a selection, in copies. Does not mark anything: the page marks a copy when it is copied
   * ({@link markAsked}), so a copy that never reached the clipboard is not counted.
   *
   * @param sel - What to take.
   * @param o - Optional limits (a smaller copy for a small window).
   * @throws When nothing matches or a kind's rules hold something private.
   */
  async build(sel: BatchSelection, o: { maxChars?: number; maxItems?: number } = {}): Promise<GeminiBatchBuilt> {
    const [{ entries, research }, st] = await Promise.all([this.entries(), this.d.load()]);
    const limits = cleanBatchLimits(st.limits);
    const rows = entries.flatMap((e) => this.rowOf(e, st.marks) ?? []).map((r) => ({ ...r, held: false }));
    const picked = new Set(selectBatchRows(rows, sel).map((r) => r.key));
    if (!picked.size) throw new Error("Nothing matches. Add a task, or pick another group or kind.");
    // Items already in progress cost no slot ("Copy again"); new ones must fit under the owner's cap.
    const fresh = [...picked].filter((k) => rows.find((r) => r.key === k)?.state !== "sent").length;
    const free = Math.max(0, limits.maxInFlight - rows.filter((r) => r.state === "sent").length);
    if (fresh > free) throw new Error(`Only ${free} of ${limits.maxInFlight} slots at Gemini are free, and ${fresh} were picked. Pick fewer, mark some as done, or raise the limit.`);
    const items = entries.filter((e) => picked.has(batchKey(e.item.kind, e.item.id))).map((e) => e.item);
    const kinds: Partial<Record<BatchKind, GeminiBatchKindText>> = {
      design: { rules: designRules(), ending: designBatchEnding },
      code: { rules: codeRules(), ending: codeBatchEnding },
      research: { rules: research ? `Context: ${research.context}\nOutput rule: ${research.rule}` : "", ending: (xs) => submitEnding(xs.map((x) => Number(x.id)).filter(Number.isInteger)) },
      // A Deep Research prompt is the standalone one (its own rule and ending inside it); Google blocks Deep Research together with the connector.
      deep: { rules: "", ending: () => "" },
    };
    const r = buildGeminiBatches(items, { kinds, leaks: this.d.leaks, maxItems: o.maxItems ?? limits.perCopy, ...(o.maxChars ? { maxChars: o.maxChars } : {}) });
    if (!r.copies.length) throw new Error("Every matching item holds something private, so none was copied.");
    const count: Partial<Record<BatchKind, number>> = {};
    for (const c of r.copies) for (const k of c.ids) count[k.split(":")[0] as BatchKind] = (count[k.split(":")[0] as BatchKind] ?? 0) + 1;
    return { copies: r.copies, held: r.held, matched: items.length, kinds: count };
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
  async setState(keys: readonly string[], action: GeminiBatchAction): Promise<number> {
    const good = [...new Set(keys)].filter((k) => /^(?:design|research|deep|code):/.test(k) && BATCH_ID.test(k.split(":")[1] ?? ""));
    const [{ entries }, st] = await Promise.all([this.entries(), this.d.load()]);
    const live = new Set(entries.map((e) => batchKey(e.item.kind, e.item.id)));
    const at = new Date((this.d.now ?? Date.now)()).toISOString();
    const marks: GeminiBatchSaved["marks"] = {};
    for (const [k, v] of Object.entries(st.marks)) if (live.has(k)) marks[k] = v;
    const mine = good.filter((k) => live.has(k));
    const research = mine.filter((k) => k.startsWith("research:") || k.startsWith("deep:")).map((k) => Number(k.split(":")[1])).filter(Number.isInteger);
    for (const k of mine) {
      if (action === "waiting") delete marks[k];
      else if (action === "done") marks[k] = { at: marks[k]?.at ?? at, done: true };
      else marks[k] = { at };
    }
    if (research.length) {
      if (action === "waiting") await this.d.unmarkResearch?.(research);
      else await this.d.markResearch?.(research);
    }
    await this.d.save({ ...st, marks });
    return mine.length;
  }
}
