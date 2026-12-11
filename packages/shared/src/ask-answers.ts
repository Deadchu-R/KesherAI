/**
 * The answers log of asks answered away from the screen (WORK_LIST 0c, watch approvals; research
 * docs/research/gemini/gemini-2026-11-30-approvals-from-a-wear-os-watch.md, step 5 "audit log"): every tap on an ask
 * notification's one-time button (Approve / Deny, Run / Not now, an option, Stop task), from the watch, the phone app or
 * an ntfy notification, is kept with when, from where, which device, how risky the ask was and what was answered.
 *
 * Pure parts shared by the server (packages/core/src/ask-answers.ts keeps the file), the page (Settings › Watch and the
 * chat's watch card) and the chat tool. Nothing here keeps the step's text or an answer's words: only the ask's safe
 * one-line title (already made safe by ask-note.ts askQuestionLine).
 */

/** What was answered. */
export type AskAnswerKind = "approve" | "deny" | "run" | "not-now" | "answer" | "stop";

/** Where the tap came from: the watch app, the phone app's notification, an ntfy notification, or not known. */
export type AskAnswerVia = "watch" | "phone" | "ntfy" | "other";

/** One answer as kept. */
export interface AskAnswerRecord {
  /** When (ms since 1970). */
  at: number;
  kind: AskAnswerKind;
  via: AskAnswerVia;
  /** The paired device's name the request came with (the phone app; a watch answers through its phone). */
  device?: string;
  /** "high": a high-risk ask (only its Deny can come from a watch). */
  risk: "high" | "normal";
  /** The ask's safe title (at most {@link ASK_ANSWER_TITLE_MAX} characters). */
  title: string;
  /** False: the ask had been answered elsewhere a moment before, so this tap changed nothing. */
  ok: boolean;
}

/** The most answers kept. */
export const ASK_ANSWERS_MAX = 50;
/** The longest title kept. */
export const ASK_ANSWER_TITLE_MAX = 80;
/** Answers older than this (30 days) are dropped. */
export const ASK_ANSWERS_DAYS = 30;

const KINDS: readonly AskAnswerKind[] = ["approve", "deny", "run", "not-now", "answer", "stop"];
const VIAS: readonly AskAnswerVia[] = ["watch", "phone", "ntfy", "other"];

/**
 * The `via` a button's request named (`?via=watch` from the phone app's watch bridge, `?via=ntfy` in ntfy's button
 * addresses); anything else is not trusted as a name and counts by whether a paired device sent it.
 *
 * @param raw - The `via` query value (may be missing or anything).
 * @param paired - The request came with a paired device's key (the phone app).
 */
export function askAnswerVia(raw: unknown, paired: boolean): AskAnswerVia {
  if (raw === "watch" && paired) return "watch";
  if (raw === "ntfy") return "ntfy";
  return paired ? "phone" : "other";
}

/**
 * Keeps only well-formed answers, newest first, at most {@link ASK_ANSWERS_MAX}, none older than
 * {@link ASK_ANSWERS_DAYS} days (a saved file may be old or edited by hand).
 *
 * @param raw - What was read from the file.
 * @param now - The time (ms).
 */
export function cleanAskAnswers(raw: unknown, now = Date.now()): AskAnswerRecord[] {
  if (!Array.isArray(raw)) return [];
  const oldest = now - ASK_ANSWERS_DAYS * 86_400_000;
  const out: AskAnswerRecord[] = [];
  for (const r of raw as Array<Partial<AskAnswerRecord> | null>) {
    if (!r || typeof r !== "object") continue;
    if (typeof r.at !== "number" || !Number.isFinite(r.at) || r.at < oldest) continue;
    if (!KINDS.includes(r.kind as AskAnswerKind) || !VIAS.includes(r.via as AskAnswerVia)) continue;
    out.push({
      at: r.at,
      kind: r.kind as AskAnswerKind,
      via: r.via as AskAnswerVia,
      ...(typeof r.device === "string" && r.device.trim() ? { device: r.device.trim().slice(0, 40) } : {}),
      risk: r.risk === "high" ? "high" : "normal",
      title: typeof r.title === "string" ? r.title.slice(0, ASK_ANSWER_TITLE_MAX) : "",
      ok: r.ok !== false,
    });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, ASK_ANSWERS_MAX);
}

const KIND_WORDS: Record<AskAnswerKind, readonly [he: string, en: string]> = {
  approve: ["אושר", "Approved"],
  deny: ["נדחה", "Denied"],
  run: ["הורץ", "Run"],
  "not-now": ["לא עכשיו", "Not now"],
  answer: ["נענה", "Answered"],
  stop: ["המשימה נעצרה", "Task stopped"],
};

const VIA_WORDS: Record<AskAnswerVia, readonly [he: string, en: string]> = {
  watch: ["מהשעון", "from the watch"],
  phone: ["מהטלפון", "from the phone"],
  ntfy: ["מהתראת ntfy", "from an ntfy notification"],
  other: ["מקישור", "from a link"],
};

/**
 * The answer in words: "Approved from the watch" / "אושר מהשעון" (and "already answered" when it changed nothing).
 *
 * @param r - The answer.
 * @param lang - The language.
 */
export function askAnswerLine(r: Pick<AskAnswerRecord, "kind" | "via" | "ok">, lang: "he" | "en"): string {
  const i = lang === "he" ? 0 : 1;
  const line = `${KIND_WORDS[r.kind][i]} ${VIA_WORDS[r.via][i]}`;
  if (r.ok) return line;
  return lang === "he" ? `${line} (כבר נענה קודם)` : `${line} (already answered)`;
}

/**
 * The answers in a few lines for the chat tool's output (English, newest first).
 *
 * @param list - The answers, newest first.
 * @param max - How many lines at most.
 */
export function askAnswersText(list: AskAnswerRecord[], max = 10): string {
  if (!list.length) return "No asks were answered from the watch, the phone or ntfy in the last 30 days.";
  const lines = list.slice(0, max).map((r) => {
    const when = new Date(r.at).toISOString().replace("T", " ").slice(0, 16);
    const who = r.device ? ` (${r.device})` : "";
    const risk = r.risk === "high" ? " [high risk]" : "";
    return `- ${when} UTC: ${askAnswerLine(r, "en")}${who}${risk}${r.title ? `: ${r.title}` : ""}`;
  });
  const more = list.length > max ? `\n(${list.length - max} more on the card)` : "";
  return `Answered away from the screen, newest first:\n${lines.join("\n")}${more}`;
}
