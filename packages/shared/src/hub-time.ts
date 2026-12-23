/**
 * The time left as the PC sends it to its owner's phones and hub pages (a sealed snapshot): the whole-category rollup
 * with its ranges, and what a typed deadline is planned from. Numbers and category names only, no task text.
 */
import type { PlanData } from "./eta-plan.js";
import type { CategoryPlanItem, WorkRollup, WorkRow } from "./work-estimate.js";

/** Items with the same category, provider and times, as one entry. */
type Group = [category: string, provider: string, minutes: number, minutes90: number, flags: number, count: number, id: string];

/** {@link PlanData} with the items grouped. */
export interface HubPlan {
  groups: Group[];
  lanes: PlanData["lanes"];
  quota?: PlanData["quota"];
  ceilings?: PlanData["ceilings"];
  measuring?: PlanData["measuring"];
}

/** One PC's snapshot. */
export interface HubTimeLeft {
  rollup: WorkRollup;
  /** Absent: it did not fit in one message. */
  plan?: HubPlan;
}

/** The plain text one snapshot may hold (to fit the sealed size limit). */
export const HUB_TIME_CHARS = 10_000;

const tenth = (n: number): number => Math.round(n * 10) / 10;

/** Equal items next to each other become one entry; with `all`, equal items anywhere (the order then matters less). */
function group(items: readonly CategoryPlanItem[], all: boolean): Group[] {
  const out: Group[] = [];
  const seen = new Map<string, Group>();
  let last = "";
  for (const i of items) {
    const g: Group = [i.category, i.provider, tenth(i.minutes), tenth(i.minutes90 ?? i.minutes), (i.running ? 1 : 0) + (i.noTask ? 2 : 0), 1, i.id.slice(0, 24)];
    const key = g.slice(0, 5).join("|");
    const same = all ? seen.get(key) : key === last ? out.at(-1) : undefined;
    if (same) same[5]++;
    else {
      out.push(g);
      seen.set(key, g);
    }
    last = key;
  }
  return out;
}

/**
 * The snapshot to send; over {@link HUB_TIME_CHARS} it groups the items harder, then leaves the planner data out.
 *
 * @param rollup - Every category's time.
 * @param plan - What a deadline is planned from.
 */
export function packTimeLeft(rollup: WorkRollup, plan?: PlanData): HubTimeLeft {
  if (plan) {
    const { items, ...rest } = plan;
    for (const all of [false, true]) {
      const snap = { rollup, plan: { ...rest, groups: group(items, all) } };
      if (JSON.stringify(snap).length <= HUB_TIME_CHARS) return snap;
    }
  }
  return { rollup };
}

/** The planner's data back from a snapshot. */
export function unpackPlan(p: HubPlan): PlanData {
  const { groups, ...rest } = p;
  const items = groups.flatMap(([category, provider, minutes, minutes90, flags, count, id], n) =>
    Array.from({ length: Math.min(count, 2000) }, (_, k) => ({ id: count === 1 ? id : `${n}.${k}`, category, provider, minutes, minutes90, ...(flags & 1 ? { running: true } : {}), ...(flags & 2 ? { noTask: true } : {}) })),
  );
  return { ...rest, items };
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const isRow = (x: unknown): x is WorkRow => isObj(x) && typeof x.category === "string" && isObj(x.items) && ["estMinutes", "highMinutes", "tasks", "taskMinutes", "itemMinutes", "waiting", "variance", "p90Sum", "open"].every((k) => typeof x[k] === "number");

/** A received snapshot with the shape the page draws, or null. */
export function cleanTimeLeft(rollup: unknown, plan: unknown): HubTimeLeft | null {
  if (!isObj(rollup) || !Array.isArray(rollup.categories) || !rollup.categories.every(isRow) || !isRow(rollup.total)) return null;
  const ok = isObj(plan) && isObj(plan.lanes) && Array.isArray(plan.groups) && plan.groups.every((g) => Array.isArray(g) && typeof g[0] === "string" && typeof g[1] === "string" && typeof g[2] === "number" && typeof g[5] === "number");
  return { rollup: rollup as unknown as WorkRollup, ...(ok ? { plan: plan as unknown as HubPlan } : {}) };
}
