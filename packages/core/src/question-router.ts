/**
 * The question router (task 0a): one question box is the front door. Step 0 is a rule-based classifier (no model at all)
 * that answers clear status questions straight from the inbox rows with a template, in Hebrew or English. What it cannot
 * place goes on: a small CPU-pool model, then a GPU model only if one is already loaded (never loaded or kept alive by
 * the router, never while a game runs), then a cloud provider for judgment questions. Code changes and decisions become
 * inbox tasks. Each route gets only the rows it needs, never the whole inbox.
 */

/** The routes, cheapest first. */
export type AskRoute = "rules" | "cpu" | "gpu" | "cloud" | "task";

/** What a question is about. */
export type AskIntent = "running" | "finished" | "stuck" | "queue" | "quota" | "task" | "code" | "decision" | "judgment" | "unclear";

/** The few task fields a status answer needs. */
export interface AskRow {
  id: string;
  title: string;
  status: string;
  runBy?: string;
}

/** The result of step 0. */
export interface AskClass {
  intent: AskIntent;
  lang: "he" | "en";
  /** Task ids named in the question. */
  ids: string[];
}

const TASK_ID = /\b(t\d{1,5}|r-\d{8}-\d+)\b/gi;
const RULES: Array<[AskIntent, RegExp]> = [
  ["quota", /quota|limit|usage|remaining|מכסה|מכסות|הגבלה|נשאר/i],
  ["stuck", /stuck|blocked|hung|failed|failing|error|תקוע|נתקע|נכשל|נכשלו|שגיאה/i],
  ["finished", /finish|finished|done|completed|נגמר|הסתיים|הסתיימו|סיים|בוצע|בוצעו/i],
  ["queue", /queue|waiting|pending|backlog|תור|ממתין|ממתינות|בהמתנה/i],
  ["running", /running|in progress|active|what.?s (going on|happening)|working on|רץ|רצות|רצים|פעיל|פעילות|בריצה|עובד על/i],
];
const CODE = /\b(add|fix|implement|refactor|change|build|create|write)\b|תוסיף|תתקן|תיקון|שנה|תבנה|תכתוב|תממש/i;
const DECIDE = /\b(decide|approve|choose|pick|merge|release|deploy)\b|תחליט|תאשר|תבחר|תמזג|תשחרר/i;
const JUDGE = /worth|should we|compare|versus|\bvs\b|better|pros|cons|כדאי|להשוות|השוואה|עדיף|האם/i;

/**
 * Step 0: classifies a question with keywords and patterns only. A task id wins; a code request or a judgment is not a
 * status question.
 *
 * @param q - The question.
 * @returns The intent, the language and the task ids named.
 */
export function classifyQuestion(q: string): AskClass {
  const lang = /[֐-׿]/.test(q) ? "he" : "en";
  const ids = [...new Set((q.match(TASK_ID) ?? []).map((x) => x.toLowerCase()))];
  if (ids.length) return { intent: "task", lang, ids };
  if (CODE.test(q)) return { intent: "code", lang, ids };
  if (DECIDE.test(q)) return { intent: "decision", lang, ids };
  if (JUDGE.test(q)) return { intent: "judgment", lang, ids };
  for (const [intent, re] of RULES) if (re.test(q)) return { intent, lang, ids };
  return { intent: "unclear", lang, ids };
}

const NAMES: Record<string, { he: string; en: string }> = {
  running: { he: "רצות עכשיו", en: "Running now" },
  finished: { he: "הסתיימו", en: "Finished" },
  stuck: { he: "תקועות או נכשלו", en: "Stuck or failed" },
  queue: { he: "בתור", en: "Waiting" },
};
const STATUSES: Record<string, string[]> = {
  running: ["running", "needs-approval"],
  finished: ["done", "partial"],
  stuck: ["failed", "deferred-quota"],
  queue: ["waiting", "queued"],
};
const SHOW = 8;

/**
 * The template answer of a status question, from the inbox rows only (no model).
 *
 * @param c - The step-0 class.
 * @param rows - The inbox rows (only id, title, status, runBy are read).
 * @returns The answer text, or undefined when step 0 cannot answer (quota needs its own data; unclear goes on).
 */
export function answerStatus(c: AskClass, rows: readonly AskRow[]): string | undefined {
  const he = c.lang === "he";
  if (c.intent === "task") {
    return c.ids
      .map((id) => {
        const r = rows.find((x) => x.id.toLowerCase() === id);
        return r ? `${r.id}: ${r.title} — ${r.status}${r.runBy ? ` (${r.runBy})` : ""}` : he ? `${id}: לא נמצאה` : `${id}: not found`;
      })
      .join("\n");
  }
  const want = STATUSES[c.intent];
  if (!want) return undefined;
  const hit = rows.filter((r) => want.includes(r.status));
  const head = `${NAMES[c.intent]![c.lang]}: ${hit.length}`;
  if (!hit.length) return head;
  const list = hit.slice(0, SHOW).map((r) => `• ${r.id}: ${r.title}${r.runBy ? ` (${r.runBy})` : ""}`);
  if (hit.length > SHOW) list.push(he ? `…ועוד ${hit.length - SHOW}` : `…and ${hit.length - SHOW} more`);
  return [head, ...list].join("\n");
}

/** What the router may use right now (the route fills it from the live services). */
export interface AskEnv {
  /** The CPU-pool classifier model is resident. */
  cpuReady: boolean;
  /** A GPU model is already loaded (the router never loads one). */
  gpuLoaded: boolean;
  /** A game is running: no GPU use at all. */
  gameRunning: boolean;
}

/** The route plan: where the question goes and why, shown to the user. */
export interface AskPlan {
  route: AskRoute;
  why: { he: string; en: string };
}

/**
 * Chooses the route of a class. Never loads anything: the GPU is used only if already loaded and no game runs.
 *
 * @param c - The step-0 class.
 * @param answered - Step 0 produced an answer.
 * @param env - What is available now.
 * @param stronger - The user tapped "ask a stronger model": skip to the cloud.
 * @returns The route and the reason.
 */
export function planRoute(c: AskClass, answered: boolean, env: AskEnv, stronger = false): AskPlan {
  if (stronger) return { route: "cloud", why: { he: "ביקשת מודל חזק יותר", en: "You asked for a stronger model" } };
  if (answered) return { route: "rules", why: { he: "שאלת סטטוס, נענתה מהנתונים בלי מודל", en: "Status question, answered from the data with no model" } };
  if (c.intent === "code" || c.intent === "decision") return { route: "task", why: { he: "שינוי קוד או החלטה: נהפך למשימה בתיבה", en: "A code change or a decision: becomes an inbox task" } };
  if (c.intent === "judgment") return { route: "cloud", why: { he: "שאלת שיקול דעת: ספק ענן", en: "A judgment question: cloud provider" } };
  if (env.cpuReady) return { route: "cpu", why: { he: "לא ברור לכללים: מודל קטן על המעבד", en: "Rules could not place it: small CPU model" } };
  if (env.gpuLoaded && !env.gameRunning) return { route: "gpu", why: { he: "מודל כרטיס מסך כבר טעון", en: "A GPU model is already loaded" } };
  return { route: "cloud", why: { he: "אין מודל מקומי זמין: ספק ענן", en: "No local model available: cloud provider" } };
}

/** One logged choice, for tuning misroutes (the question is cut to 80 characters). */
export interface AskLogEntry {
  at: number;
  intent: AskIntent;
  route: AskRoute;
  lang: "he" | "en";
  stronger: boolean;
  q: string;
}

/** The most rows a model route is given. */
export const CONTEXT_ROWS = 15;
/** What a model answers when the data does not hold the answer (the router then shows "not in the data"). */
export const NO_DATA = "NOT_IN_DATA";

const ACTIVE = ["running", "needs-approval", "failed", "partial", "deferred-quota", "waiting", "queued"];
const WORD = /[\p{L}\p{N}]{3,}/gu;

/**
 * The few rows a model may see: the tasks named, else the ones whose title shares a word with the question, else the
 * active ones, plus a one-line count per status. Never the whole inbox.
 *
 * @param c - The step-0 class.
 * @param q - The question.
 * @param rows - The inbox rows.
 * @returns The data text and the ids in it.
 */
export function contextFor(c: AskClass, q: string, rows: readonly AskRow[]): { text: string; ids: string[] } {
  const words = new Set((q.toLowerCase().match(WORD) ?? []));
  let pick = rows.filter((r) => c.ids.includes(r.id.toLowerCase()));
  if (!pick.length) pick = rows.filter((r) => (r.title.toLowerCase().match(WORD) ?? []).some((w) => words.has(w)));
  if (!pick.length) pick = rows.filter((r) => ACTIVE.includes(r.status));
  pick = pick.slice(0, CONTEXT_ROWS);
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const head = `Counts: ${[...counts].map(([k, v]) => `${k} ${v}`).join(", ") || "no tasks"}`;
  const lines = pick.map((r) => `${r.id} | ${r.status} | ${r.title.slice(0, 100)}${r.runBy ? ` | ${r.runBy}` : ""}`);
  return { text: [head, ...lines].join("\n"), ids: pick.map((r) => r.id) };
}

/**
 * The messages for a model route: the data and the question, with the rule never to guess.
 *
 * @param q - The question.
 * @param data - {@link contextFor}'s text.
 * @param open - A judgment question (the cloud route): general knowledge allowed, task facts only from the data.
 * @returns A system text and a user text.
 */
export function promptFor(q: string, data: string, open = false): { system: string; user: string } {
  const rule = open
    ? "Answer briefly. Facts about KesherAI tasks come only from the DATA; never invent a task, id or number."
    : `Answer ONLY from the DATA. If the DATA does not hold the answer, reply exactly ${NO_DATA}. Never invent a task, id, status or number.`;
  return { system: `You answer questions about a task inbox. ${rule} Reply in the language of the question, in at most 5 short lines.`, user: `DATA:\n${data}\n\nQUESTION: ${q}` };
}

/**
 * Checks a model's answer against the data (today's lead-chat CPU model invented a status report): empty, the
 * no-data marker, or a task id that is not in the data all reject it.
 *
 * @param text - The model's answer.
 * @param ids - The ids that were in the data.
 * @param open - Judgment answers may be free text, but still may not name an unknown task id.
 * @returns The cleaned answer, or undefined when it must not be shown.
 */
export function vetAnswer(text: string, ids: readonly string[], open = false): string | undefined {
  const t = text.trim();
  if (!t || (!open && t.includes(NO_DATA))) return undefined;
  const known = new Set(ids.map((x) => x.toLowerCase()));
  for (const m of t.match(TASK_ID) ?? []) if (!known.has(m.toLowerCase())) return undefined;
  return t.replace(new RegExp(NO_DATA, "g"), "").trim() || undefined;
}

/**
 * The inbox task a code change or a decision becomes.
 *
 * @param q - The question.
 * @returns Title and goal.
 */
export function taskFromQuestion(q: string): { title: string; goal: string } {
  const one = q.replace(/\s+/g, " ").trim();
  return { title: one.length > 80 ? `${one.slice(0, 77)}…` : one, goal: `${one}\n\n(Created from the question box.)` };
}
