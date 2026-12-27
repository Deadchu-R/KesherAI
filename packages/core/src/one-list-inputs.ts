import { isRealRun, MIN_PROVIDER_SAMPLES, WORK_SIZES, workRollup, planUnits, type PlanData, type WorkRollup, namesWorkItem, openWorkItems, sizePace, type OpenWorkItem, type RollupTask, type SizePace, type WorkSize, workItemLineOf, workListLines, itemCorrection, type ItemFactor, type InboxTaskView, type OneListItem, type OneListTask, type WorkListItem } from "@kesher/shared";
import { defaultLanes, etaAccuracy } from "./task-eta.js";
import { OWNER_HELD, taskSize } from "./task-inbox.js";

/** The board's tasks as the report reads them (the saved category, the text where a WORK_LIST anchor may be named). */
export function oneListTasksOf(tasks: readonly InboxTaskView[]): OneListTask[] {
  return tasks.map((t) => ({ id: t.id, title: t.title, notes: [t.goal, t.note].filter(Boolean).join("\n"), status: t.status, category: t.category }));
}

/** WORK_LIST items in the report's shape: the category is the number in the heading ("Backlog 12 – …"), else empty. */
export function oneListItemsOf(markdown: string): OneListItem[] {
  return workListLines(markdown, { partial: true }).map((i) => ({
    id: i.id,
    category: /^\s*(?:backlog\s+)?(0a2|0a|0b|0c|1[0-7]|[1-9])\b/i.exec(i.section)?.[1]?.toLowerCase() ?? "",
    status: i.status === "done" ? "done" : i.status === "doing" ? "partial" : "todo",
    title: i.title,
  }));
}

/**
 * The task cards' work-list line. Never waits: the list is read through git (a fetch), so it is read in the background,
 * only when a task names an item and at most every 10 minutes; until the first read a card has no line.
 *
 * @param read - Reads `docs/WORK_LIST.md`.
 * @returns For the tasks of one answer: each task's line, or undefined.
 */
export function workLineReader(read: () => Promise<string | undefined>, ttlMs = 10 * 60_000, now: () => number = Date.now): (tasks: readonly InboxTaskView[]) => (t: InboxTaskView) => string | undefined {
  let items: WorkListItem[] = [];
  let at: number | undefined;
  let reading = false;
  return (tasks) => {
    if (!reading && (at === undefined || now() - at >= ttlMs) && tasks.some(namesWorkItem)) {
      reading = true;
      void read()
        .then((md) => {
          if (md !== undefined) items = workListLines(md, { partial: true });
        })
        .catch(() => undefined)
        .finally(() => {
          at = now();
          reading = false;
        });
    }
    return (t) => workItemLineOf(t, items);
  };
}

/** The board's tasks as the whole-category rollup reads them. */
export function rollupTasksOf(tasks: readonly InboxTaskView[], runMinutes: ReadonlyMap<string, number>): RollupTask[] {
  return tasks.map((t) => ({ id: t.id, status: t.status, title: t.title, goal: t.goal, size: taskSize(t), provider: t.runBy, ...(t.note ? { note: t.note, waitsForOwner: t.note.startsWith(OWNER_HELD) } : {}), ...(t.category ? { category: t.category } : {}), ...(runMinutes.has(t.id) ? { runMinutes: runMinutes.get(t.id)! } : {}) }));
}

/** The finished tasks' real runs, each with its size and provider. */
function runsOf(tasks: readonly InboxTaskView[]): Array<{ provider: string; size: WorkSize; ms: number; steps?: number }> {
  return tasks.flatMap((t) => {
    if ((t.status !== "done" && t.status !== "partial") || !t.startedAt || !t.endedAt) return [];
    const run = { provider: t.runBy as string, size: taskSize(t), ms: t.endedAt - t.startedAt, ...(t.steps ? { steps: t.steps } : {}) };
    return isRealRun(run) ? [run] : [];
  });
}

/**
 * The measured pace per task size, over every provider and per provider (only the sizes it has enough runs of), from
 * the finished tasks' actual times. Read again on every call, so a finished task changes the next answer.
 */
export function paceOf(tasks: readonly InboxTaskView[]): { pace: Record<WorkSize, SizePace>; providers: Record<string, Partial<Record<WorkSize, SizePace>>> } {
  const runs = runsOf(tasks);
  const providers: Record<string, Partial<Record<WorkSize, SizePace>>> = {};
  for (const name of new Set(runs.map((r) => r.provider))) {
    const own = runs.filter((r) => r.provider === name);
    const sizes = WORK_SIZES.filter((s) => own.filter((r) => r.size === s).length >= MIN_PROVIDER_SAMPLES);
    if (sizes.length) {
      const all = sizePace(own);
      providers[name] = Object.fromEntries(sizes.map((s) => [s, all[s]]));
    }
  }
  return { pace: sizePace(runs), providers };
}

/**
 * The learned correction for work-list items, only for sizes whose pace is a guess: a measured pace is already made of
 * actual run times, so correcting it would count the same bias twice.
 */
function guessCorrection(pace: Record<WorkSize, SizePace>): ItemFactor {
  const learned = itemCorrection(etaAccuracy());
  return (size) => (pace[size].basis === "measured" ? 1 : learned(size));
}

/** The whole-category rollup of the board and the work list, with the pace measured from the same tasks. */
export function rollupOf(items: readonly OpenWorkItem[], tasks: readonly InboxTaskView[], eta: { runMinutes: ReadonlyMap<string, number>; accuracy?: { factor: number; runs: number } }, at: number): WorkRollup {
  const { pace, providers } = paceOf(tasks);
  return { ...workRollup(items, rollupTasksOf(tasks, eta.runMinutes), pace, at, providers, guessCorrection(pace)), ...(eta.accuracy ? { accuracy: eta.accuracy } : {}) };
}

/** What a deadline is planned from: the open units, the lanes and the Claude quota with its stop percents. */
export function planDataOf(items: readonly OpenWorkItem[], tasks: readonly InboxTaskView[], eta: { runMinutes: ReadonlyMap<string, number>; tasks: ReadonlyMap<string, { estMinutes: number }> }, claude: PlanClaude = {}): PlanData {
  const { pace, providers } = paceOf(tasks);
  const units = planUnits(items, rollupTasksOf(tasks, eta.runMinutes), pace, providers, new Map([...eta.tasks].map(([id, e]) => [id, e.estMinutes])), guessCorrection(pace));
  return { items: units, lanes: Object.fromEntries(units.map((u) => [u.provider, defaultLanes(u.provider)])), ...claude };
}

/** The measured Claude quota and the percents KesherAI stops at. */
export type PlanClaude = Pick<PlanData, "quota" | "ceilings" | "measuring">;

/**
 * The work list's open items, read and parsed at most every 10 minutes (the read goes through git). `now` never waits:
 * it gives the last items and reads again in the background. `fresh` waits for a read that is due.
 *
 * @param read - Reads `docs/WORK_LIST.md`.
 */
export function workItemsCache(read: () => Promise<string | undefined>, ttlMs = 10 * 60_000, now: () => number = Date.now): { now: () => OpenWorkItem[]; fresh: () => Promise<OpenWorkItem[]> } {
  let items: OpenWorkItem[] = [];
  let text: string | undefined;
  let at: number | undefined;
  let reading: Promise<void> | undefined;
  const refresh = (): Promise<void> | undefined => {
    if (reading || (at !== undefined && now() - at < ttlMs)) return reading;
    reading = read()
      .then((md) => {
        // The same text is not parsed again.
        if (md !== undefined && md !== text) {
          text = md;
          items = openWorkItems(md);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        at = now();
        reading = undefined;
      });
    return reading;
  };
  return {
    now: () => {
      void refresh();
      return items;
    },
    fresh: async () => {
      await refresh();
      return items;
    },
  };
}
