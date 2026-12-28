/**
 * What the cleaning runs report while they work (docs/DESIGN.md, "Cleaning progress"): caches (pc-clean.ts), the disk
 * manager's fixes and the automatic cleaning (disk-fix.ts), and the worktree cleanup. Reporting only: nothing here
 * chooses or deletes anything. Kept in memory, the latest run of each kind, so a page that is opened again finds it.
 */

/** Which cleaning a run is. */
export type CleanKind = "caches" | "disk" | "auto" | "worktrees";

/** Why something was left where it is. */
export type CleanKept = "in-use" | "too-new" | "link" | "program-open" | "refused" | "failed";

/** One place of a run. */
export interface CleanPlace {
  id: string;
  he: string;
  en: string;
  state: "waiting" | "now" | "done" | "skipped";
  /** Bytes deleted. */
  freed: number;
  /** Bytes moved to quarantine (not free yet). */
  moved: number;
  /** Files (or items) removed or moved. */
  files: number;
  /** How many were left, by reason. */
  kept: Partial<Record<CleanKept, number>>;
  /** The first message of what went wrong. */
  error?: string;
}

/** A run as the route answers it. */
export interface CleanRunView {
  id: number;
  kind: CleanKind;
  startedAt: number;
  endedAt?: number;
  /** The measured bytes of what was chosen; absent when not known (then the page shows no percent). */
  total?: number;
  /** The number of places or folders, when a count is the only measure (worktrees). */
  count?: number;
  freed: number;
  moved: number;
  files: number;
  places: CleanPlace[];
  /** The folder being cleaned now. */
  now?: string;
  /** False when the deleting happens where it cannot be followed (kesherd): no amounts until the end. */
  live: boolean;
  /** The run itself failed. */
  error?: string;
}

/** What a cleaner calls as it works. */
export interface CleanReport {
  /** Starts a place (the one before it is done). */
  place(id: string): void;
  /** The folder being cleaned. */
  at(path: string): void;
  /** Something went: deleted, or moved aside with `moved`. */
  removed(bytes: number, moved?: boolean): void;
  /** Something stayed. */
  kept(why: CleanKept, error?: string): void;
  /** The place's measured result, when it replaces the running sum. */
  settle(id: string, freed: number): void;
}

/** One cleaning run. */
export class CleanRun implements CleanReport {
  private current: CleanPlace | undefined;

  /** A run over `view`, the object the route answers. */
  constructor(private readonly view: CleanRunView, private readonly clock: () => number) {}

  /** Starts a place; the one before it is done. */
  place(id: string): void {
    this.close();
    this.current = this.view.places.find((p) => p.id === id);
    if (!this.current) this.view.places.push((this.current = emptyPlace({ id, he: id, en: id })));
    this.current.state = "now";
  }

  /** The folder being cleaned. */
  at(path: string): void {
    this.view.now = path;
  }

  /** Something was deleted, or moved aside. */
  removed(bytes: number, moved = false): void {
    const p = this.current;
    if (!p) return;
    p.files++;
    this.view.files++;
    if (moved) {
      p.moved += bytes;
      this.view.moved += bytes;
    } else {
      p.freed += bytes;
      this.view.freed += bytes;
    }
  }

  /** Something stayed where it is. */
  kept(why: CleanKept, error?: string): void {
    const p = this.current;
    if (!p) return;
    p.kept[why] = (p.kept[why] ?? 0) + 1;
    if (error) p.error ??= error.slice(0, 200);
  }

  /** The place's measured result replaces the running sum. */
  settle(id: string, freed: number): void {
    const p = this.view.places.find((x) => x.id === id);
    if (!p) return;
    this.view.freed += freed - p.freed;
    p.freed = freed;
  }

  /** The run's own totals, when the cleaner only says them at the end. */
  totals(freed: number, inUse: number): void {
    this.view.freed = freed;
    // Which place gave what is not known, so they are told as one.
    this.view.places = [{ ...emptyPlace({ id: "all", he: "כל המקומות שנבחרו", en: "The chosen places" }), state: "done", freed, kept: inUse ? { "in-use": inUse } : {} }];
  }

  /** Ends the run; `error` when it did not finish. */
  end(error?: string): void {
    if (this.view.endedAt !== undefined) return;
    this.close();
    for (const p of this.view.places) if (p.state === "waiting") p.state = "skipped";
    this.view.endedAt = this.clock();
    delete this.view.now;
    if (error) this.view.error = error.slice(0, 200);
  }

  private close(): void {
    const p = this.current;
    // A place where only things that stayed were seen was skipped.
    if (p) p.state = !p.files && !p.freed && !p.moved && (p.error !== undefined || p.kept["program-open"]) ? "skipped" : "done";
    this.current = undefined;
  }
}

const emptyPlace = (p: { id: string; he: string; en: string }): CleanPlace => ({ id: p.id, he: p.he, en: p.en, state: "waiting", freed: 0, moved: 0, files: 0, kept: {} });

/** The runs of this process. */
export class CleanRuns {
  private readonly latest = new Map<CleanKind, CleanRunView>();
  private next = 1;

  /** `clock` gives the time (tests replace it). */
  constructor(private readonly clock: () => number = Date.now) {}

  /**
   * Starts a run; it replaces the last one of its kind.
   *
   * @param kind - Which cleaning.
   * @param places - What was chosen.
   * @param size - The measured bytes or the count, when known; `live: false` when the work cannot be followed.
   */
  start(kind: CleanKind, places: Array<{ id: string; he: string; en: string }>, size: { total?: number; count?: number; live?: boolean } = {}): CleanRun {
    const view: CleanRunView = {
      id: this.next++,
      kind,
      startedAt: this.clock(),
      ...(size.total ? { total: size.total } : {}),
      ...(size.count ? { count: size.count } : {}),
      freed: 0,
      moved: 0,
      files: 0,
      places: places.map(emptyPlace),
      live: size.live !== false,
    };
    this.latest.set(kind, view);
    return new CleanRun(view, this.clock);
  }

  /** The latest run of each kind, newest first. */
  list(): CleanRunView[] {
    return [...this.latest.values()].sort((a, b) => b.id - a.id);
  }
}

/** The process's runs: the routes, the automatic cleaning and the inbox all report here. */
export const cleanRuns = new CleanRuns();

/**
 * A worktree cleanup's hooks for {@link import("./worktree-cleanup.js").cleanupWorktrees}: the folders are not
 * measured, so its progress is a count. Nothing is recorded until the first folder is about to go.
 *
 * @param count - How many the listing found, when known.
 * @param runs - Where the run is recorded.
 */
export function followWorktrees(count: number | undefined, runs: CleanRuns = cleanRuns) {
  let run: CleanRun | undefined;
  const failed = new Set<string>();
  return {
    onStart: (path: string) => {
      if (!run) {
        run = runs.start("worktrees", [{ id: "worktrees", he: "תיקיות עבודה של משימות", en: "Task work folders" }], count ? { count } : {});
        run.place("worktrees");
      }
      run.at(path);
    },
    removed: () => run?.removed(0),
    failed: (path: string, error: string) => {
      if (failed.has(path)) return;
      failed.add(path);
      run?.kept("in-use", error);
    },
    end: (error?: string) => run?.end(error),
  };
}
