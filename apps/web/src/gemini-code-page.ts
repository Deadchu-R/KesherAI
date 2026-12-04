/**
 * Tasks › Gemini code: the web logic of the page (GeminiCodeTab.tsx), the same in the chat card. The PC builds the view
 * (packages/core/src/chat-code-view.ts); here are the words for each state, the links to a task's pull request or
 * branch, the form's fields and the chat tool's result. No React and no network, so it is tested on its own.
 */
import { parseChatCodeView, type AutonomyPr, type ChatCodeRowState, type ChatCodeView } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `gemini_code_status` chat tool sets. */
export const GEMINI_CODE_KIND = "gemini-code";

/** Hebrew and English. */
export interface Words {
  he: string;
  en: string;
}

/** What each state is called on the page. */
export const STATE_WORDS: Record<ChatCodeRowState, Words> = {
  waiting: { he: "ממתין לצ'אט של Gemini", en: "Waiting for a Gemini chat" },
  reserved: { he: "שמור לסוכן", en: "Reserved for an agent" },
  diff: { he: "התקבל שינוי", en: "Diff received" },
  checks: { he: "הבדיקות רצות", en: "Checks running" },
  pushed: { he: "הענף נדחף לסקירה", en: "Branch pushed for review" },
  refused: { he: "נדחה, מוצע שוב", en: "Refused, offered again" },
  failed: { he: "נכשל", en: "Failed" },
};

/**
 * How long ago a time was, in words.
 *
 * @param at - The time (ms).
 * @param now - Now (ms).
 */
export function agoWords(at: number, now: number): Words {
  const min = Math.max(0, Math.floor((now - at) / 60_000));
  if (min < 1) return { he: "עכשיו", en: "just now" };
  if (min < 60) return { he: `לפני ${min} ד׳`, en: `${min}m ago` };
  const h = Math.floor(min / 60);
  if (h < 48) return { he: `לפני ${h} ש׳`, en: `${h}h ago` };
  return { he: `לפני ${Math.floor(h / 24)} י׳`, en: `${Math.floor(h / 24)}d ago` };
}

/**
 * The link to open for a task: its pull request when the autonomy loop made one, else its branch on the same
 * repository (taken from a pull request's address); none when no pull request is known to say where the repository is.
 *
 * @param branch - The task's branch (`gem/<id>-<slug>`).
 * @param taskId - The task's id.
 * @param prs - The autonomy loop's pull requests.
 * @returns A GitHub address, or undefined.
 */
export function openLink(branch: string | undefined, taskId: string, prs: readonly Pick<AutonomyPr, "taskId" | "url">[]): string | undefined {
  const own = prs.find((p) => p.taskId === taskId && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(p.url));
  if (own) return own.url;
  const any = prs.map((p) => /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+)\/pull\/\d+$/.exec(p.url)?.[1]).find(Boolean);
  if (!any || !branch || !/^[\w./-]{1,200}$/.test(branch) || branch.includes("..")) return undefined;
  return `${any}/tree/${branch.split("/").map(encodeURIComponent).join("/")}`;
}

/** The form's fields as typed. */
export interface CodeForm {
  title: string;
  goal: string;
  check: string;
  /** One path or glob per line (or separated by commas or spaces). */
  paths: string;
  maxFiles: string;
  risk: string;
}

/** An empty form: low risk, two files. */
export const EMPTY_FORM: CodeForm = { title: "", goal: "", check: "", paths: "", maxFiles: "2", risk: "low" };

/**
 * The form as the API's body (paths split, the file count kept between 1 and 4).
 *
 * @param f - The fields as typed.
 */
export function formBody(f: CodeForm): { title: string; goal: string; check: string; paths: string[]; maxFiles: number; risk: string } {
  const n = Math.round(Number(f.maxFiles));
  return {
    title: f.title.trim(),
    goal: f.goal.trim(),
    check: f.check.trim(),
    paths: [...new Set(f.paths.split(/[\s,]+/).map((p) => p.trim()).filter(Boolean))].slice(0, 20),
    maxFiles: Number.isFinite(n) ? Math.min(60, Math.max(1, n)) : 1,
    risk: f.risk,
  };
}

/** The one-line summary for the chat card. */
export function gcodeLine(v: ChatCodeView): Words {
  if (!v.on) return { he: "כבוי (הגדרות › תיבת משימות)", en: "Off (Settings › Task inbox)" };
  const n = (s: ChatCodeRowState) => v.tasks.filter((t) => t.state === s).length;
  const active = n("reserved") + n("diff") + n("checks");
  return {
    he: `${n("waiting")} ממתינות · ${active} בעבודה · ${n("pushed")} נדחפו${n("refused") ? ` · ${n("refused")} נדחו` : ""}`,
    en: `${n("waiting")} waiting · ${active} in progress · ${n("pushed")} pushed${n("refused") ? ` · ${n("refused")} refused` : ""}`,
  };
}

/** @returns The Gemini code item a successful `gemini_code_status` step made (data kept as JSON), or undefined. */
export function gcodeFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "gemini_code_status" || !ok || extra?.surface?.kind !== GEMINI_CODE_KIND) return undefined;
  const d = parseChatCodeView(extra.surface.data);
  return d ? { kind: GEMINI_CODE_KIND, id: `gcode-${d.at}`, title: "Gemini code", data: JSON.stringify(d) } : undefined;
}
