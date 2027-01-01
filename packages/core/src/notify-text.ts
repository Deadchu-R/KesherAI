/**
 * Notification text catalog in Hebrew and English, keyed by message id.
 *
 * Inventory sourced from (library only, not wired into senders yet):
 * - `packages/core/src/notify.ts` (download, chat end/phone reply, approval waiting, sub-agent end/ask, duration units)
 * - `packages/core/src/research-notify.ts` (prefix, waiting, finished, design, overdue)
 * - `packages/core/src/run-notify.ts` (contains no title or body texts, only notification switches)
 */
import type { UiLang } from "./ui-lang.js";

/** One notification template in both supported interface languages. */
export interface NotifyTextEntry {
  readonly he: string;
  readonly en: string;
}

/** Placeholder values passed to {@link notifyText}. */
export type NotifyTextVars = Readonly<Record<string, string | number | undefined>>;

/**
 * Every notification title, body, and composable sub-phrase from `notify.ts` and `research-notify.ts`,
 * with Hebrew (`he`) and English (`en`) templates sharing the same `{placeholder}` set.
 */
export const NOTIFY_TEXT = {
  // notify.ts — downloadNote
  "download.cause.diskFull": {
    he: "אין מקום בדיסק",
    en: "disk full",
  },
  "download.cause.auth": {
    he: "צריך טוקן של Hugging Face",
    en: "token needed",
  },
  "download.cause.network": {
    he: "החיבור נקטע",
    en: "connection lost",
  },
  "download.cause.changed": {
    he: "הקובץ השתנה באתר",
    en: "file changed",
  },
  "download.done.title": {
    he: "ההורדה הסתיימה: {name}",
    en: "Download finished: {name}",
  },
  "download.done.body": {
    he: "{size} GB",
    en: "{size} GB",
  },
  "download.failed.title": {
    he: "ההורדה נכשלה: {name}",
    en: "Download failed: {name}",
  },
  "download.failed.titleWithCause": {
    he: "ההורדה נכשלה: {name} — {cause}",
    en: "Download failed: {name} — {cause}",
  },
  "download.failed.bodyFallback": {
    he: "פתחו את KesherAI כדי לנסות שוב",
    en: "Open KesherAI to try again.",
  },

  // notify.ts — onConversationEvent (status end & short phone reply)
  "chat.done.title": {
    he: "הסתיים: {title}",
    en: "Done: {title}",
  },
  "chat.done.bodyFallback": {
    he: "הסתיים אחרי {duration}.",
    en: "Finished after {duration}.",
  },
  "chat.phoneReply.bodyFallback": {
    he: "התשובה מוכנה.",
    en: "The answer is ready.",
  },
  "chat.failed.title": {
    he: "נעצר עם שגיאה: {title}",
    en: "Stopped with an error: {title}",
  },
  "chat.failed.bodyFallback": {
    he: "פתחו את KesherAI כדי לראות מה קרה.",
    en: "Open KesherAI to see what happened.",
  },

  // notify.ts — onConversationEvent (approval waiting)
  "approval.where.browser": {
    he: "הדפדפן",
    en: "the browser",
  },
  "approval.where.computer": {
    he: "המחשב",
    en: "the computer",
  },
  "approval.body.agent": {
    he: "הסוכן צריך את האישור שלך כדי להמשיך ({what}).",
    en: "The agent needs your approval to go on ({what}).",
  },
  "approval.body.agentControl": {
    he: "הסוכן צריך את האישור שלך כדי להמשיך ({what}). בלי תשובה תוך 5 דקות זה נחשב סירוב.",
    en: "The agent needs your approval to go on ({what}). No answer in 5 minutes counts as denied.",
  },
  "approval.body.helper": {
    he: "תת-הסוכן \"{helper}\" צריך את האישור שלך כדי להמשיך ({what}).",
    en: "The sub-agent \"{helper}\" needs your approval to go on ({what}).",
  },
  "approval.body.helperControl": {
    he: "תת-הסוכן \"{helper}\" צריך את האישור שלך כדי להמשיך ({what}). בלי תשובה תוך 5 דקות זה נחשב סירוב.",
    en: "The sub-agent \"{helper}\" needs your approval to go on ({what}). No answer in 5 minutes counts as denied.",
  },

  // notify.ts — onHelperEnd
  "helper.tokens": {
    he: "{count} טוקנים",
    en: "{count} tokens",
  },
  "helper.done.title": {
    he: "סוכן משנה סיים: {title}",
    en: "Sub-agent done: {title}",
  },
  "helper.done.bodyFallback": {
    he: "{chatTitle} · {model} · אחרי {duration}{used}",
    en: "{chatTitle} · {model} · after {duration}{used}",
  },
  "helper.failed.title": {
    he: "סוכן משנה נכשל: {title}",
    en: "Sub-agent failed: {title}",
  },
  "helper.failed.body": {
    he: "{chatTitle} · {error}",
    en: "{chatTitle} · {error}",
  },
  "helper.failed.errorFallback": {
    he: "פתחו את הצ׳אט כדי לראות מה קרה.",
    en: "Open the chat to see what happened.",
  },

  // notify.ts — onHelperAsk
  "helper.ask.title": {
    he: "סוכן משנה מחכה לך: {title}",
    en: "A sub-agent waits for you: {title}",
  },
  "helper.ask.body": {
    he: "{chatTitle} · ענו בכרטיס שלו בצ׳אט.",
    en: "{chatTitle} · Answer on its card in the chat.",
  },

  // notify.ts — minutes() duration fragments used in notification bodies
  "duration.seconds": {
    he: "{seconds} שניות",
    en: "{seconds} s",
  },
  "duration.minutes": {
    he: "{minutes} דק׳",
    en: "{minutes} min",
  },
  "duration.hoursMinutes": {
    he: "{hours} שע׳ {minutes} דק׳",
    en: "{hours} h {minutes} min",
  },

  // research-notify.ts — shared prefix
  "research.prefix": {
    he: "🔬 מחקר: {title}",
    en: "🔬 Research: {title}",
  },

  // research-notify.ts — waitingNote
  "research.waiting.title.one": {
    he: "מחקר אחד מחכה ל-Gemini",
    en: "1 research prompt waiting",
  },
  "research.waiting.title.many": {
    he: "{count} מחקרים מחכים ל-Gemini",
    en: "{count} prompts waiting",
  },
  "research.waiting.body.one": {
    he: "מחקר אחד מחכה להישלח ל-Gemini. הקישו כדי להעתיק.",
    en: "1 research prompt is waiting to be sent to Gemini. Tap to copy it.",
  },
  "research.waiting.body.many": {
    he: "{count} מחקרים מחכים להישלח ל-Gemini. הקישו כדי להעתיק.",
    en: "{count} research prompts are waiting to be sent to Gemini. Tap to copy them.",
  },

  // research-notify.ts — finishedNote
  "research.finished.title": {
    he: "Gemini סיים: {title}",
    en: "Gemini finished: {title}",
  },
  "research.finished.body.one": {
    he: "Gemini סיים: {title} — נוספו {tasks} משימות.",
    en: "Gemini finished: {title} — {tasks} task added.",
  },
  "research.finished.body.many": {
    he: "Gemini סיים: {title} — נוספו {tasks} משימות.",
    en: "Gemini finished: {title} — {tasks} tasks added.",
  },

  // research-notify.ts — designNote
  "research.design.title": {
    he: "Gemini סיים עיצוב: {title}",
    en: "Gemini finished design: {title}",
  },
  "research.design.body": {
    he: "Gemini סיים עיצוב: {title} - נשמרו {saved} לוחות ({partial} חלקיים)",
    en: "Gemini finished design: {title} - {saved} boards saved ({partial} partial)",
  },
  "research.design.bodyWithSkipped": {
    he: "Gemini סיים עיצוב: {title} - נשמרו {saved} לוחות ({partial} חלקיים), {skipped} גדולים מדי ודולגו",
    en: "Gemini finished design: {title} - {saved} boards saved ({partial} partial), {skipped} too big, skipped",
  },

  // research-notify.ts — overdueNote
  "research.overdue.title": {
    he: "מחקר מתוזמן לא ענה",
    en: "Scheduled research hasn't answered",
  },
  "research.overdue.body.one": {
    he: "מחקר מתוזמן עדיין בלי תשובה: {names}",
    en: "A scheduled research hasn't answered yet: {names}",
  },
  "research.overdue.body.many": {
    he: "{count} מחקרים מתוזמנים עדיין בלי תשובה: {names}",
    en: "{count} scheduled researches hasn't answered yet: {names}",
  },
} as const satisfies Record<string, NotifyTextEntry>;

/** A valid key in {@link NOTIFY_TEXT}. */
export type NotifyTextKey = keyof typeof NOTIFY_TEXT;

const PLACEHOLDER = /\{([^{}]+)\}/g;

/**
 * Formats a notification text template in the requested language.
 * Unknown or missing languages fall back to English (`"en"`).
 * Any placeholder missing from `vars` (or set to `undefined`) is removed so no `{...}` remains.
 *
 * @param key - The template key in {@link NOTIFY_TEXT}.
 * @param lang - The chosen interface language (`UiLang`), or any value (falls back to `"en"`).
 * @param vars - Values to substitute for `{name}` placeholders.
 * @returns The formatted text string.
 */
export function notifyText(key: NotifyTextKey, lang: UiLang | string | undefined, vars?: NotifyTextVars): string {
  const entry: NotifyTextEntry = NOTIFY_TEXT[key];
  const template = lang === "he" ? entry.he : entry.en;
  return template.replace(PLACEHOLDER, (_match, name: string) => {
    if (!vars || !Object.prototype.hasOwnProperty.call(vars, name)) return "";
    const value = vars[name];
    return value === undefined ? "" : String(value);
  });
}
