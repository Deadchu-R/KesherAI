/**
 * The Gemini chat code lane as a view (shared gemini-code-view.ts): which tasks a Gemini chat agent holds, took or was
 * refused, the standing agent chats and when each last asked for a task, and the eligibility check shown before a task
 * is added by hand. Pure: the runner (inbox-runner.ts) gives it the tasks and what it saw of the agents.
 */
import { CHAT_CODE_STATES, chatCodeRowState, type ChatCodeAgent, type ChatCodeRow, type ChatCodeSeen, type ChatCodeView, type InboxTaskView } from "@kesher/shared";
import { chatCodeEligible, type ChatCodeTask } from "./chat-code.js";

/** The agent letters of the Gemini code chats (A to D are the research and design agents). */
export const CODE_AGENT_LETTERS = ["E", "F", "G", "H"] as const;

/** The most rows one view lists (the most recent finished ones go first inside their state). */
export const CHAT_CODE_ROWS = 40;

/** Finished rows older than this are not listed (ms). */
const FINISHED_MS = 7 * 86_400_000;

/** What the view is built from. */
export interface ChatCodeViewInput {
  tasks: readonly InboxTaskView[];
  /** The last thing seen of each agent letter (from the hub's lease events). */
  seen: Readonly<Record<string, ChatCodeSeen>>;
  /** Why nothing is offered now, if so. */
  blocked?: string;
  on: boolean;
  used: number;
  dailyCap: number;
  now: number;
}

/** Whether a task belongs in the lane: held or touched by a chat agent, or one a chat agent may take. */
function inLane(t: InboxTaskView): boolean {
  if (t.runBy === "gemini-chat" || t.chat) return true;
  return t.base === "origin/main" && chatCodeEligible({ ...(t as ChatCodeTask), status: t.status === "queued" ? "queued" : t.status }).ok;
}

/**
 * Builds the view.
 *
 * @param i - The tasks, the agents' last events, the switch and today's count.
 * @returns The view: tasks in display order (working states first, newest first inside one), at most {@link CHAT_CODE_ROWS}.
 */
export function buildChatCodeView(i: ChatCodeViewInput): ChatCodeView {
  const rows: ChatCodeRow[] = [];
  for (const t of i.tasks) {
    if (t.kind && t.kind !== "code") continue;
    if (!inLane(t)) continue;
    const state = chatCodeRowState(t);
    const at = t.endedAt ?? t.startedAt ?? t.addedAt;
    if ((state === "pushed" || state === "failed") && (!t.chat && t.runBy !== "gemini-chat")) continue;
    if ((state === "pushed" || state === "failed") && at !== undefined && i.now - at > FINISHED_MS) continue;
    const seen = t.chat?.agent ? i.seen[t.chat.agent] : undefined;
    const checks = t.checks?.length ? { ok: t.checks.filter((c) => c.ok).length, total: t.checks.length } : undefined;
    rows.push({
      id: t.id,
      title: t.title.slice(0, 200),
      state,
      tries: t.chat?.tries ?? 0,
      ...(t.chat?.agent ? { agent: t.chat.agent } : {}),
      ...(state === "reserved" && seen?.id && seen.id.replace(/-r2$/, "") === t.id && seen.until ? { until: seen.until } : {}),
      ...(t.runBy === "gemini-chat" && t.branch ? { branch: t.branch } : {}),
      ...(t.chat?.reason ? { reason: t.chat.reason } : {}),
      ...(checks ? { checks } : {}),
      ...(t.note && (state === "failed" || state === "refused") ? { note: t.note.slice(0, 300) } : {}),
      ...(at !== undefined ? { at } : {}),
    });
  }
  rows.sort((a, b) => CHAT_CODE_STATES.indexOf(a.state) - CHAT_CODE_STATES.indexOf(b.state) || (b.at ?? 0) - (a.at ?? 0));
  const tasks = rows.slice(0, CHAT_CODE_ROWS);
  const letters = [...new Set([...CODE_AGENT_LETTERS, ...Object.keys(i.seen)])].filter((l) => /^[A-H]$/.test(l)).sort();
  const agents: ChatCodeAgent[] = letters.map((letter) => {
    const s = i.seen[letter];
    const held = rows.find((r) => r.state === "reserved" && r.agent === letter);
    return {
      letter,
      state: held ? "holding" : s ? "idle" : "never",
      ...(s ? { lastSeenAt: s.at } : {}),
      ...(held ? { taskId: held.id, ...(held.until ? { until: held.until } : {}) } : {}),
    };
  });
  return { on: i.on, ...(i.blocked ? { blocked: i.blocked } : {}), used: i.used, dailyCap: i.dailyCap, agents, tasks, more: rows.length - tasks.length, at: i.now };
}

/** The fields of the "add a code task here" form. */
export interface ChatCodeFields {
  title: string;
  goal: string;
  check: string;
  paths: string[];
  maxFiles: number;
  risk: string;
}

/** The answer of the eligibility check: `ok`, or the reason in English and Hebrew. */
export type ChatCodeCheck = { ok: true } | { ok: false; why: string; whyHe: string };

/** A path or glob the form may name: relative, plain characters, no `..`, no drive letter, not `.git`. */
export function validChatPath(p: string): boolean {
  if (!/^[\w@+.*/-]{1,120}$/.test(p) || p.startsWith("/") || /^[a-z]:/i.test(p)) return false;
  return !p.split("/").some((s) => s === ".." || s === "." || s === "" || s.toLowerCase() === ".git");
}

/** Hebrew for the reasons {@link chatCodeEligible} and its guards give (unknown reasons are shown in English). */
const WHY_HE: Array<[RegExp, string]> = [
  [/only code tasks/, "רק משימות קוד עוברות לצ'אט"],
  [/not waiting/, "המשימה לא ממתינה"],
  [/only low-risk/, "רק משימות בסיכון נמוך עוברות לצ'אט"],
  [/more than \d+ files/, "יותר מדי קבצים (עד 4)"],
  [/only S\/M|only small|only S/, "רק משימות קטנות (S או M) עוברות לצ'אט"],
  [/no path limit/, "למשימה אין הגבלת נתיבים"],
  [/sensitive or unlimited/, "הנתיבים נוגעים באזור רגיש או בלתי מוגבל"],
  [/security topic/, "הטקסט מזכיר נושא אבטחה"],
  [/marked sensitive/, "המשימה סומנה כרגישה כשנכנסה"],
  [/hub, a connector or private data \(/, "הנתיבים נוגעים ב-hub, בקונקטור או במידע פרטי"],
  [/text is about private data/, "הטקסט עוסק במידע פרטי, בקונקטור או ב-hub"],
  [/already tried twice/, "צ'אט כבר ניסה פעמיים"],
  [/research and report/, "משימות מחקר לא עוברות לצ'אט"],
];

/**
 * The same eligibility as `kesher_next_code` ({@link chatCodeEligible}) for a task about to be added by hand, with the
 * form's own checks first (a title, a goal, plain relative paths) and the reason in both languages.
 *
 * @param f - The form's fields.
 * @param forbidden - The inbox's forbidden paths (a new task carries them).
 * @returns `ok`, or why not.
 */
export function checkChatCodeFields(f: ChatCodeFields, forbidden: readonly string[] = []): ChatCodeCheck {
  const no = (why: string, whyHe: string): ChatCodeCheck => ({ ok: false, why, whyHe });
  if (!f.title.trim()) return no("The task needs a title.", "למשימה צריכה להיות כותרת.");
  if (!f.goal.trim()) return no("The task needs a goal.", "למשימה צריכה להיות מטרה.");
  if (!f.paths.length) return no("Name the paths the diff may change.", "ציינו את הנתיבים שמותר לשנות.");
  const bad = f.paths.find((p) => !validChatPath(p));
  if (bad !== undefined) return no(`The path "${bad.slice(0, 60)}" is not allowed (relative, letters, digits and . _ - @ + * / only; no "..", no .git).`, `הנתיב "${bad.slice(0, 60)}" לא מותר (יחסי, אותיות, ספרות ו-. _ - @ + * / בלבד; בלי "..", בלי .git).`);
  if (/[\p{Cc}`$<>]/u.test(f.check)) return no("The check must be one line with no backtick, $, < or >.", "הבדיקה צריכה להיות שורה אחת בלי גרש הפוך, $, < או >.");
  const r = chatCodeEligible({ id: "new", title: f.title, goal: f.goal, kind: "code", status: "waiting", risk: f.risk, allowedPaths: f.paths, forbiddenPaths: [...forbidden], maxFiles: f.maxFiles, check: f.check });
  if (r.ok) return r;
  return no(r.why, WHY_HE.find(([re]) => re.test(r.why))?.[1] ?? r.why);
}
