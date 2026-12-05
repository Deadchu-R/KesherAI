/**
 * The PC's side of "Copy all for Gemini" (Roee, 5.12; shared design-batch.ts): lists the design tasks a Gemini agent could
 * take (the same queue as `kesher_next_design`, see design-queue.ts, but without its outbox cap), builds the batch
 * prompt in copies for a selection, and remembers which designs were already copied ("asked") so "only the waiting"
 * skips them. Everything is privacy-scanned with the outbox's scan. The asked marks are one small JSON file.
 */
import { buildDesignBatches, designRules, selectDesignRows, type DesignBatchCopy, type DesignBatchRow, type DesignBatchSelection, categoryOf, DESIGN_ID, REVISION_CATEGORY } from "@kesher/shared";
import { buildDesignQueue, REVISION_PREFIX, type DesignQueueInput } from "./design-queue.js";

/** The most designs one list holds (the queue's own order; more than this is never asked in one go). */
export const DESIGN_BATCH_LIST_MAX = 60;

/** Where the asked marks live and what the queue is built from. */
export interface DesignBatchDeps {
  /** The tasks, proposals and boards the design queue reads (the inbox, the design store, boards.json). */
  source: () => Promise<Pick<DesignQueueInput, "tasks" | "proposals" | "boards">>;
  /** True when a text holds something private (the outbox privacy scan). */
  leaks: (text: string) => boolean;
  /** The asked marks (`id` → ISO time). */
  load: () => Promise<Record<string, string>>;
  save: (marks: Record<string, string>) => Promise<void>;
  now?: () => number;
}

/** What the list shows. */
export interface DesignBatchList {
  rows: DesignBatchRow[];
  /** The categories present, in queue order, with how many designs each holds. */
  categories: Array<{ id: string; count: number }>;
}

/** What a build returns. */
export interface DesignBatchBuilt {
  copies: DesignBatchCopy[];
  /** Ids left out because their text is private. */
  held: string[];
  /** The designs the selection matched (before holding back). */
  matched: number;
}

/** The bulk-copy service. One instance per PC. */
export class DesignBatches {
  /** @param d - The queue's source, the privacy scan and where the asked marks are kept. */
  constructor(private readonly d: DesignBatchDeps) {}

  /** The queue's designs with their prompts, plus each one's category (a sent-back design is `rev`). */
  private async queue(): Promise<{ items: ReturnType<typeof buildDesignQueue>["designs"]; ending: string; category: Map<string, string> }> {
    const src = await this.d.source();
    const q = buildDesignQueue({ ...src, limit: DESIGN_BATCH_LIST_MAX });
    const category = new Map(src.tasks.map((t) => [t.id, t.category ?? categoryOf(t)] as const));
    return { items: q.designs, ending: q.ending, category };
  }

  /** @returns The list: every design the queue offers, with its category, whether it was copied before, and whether it is held back. */
  async list(): Promise<DesignBatchList> {
    const [q, marks] = await Promise.all([this.queue(), this.d.load()]);
    const rows = q.items.map((i): DesignBatchRow => {
      const asked = marks[i.id];
      return {
        id: i.id,
        screen: i.title.replace(/^KesherAI-D#\S+\s*/, "").slice(0, 120),
        category: i.id.startsWith(REVISION_PREFIX) ? REVISION_CATEGORY : (q.category.get(i.id) ?? ""),
        state: asked ? "asked" : "waiting",
        ...(asked ? { askedAt: asked } : {}),
        ...(this.d.leaks(`${i.title}\n${i.prompt}`) ? { held: true } : {}),
        chars: i.prompt.length,
      };
    });
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    return { rows, categories: [...counts].map(([id, count]) => ({ id, count })) };
  }

  /**
   * The batch prompt for a selection, in copies. Does not mark anything: the page marks a copy when it is copied
   * ({@link markAsked}), so a copy that never reached the clipboard is not counted.
   *
   * @param sel - What to take.
   * @param o - Optional limits (a smaller copy for a small window).
   * @throws When nothing matches or the shared rules hold something private.
   */
  async build(sel: DesignBatchSelection, o: { maxChars?: number; maxItems?: number } = {}): Promise<DesignBatchBuilt> {
    const [q, marks] = await Promise.all([this.queue(), this.d.load()]);
    const rows = q.items.map((i): DesignBatchRow => ({ id: i.id, screen: i.title, category: i.id.startsWith(REVISION_PREFIX) ? REVISION_CATEGORY : (q.category.get(i.id) ?? ""), state: marks[i.id] ? "asked" : "waiting", chars: i.prompt.length }));
    const picked = new Set(selectDesignRows(rows, sel).map((r) => r.id));
    if (!picked.size) throw new Error("No design task matches. Add one with ＋ Task › Design, or pick another group.");
    const items = q.items.filter((i) => picked.has(i.id));
    const r = buildDesignBatches(items, { rules: designRules(), leaks: this.d.leaks, ...(o.maxChars ? { maxChars: o.maxChars } : {}), ...(o.maxItems ? { maxItems: o.maxItems } : {}) });
    if (!r.copies.length) throw new Error("Every matching design holds something private, so none was copied.");
    return { copies: r.copies, held: r.held, matched: items.length };
  }

  /**
   * Marks designs as asked (a copy reached the clipboard). Ids that are not in the queue any more are dropped from the
   * file, so it never grows.
   *
   * @param ids - The designs of the copy.
   * @returns How many were marked.
   */
  async markAsked(ids: readonly string[]): Promise<number> {
    const good = [...new Set(ids)].filter((i) => DESIGN_ID.test(i));
    const [q, marks] = await Promise.all([this.queue(), this.d.load()]);
    const live = new Set(q.items.map((i) => i.id));
    const at = new Date((this.d.now ?? Date.now)()).toISOString();
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(marks)) if (live.has(k)) next[k] = v;
    let n = 0;
    for (const id of good) if (live.has(id)) { next[id] = at; n++; }
    await this.d.save(next);
    return n;
  }
}

