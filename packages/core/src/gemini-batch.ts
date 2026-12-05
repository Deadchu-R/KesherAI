/**
 * The PC's side of "Copy many for Gemini" (Roee, 5.12; shared gemini-batch.ts): lists everything a Gemini chat could take
 * (design tasks, research normal and deep, Gemini code tasks), builds the batch prompt in copies for one selection that
 * may mix kinds, and remembers which items were already copied ("asked") so "only the waiting" skips them. The prompts are
 * the ones the single-task paths build (design-queue.ts, the reader's research prompts, chat-code.ts); a kind that has no
 * source on this PC is simply absent. Everything is privacy-scanned with the outbox's scan. The asked marks are one small
 * JSON file; research items are marked sent in the reader itself, so they leave the waiting list.
 */
import { BATCH_ID, batchKey, buildGeminiBatches, categoryOf, codeBatchEnding, codeRules, designBatchEnding, designRules, REVISION_CATEGORY, selectBatchRows, batchLabel, type BatchKind, type BatchSelection, type GeminiBatchCopy, type GeminiBatchItem, type GeminiBatchKindText, type GeminiBatchRow, type AgentPromptItem } from "@kesher/shared";
import { buildDesignQueue, REVISION_PREFIX, type DesignQueueInput } from "./design-queue.js";
import { submitEnding } from "./research-deep.js";

/** The most items of one kind a list holds. */
export const GEMINI_BATCH_LIST_MAX = 60;

/** The research prompts the reader offers (gemini-reader.ts `batchSource`). */
export interface BatchResearchSource {
  items: Array<{ id: number; title: string; category: string; deep: boolean; prompt: string }>;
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
  /** The Gemini code queue (chat-code.ts); absent or empty: no code here. */
  code?: () => Promise<{ codes: AgentPromptItem[] }>;
  /** True when a text holds something private (the outbox privacy scan). */
  leaks: (text: string) => boolean;
  /** The asked marks (`<kind>:<id>` → ISO time). */
  load: () => Promise<Record<string, string>>;
  save: (marks: Record<string, string>) => Promise<void>;
  now?: () => number;
}

/** What the list shows. */
export interface GeminiBatchList {
  rows: GeminiBatchRow[];
  /** The categories present, in list order, with how many items each holds. */
  categories: Array<{ id: string; count: number }>;
  /** How many items of each kind. */
  kinds: Partial<Record<BatchKind, number>>;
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
    for (const deep of [false, true]) for (const r of research?.items ?? []) if (r.deep === deep) out.push({ item: { kind: deep ? "deep" : "research", id: String(r.id), title: r.title, prompt: r.prompt }, category: r.category });
    const cq = await this.d.code?.().catch(() => undefined);
    for (const c of (cq?.codes ?? []).slice(0, GEMINI_BATCH_LIST_MAX)) out.push({ item: { kind: "code", id: c.id, title: c.title, prompt: c.prompt }, category: cat.get(c.id.replace(/-r2$/, "")) ?? "" });
    return { entries: out, research };
  }

  private rowOf(e: Entry, marks: Record<string, string>): GeminiBatchRow {
    const key = batchKey(e.item.kind, e.item.id);
    const asked = marks[key];
    return {
      key,
      kind: e.item.kind,
      id: e.item.id,
      title: batchLabel(e.item.title).slice(0, 120),
      category: e.category,
      state: asked ? "asked" : "waiting",
      ...(asked ? { askedAt: asked } : {}),
      ...(this.d.leaks(`${e.item.title}\n${e.item.prompt}`) ? { held: true } : {}),
      chars: e.item.prompt.length,
    };
  }

  /** @returns The list: every item the sources offer, with its kind, category, whether it was copied before, and whether it is held back. */
  async list(): Promise<GeminiBatchList> {
    const [{ entries }, marks] = await Promise.all([this.entries(), this.d.load()]);
    const rows = entries.map((e) => this.rowOf(e, marks));
    const cats = new Map<string, number>();
    const kinds: Partial<Record<BatchKind, number>> = {};
    for (const r of rows) {
      cats.set(r.category, (cats.get(r.category) ?? 0) + 1);
      kinds[r.kind] = (kinds[r.kind] ?? 0) + 1;
    }
    return { rows, categories: [...cats].map(([id, count]) => ({ id, count })), kinds };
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
    const [{ entries, research }, marks] = await Promise.all([this.entries(), this.d.load()]);
    const rows = entries.map((e) => ({ ...this.rowOf(e, marks), held: false }));
    const picked = new Set(selectBatchRows(rows, sel).map((r) => r.key));
    if (!picked.size) throw new Error("Nothing matches. Add a task, or pick another group or kind.");
    const items = entries.filter((e) => picked.has(batchKey(e.item.kind, e.item.id))).map((e) => e.item);
    const kinds: Partial<Record<BatchKind, GeminiBatchKindText>> = {
      design: { rules: designRules(), ending: designBatchEnding },
      code: { rules: codeRules(), ending: codeBatchEnding },
      research: { rules: research ? `Context: ${research.context}\nOutput rule: ${research.rule}` : "", ending: (xs) => submitEnding(xs.map((x) => Number(x.id)).filter(Number.isInteger)) },
      // A Deep Research prompt is the standalone one (its own rule and ending inside it); Google blocks Deep Research together with the connector.
      deep: { rules: "", ending: () => "" },
    };
    const r = buildGeminiBatches(items, { kinds, leaks: this.d.leaks, ...(o.maxChars ? { maxChars: o.maxChars } : {}), ...(o.maxItems ? { maxItems: o.maxItems } : {}) });
    if (!r.copies.length) throw new Error("Every matching item holds something private, so none was copied.");
    const count: Partial<Record<BatchKind, number>> = {};
    for (const c of r.copies) for (const k of c.ids) count[k.split(":")[0] as BatchKind] = (count[k.split(":")[0] as BatchKind] ?? 0) + 1;
    return { copies: r.copies, held: r.held, matched: items.length, kinds: count };
  }

  /**
   * Marks items as asked (a copy reached the clipboard). Keys that are not in the list any more are dropped from the
   * file, so it never grows. Research items are marked sent in the reader.
   *
   * @param keys - The item keys of the copy.
   * @returns How many were marked.
   */
  async markAsked(keys: readonly string[]): Promise<number> {
    const good = [...new Set(keys)].filter((k) => /^(?:design|research|deep|code):/.test(k) && BATCH_ID.test(k.split(":")[1] ?? ""));
    const [{ entries }, marks] = await Promise.all([this.entries(), this.d.load()]);
    const live = new Set(entries.map((e) => batchKey(e.item.kind, e.item.id)));
    const at = new Date((this.d.now ?? Date.now)()).toISOString();
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(marks)) if (live.has(k)) next[k] = v;
    const mine = good.filter((k) => live.has(k));
    const research: number[] = [];
    for (const k of mine) {
      if (k.startsWith("research:") || k.startsWith("deep:")) research.push(Number(k.split(":")[1]));
      else next[k] = at;
    }
    if (research.length) await this.d.markResearch?.(research.filter(Number.isInteger));
    await this.d.save(next);
    return mine.length;
  }
}
