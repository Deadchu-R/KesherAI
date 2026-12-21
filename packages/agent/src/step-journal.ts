/** One journal record: a step is logged "started" before dispatch, then "done" or "failed" after it. */
export interface JournalEntry {
  /** The step's id. */
  id: string;
  /** The tool or action name. */
  action: string;
  /** The state of the step. */
  state: "started" | "done" | "failed" | "uncertain" | "reconciled";
  /** Time of the record (ms since epoch). */
  at: number;
  /** Evidence text (a fresh observation) for "reconciled" and "done" entries. */
  evidence?: string;
}

/**
 * An append-only journal of steps. A step is written as "started" BEFORE it is dispatched; if the process dies
 * mid-action, the journal holds a "started" with no end, which on reload becomes "uncertain" (we do not know if the
 * action took effect). An uncertain step must be reconciled with fresh evidence before the run may complete.
 */
export class StepJournal {
  private entries: JournalEntry[] = [];

  /**
   * Rebuilds a journal from its saved lines (one JSON entry per line).
   *
   * @param lines - The lines written by `serialize` (bad lines are skipped).
   * @returns The journal, with every unfinished "started" step marked "uncertain".
   */
  static load(lines: string[]): StepJournal {
    const j = new StepJournal();
    for (const line of lines) {
      try {
        const e = JSON.parse(line) as JournalEntry;
        if (e && typeof e.id === "string") j.entries.push(e);
      } catch {
        /* a torn last line from a crash is ignored */
      }
    }
    for (const id of j.ids()) {
      const last = j.last(id);
      if (last?.state === "started") j.entries.push({ id, action: last.action, state: "uncertain", at: Date.now() });
    }
    return j;
  }

  /**
   * Logs a step before it is dispatched.
   *
   * @param id - The step id.
   * @param action - The action name.
   * @param at - The time (default now).
   * @returns The line to persist before dispatching.
   */
  begin(id: string, action: string, at = Date.now()): string {
    return this.push({ id, action, state: "started", at });
  }

  /**
   * Logs a step's end.
   *
   * @param id - The step id.
   * @param ok - Whether the action reported success.
   * @param evidence - What was observed afterwards.
   * @returns The line to persist.
   */
  finish(id: string, ok: boolean, evidence?: string): string {
    return this.push({ id, action: this.last(id)?.action ?? "", state: ok ? "done" : "failed", at: Date.now(), evidence });
  }

  /**
   * Settles an uncertain step with a fresh observation of the real state.
   *
   * @param id - The uncertain step's id.
   * @param evidence - The fresh observation (must not be empty).
   * @returns The line to persist, or null when the step is not uncertain or the evidence is empty.
   */
  reconcile(id: string, evidence: string): string | null {
    const last = this.last(id);
    if (last?.state !== "uncertain" || !evidence.trim()) return null;
    return this.push({ id, action: last.action, state: "reconciled", at: Date.now(), evidence });
  }

  /**
   * The steps still uncertain.
   *
   * @returns Their ids.
   */
  uncertain(): string[] {
    return this.ids().filter((id) => this.last(id)?.state === "uncertain");
  }

  /**
   * Evidence gate for completing a run: no step may be uncertain or still in flight.
   *
   * @returns Whether the run may be marked complete, and why not.
   */
  canComplete(): { ok: boolean; reason?: string } {
    const open = this.ids().filter((id) => {
      const s = this.last(id)?.state;
      return s === "uncertain" || s === "started";
    });
    return open.length ? { ok: false, reason: `Unreconciled steps (observe the real state first): ${open.join(", ")}` } : { ok: true };
  }

  /**
   * The journal as lines to save.
   *
   * @returns One JSON line per entry.
   */
  serialize(): string[] {
    return this.entries.map((e) => JSON.stringify(e));
  }

  private push(e: JournalEntry): string {
    this.entries.push(e);
    return JSON.stringify(e);
  }

  private ids(): string[] {
    return [...new Set(this.entries.map((e) => e.id))];
  }

  private last(id: string): JournalEntry | undefined {
    for (let i = this.entries.length - 1; i >= 0; i--) if (this.entries[i]!.id === id) return this.entries[i];
    return undefined;
  }
}
