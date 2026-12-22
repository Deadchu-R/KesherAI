import { TASK_CATEGORIES, TASK_CATEGORY_NAMES, type TaskCategory } from "./task-category.js";

/** Where a roadmap category stands: research only, a ready spec, being built, or still needing research. */
export const ROADMAP_STATUSES = ["researched", "spec_ready", "in_progress", "needs_research"] as const;

/** One roadmap status tag. */
export type RoadmapStatus = (typeof ROADMAP_STATUSES)[number];

/** One roadmap entry: a priority (0a-0c) or a numbered category (1-15, plus 16 redesign and 17 future). */
export interface RoadmapEntry {
  /** The number as WORK_LIST writes it ("0a", "0b", "0c", "1" … "17"). */
  num: string;
  /** The task category id (task-category.ts) the entry maps to. */
  category: TaskCategory;
  /** Names in both languages. */
  name: { he: string; en: string };
  /** The status tag. */
  status: RoadmapStatus;
}

/** WORK_LIST number → task category id (the word ids are 11-17). */
const NUM_TO_CATEGORY: Array<[string, TaskCategory]> = [
  ["0a", "0a"], ["0b", "0b"], ["0c", "0c"],
  ["1", "1"], ["2", "2"], ["3", "3"], ["4", "4"], ["5", "5"], ["6", "6"], ["7", "7"], ["8", "8"], ["9", "9"], ["10", "10"],
  ["11", "engines"], ["12", "models"], ["13", "editors"], ["14", "study"], ["15", "platform"], ["16", "redesign"], ["17", "future"],
];

/** The status of each entry (a first assessment from WORK_LIST and RESEARCH_STATUS; change a tag here when the work moves). */
const STATUS: Record<string, RoadmapStatus> = {
  "0a": "in_progress", "0b": "in_progress", "0c": "spec_ready",
  "1": "in_progress", "2": "in_progress", "3": "in_progress", "4": "spec_ready", "5": "in_progress",
  "6": "researched", "7": "researched", "8": "in_progress", "9": "in_progress", "10": "in_progress",
  "11": "researched", "12": "in_progress", "13": "spec_ready", "14": "needs_research", "15": "in_progress",
  "16": "in_progress", "17": "needs_research",
};

/** The whole catalog, in the category order of WORK_LIST (0a, 0b, 0c, 1 … 17). */
export const ROADMAP_CATALOG: readonly RoadmapEntry[] = NUM_TO_CATEGORY.map(([num, category]) => ({
  num,
  category,
  name: TASK_CATEGORY_NAMES[category],
  status: STATUS[num]!,
}));

/**
 * Entries of the catalog, filtered.
 *
 * @param q - Optional filters: a status, a number prefix group ("0" = 0a-0c, "1-10", "11-15") or a number.
 * @returns The matching entries, in catalog order.
 */
export function queryRoadmap(q: { status?: RoadmapStatus; num?: string; group?: "priorities" | "1-10" | "11-15" } = {}): RoadmapEntry[] {
  return ROADMAP_CATALOG.filter((e) => {
    if (q.status && e.status !== q.status) return false;
    if (q.num && e.num !== q.num) return false;
    if (q.group) {
      const n = Number.parseInt(e.num, 10);
      const priority = /^0[abc]$/.test(e.num);
      if (q.group === "priorities") return priority;
      if (priority) return false;
      return q.group === "1-10" ? n >= 1 && n <= 10 : n >= 11 && n <= 15;
    }
    return true;
  });
}

/** The catalog as JSON text (for docs or an export). */
export function roadmapCatalogJson(): string {
  return JSON.stringify({ statuses: ROADMAP_STATUSES, entries: ROADMAP_CATALOG }, null, 2);
}

/** Whether a value is a roadmap status tag. */
export function isRoadmapStatus(v: unknown): v is RoadmapStatus {
  return typeof v === "string" && (ROADMAP_STATUSES as readonly string[]).includes(v);
}

/** Every task category id has an entry (checked by the test). */
export const ROADMAP_COVERS_ALL = TASK_CATEGORIES.every((c) => NUM_TO_CATEGORY.some(([, id]) => id === c));
