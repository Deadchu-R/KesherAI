/**
 * Three settings pages as chat surfaces (Roee 28.11: every page also works inside the chat): the Updates page
 * (installed version, the wait for a free moment, the last rollback), Tasks › Code's autonomy (the four PR counts, the
 * auto-merge rule, the self-release) and Settings › Task inbox's "move tasks that wait too long". This file holds what
 * they share without React or network, so it is tested on its own: the data kinds the chat tools set, which tool step
 * opens which surface, the four states of a card, and the words the cards and panels show.
 */
import type { AutomergePolicyView, AutonomySettings, AutonomyView, ReleaseMode } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The surface data kind each read-only chat tool sets (packages/core/src/status-surface-tools.ts), keyed by tool. */
export const STATUS_TOOL_KIND = {
  app_update_status: "app-updates",
  my_screen: "my-screen",
  autonomy_status: "autonomy",
  stale_move_status: "stale-move",
  limit_fallback_status: "limit-fallback",
  dispatcher_status: "dispatcher",
  agent_board_status: "agent-board",
  logs_status: "logs",
  own_network_status: "own-network",
  processor_status: "processor",
  device_target_status: "device-target",
  schedule_status: "schedule",
  computer_help_status: "computer-help",
  question_box: "question-box",
  stuck_stop_status: "stuck-stop",
  task_sensitivity_status: "task-sensitivity",
  step_permissions_status: "step-permissions",
  autonomy_budget_status: "autonomy-budget",
  light_jobs_status: "light-jobs",
  sites_status: "sites",
} as const;

/** One of the three surfaces' data kinds (also its surface id). */
export type StatusKind = (typeof STATUS_TOOL_KIND)[keyof typeof STATUS_TOOL_KIND];

/** The English titles of the items (the cards show the owner's language themselves). */
const TITLE: Record<StatusKind, string> = { "task-sensitivity": "Sensitive tasks", "stuck-stop": "Stop what is stuck", "step-permissions": "Agent approvals and permissions", "autonomy-budget": "Autonomy budget", "light-jobs": "Small-model light jobs", sites: "Sites", "app-updates": "Updates", autonomy: "Code autonomy", "stale-move": "Tasks waiting too long", "limit-fallback": "Limit fallback", dispatcher: "Task dispatcher", "agent-board": "All agents", logs: "Logs", "own-network": "My Tailscale network", processor: "Models in memory", "device-target": "Where heavy work runs", schedule: "Autonomous work hours", "computer-help": "After a Windows update", "question-box": "Question box", "my-screen": "My screen" };

/**
 * The waiting tasks the dispatcher has placed, in its order (rank 1 first), at most `max` of them.
 *
 * @param tasks - The inbox's tasks (only those with an `order` count: waiting ones while the dispatcher is on).
 * @param max - How many to keep.
 */
export function rankedWaiting<T extends { order?: { rank: number } }>(tasks: readonly T[], max: number): T[] {
  return tasks.filter((t) => t.order).sort((a, b) => a.order!.rank - b.order!.rank).slice(0, Math.max(0, max));
}

/**
 * The chat item a step of one of the three tools opens, or undefined when the step is another tool, failed, is for
 * the other surface, or has no read time.
 *
 * @param kind - The surface asking (its data kind).
 * @param tool - The step's tool name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data (`{ kind, data: { at } }`).
 */
export function statusFromResult(kind: StatusKind, tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (!ok || (STATUS_TOOL_KIND as Record<string, string>)[tool] !== kind || extra?.surface?.kind !== kind) return undefined;
  const raw = extra.surface.data as { at?: unknown; which?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  if (at === undefined) return undefined;
  // The schedule surface shows one of four schedules (update, quiet or unload hours carry `which`; the first one has none).
  const which = kind === "schedule" && (raw?.which === "updates" || raw?.which === "quiet" || raw?.which === "unload") ? raw.which : undefined;
  return which ? { kind, id: `${kind}-${which}-${at}`, title: which === "updates" ? "Update hours" : which === "unload" ? "Model unload hours" : "Quiet hours", data: JSON.stringify({ at, which }) } : { kind, id: `${kind}-${at}`, title: TITLE[kind], data: JSON.stringify({ at }) };
}

/** The four states every card and panel shows. */
export type LoadState = "loading" | "error" | "empty" | "done";

/**
 * Which of the four states to show.
 *
 * @param data - What the server answered (null: no answer yet).
 * @param error - The last error message ("" or undefined: none).
 * @param empty - Whether the answer has nothing to show.
 */
export function loadState(data: unknown, error: string | undefined, empty: boolean): LoadState {
  if (error && data == null) return "error";
  if (data == null) return "loading";
  return empty ? "empty" : "done";
}

/** How long a rollback stays on the Updates page and its card (as UpdatesPage.tsx). */
export const ROLLBACK_SHOW_MS = 14 * 86_400_000;

/** The update guard's last rollback, as `GET /api/updates/ready` sends it. */
export interface RollbackInfo {
  from: string;
  to: string;
  at: number;
  reason: string;
  reinstalled: boolean;
}

/**
 * The last rollback when it is recent enough to show, else undefined.
 *
 * @param last - The guard's last rollback.
 * @param now - The clock (ms).
 */
export function recentRollback(last: RollbackInfo | undefined, now: number): RollbackInfo | undefined {
  return last && now - last.at < ROLLBACK_SHOW_MS ? last : undefined;
}

/** The autonomy loop's four counts (the Code tab's top row). */
export interface AutonomyCounts {
  open: number;
  ci: number;
  merged: number;
  waiting: number;
}

/**
 * The four counts of the PR list: open (waiting for Roee, CI checking or fixing), CI running on an open PR, merged, and
 * waiting for Roee.
 *
 * @param prs - The loop's PRs.
 */
export function autonomyCounts(prs: AutonomyView["prs"]): AutonomyCounts {
  const ended = (s: string) => s === "merged" || s === "closed";
  return {
    open: prs.filter((p) => !ended(p.stage)).length,
    ci: prs.filter((p) => p.ci === "pending" && !ended(p.stage)).length,
    merged: prs.filter((p) => p.stage === "merged").length,
    waiting: prs.filter((p) => p.stage === "needs-roee").length,
  };
}

/** The tries the loop makes to get a reviewer's verdict for a PR that only lacks one (autonomy.ts, REVIEW_MAX_TRIES). */
const REVIEW_TRIES = 3;

/** The loop's fixed reasons, in both languages (autonomy.ts). */
const WHY_WORDS: Record<string, { he: string; en: string }> = {
  "the branch changed after it was checked": { he: "הענף השתנה אחרי הבדיקה", en: "The branch changed after it was checked" },
  "a renamed file or an unusual file name": { he: "קובץ ששמו שונה, או שם קובץ חריג", en: "A renamed file or an unusual file name" },
  "no list of changed files": { he: "אין רשימה של הקבצים שהשתנו", en: "No list of changed files" },
  "the change is too large to check as a whole": { he: "השינוי גדול מדי לבדיקה בשלמותו", en: "The change is too large to check as a whole" },
};

/**
 * What the review list says for a reason of a PR: the bare "no review" becomes a plain sentence (waiting for a model at
 * night, or none answered after the tries); other reasons, including the reviewer's one-line verdict, show as they are.
 *
 * @param why - One reason of the PR.
 * @param tries - Re-review passes tried so far.
 */
export function whyWords(why: string, tries = 0): Words {
  const known = WHY_WORDS[why];
  if (known) return known;
  if (why !== "no review") return { he: why, en: why };
  return tries >= REVIEW_TRIES
    ? { he: `אף מודל לא ענה אחרי ${tries} ניסיונות: סקירה ידנית`, en: `No model answered after ${tries} tries: review it yourself` }
    : { he: "מחכה לסקירה של מודל (נבדק שוב בשעות העבודה העצמאית)", en: "Waiting for a model's review (asked again in the autonomous hours)" };
}

/** How many PRs are stale (open over 14 days with failed CI): what "Close all stale" would close. */
export function staleCount(prs: AutonomyView["prs"]): number {
  return prs.filter((p) => p.stale).length;
}

/** A text in both languages. */
export interface Words {
  he: string;
  en: string;
}

/**
 * The auto-merge rule in one line.
 *
 * @param s - The loop's settings.
 */
export function autoMergeRule(s: AutonomySettings): Words {
  if (!s.autoMerge) return { he: "מיזוג לבד כבוי: כל בקשת מיזוג מחכה לך.", en: "Merging by itself is off: every pull request waits for you." };
  return { he: `מיזוג לבד: עד ${s.maxFiles} קבצים ו-${s.maxLines} שורות, CI ירוק וסקירה תקינה.`, en: `Merges by itself: ≤${s.maxFiles} files, ≤${s.maxLines} lines, CI green, review ok.` };
}

/**
 * The repository's `.kesher/automerge.yml` in one line (task r-20261205-66): its limits and paths, which only tighten
 * the settings, or why it could not be read (auto-merge is then off).
 *
 * @param p - The policy's view; undefined when the repository has none.
 * @returns The line, or undefined without a policy file.
 */
export function policyLine(p: AutomergePolicyView | undefined): Words | undefined {
  if (!p) return undefined;
  if (p.error) return { he: `${p.file} לא נקרא (${p.error}): מיזוג לבד עצר עד שיתוקן.`, en: `${p.file} could not be read (${p.error}): merging by itself stopped until it is fixed.` };
  const list = (a: string[]) => a.slice(0, 4).join(", ") + (a.length > 4 ? ` +${a.length - 4}` : "");
  const only = p.allowedPaths.length ? { he: `, רק ב-${list(p.allowedPaths)}`, en: `, only in ${list(p.allowedPaths)}` } : { he: "", en: "" };
  const not = p.forbiddenPaths.length ? { he: `, לא ב-${list(p.forbiddenPaths)}`, en: `, not in ${list(p.forbiddenPaths)}` } : { he: "", en: "" };
  return {
    he: `מדיניות הריפו (${p.file}): עד ${p.maxFiles} קבצים ו-${p.maxLines} שורות${only.he}${not.he}. הגבול המחמיר מבין השניים קובע.`,
    en: `Repository policy (${p.file}): ≤${p.maxFiles} files, ≤${p.maxLines} lines${only.en}${not.en}. The stricter limit wins.`,
  };
}

/** The self-release modes' names. */
export const RELEASE_MODE: Record<ReleaseMode, Words> = { off: { he: "כבוי", en: "Off" }, "dry-run": { he: "ניסיון בלבד", en: "Dry run" }, on: { he: "אמיתי", en: "On" } };

/**
 * The self-release in one line: its mode, why it waits (a rollback), what is building, or the last plan.
 *
 * @param v - The loop's view.
 */
export function releaseLine(v: Pick<AutonomyView, "settings" | "plan" | "releaseWatch" | "releaseHold" | "mergedSinceRelease">): Words {
  const mode = RELEASE_MODE[v.settings.release];
  const head = { he: `גרסה אוטומטית: ${mode.he}`, en: `Self-release: ${mode.en}` };
  const tail: Words | undefined = v.settings.release === "off" ? undefined
    : v.releaseHold ? { he: `מחכה: ${v.releaseHold}`, en: `On hold: ${v.releaseHold}` }
    : v.releaseWatch ? { he: `${v.releaseWatch.version} ${v.releaseWatch.state === "pending" ? "נבנית" : v.releaseWatch.state === "success" ? "יצאה" : "נכשלה"}`, en: `${v.releaseWatch.version} ${v.releaseWatch.state === "pending" ? "building" : v.releaseWatch.state === "success" ? "out" : "failed"}` }
    : v.plan ? (v.plan.result === "dry-run" ? { he: `ניסיון: הייתה יוצאת ${v.plan.version}`, en: `Dry run: would release ${v.plan.version}` } : v.plan.result === "pushed" ? { he: `יצאה ${v.plan.version}`, en: `Released ${v.plan.version}` } : { he: "הניסיון האחרון נכשל", en: "The last try failed" })
    : { he: `${v.mergedSinceRelease} מוזגו מאז הגרסה האחרונה`, en: `${v.mergedSinceRelease} merged since the last release` };
  return tail ? { he: `${head.he} · ${tail.he}`, en: `${head.en} · ${tail.en}` } : head;
}
