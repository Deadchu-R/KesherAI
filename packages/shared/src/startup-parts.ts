/**
 * "What starts when KesherAI starts" (Settings › Computer and graphics card › What starts at start-up, Roee 18.12):
 * every part of KesherAI that can start with the server, what it does, about how much RAM it holds while it runs, and
 * when it starts: at start-up ("boot"), with its first use ("first-use", the default for anything not needed) or never
 * by itself ("off"). The core (the interface, remote access and the connector) is locked: without it nothing answers.
 * The server reads `config.startup` once, at start, so a change takes effect at the next start.
 */

/** When a part starts. */
export type StartupMode = "boot" | "first-use" | "off";

/** One part of KesherAI in the start-up list. */
export interface StartupPart {
  /** Key in `config.startup`. */
  id: string;
  he: string;
  en: string;
  /** What it does, one short line. */
  whatHe: string;
  whatEn: string;
  /** About how much RAM it holds while it runs, in MB (a model's own file is added by the server when known). */
  ramMb: number;
  /** The modes this part offers (a poller has no "first use"). */
  modes: StartupMode[];
  /** The mode when nothing was chosen. */
  default: StartupMode;
  /** Set for the core: always at start-up, with why. */
  lockedHe?: string;
  lockedEn?: string;
}

const LOCK_HE = "הליבה: בלעדיה אין ממשק, אין גישה מהטלפון ואין חיבור לכלים, ולכן היא תמיד עולה בהדלקה.";
const LOCK_EN = "The core: without it there is no interface, no phone access and no tools, so it always starts at start-up.";

/** The list, in the order the settings show it. */
export const STARTUP_PARTS: StartupPart[] = [
  { id: "ui", he: "הממשק", en: "The interface", whatHe: "השרת המקומי שמגיש את הדפים ואת הצ'אט.", whatEn: "The local server that serves the pages and the chat.", ramMb: 250, modes: ["boot"], default: "boot", lockedHe: LOCK_HE, lockedEn: LOCK_EN },
  { id: "remote", he: "גישה מרחוק", en: "Remote access", whatHe: "הטלפון והשעון מתחברים למחשב.", whatEn: "The phone and the watch connect to the computer.", ramMb: 40, modes: ["boot"], default: "boot", lockedHe: LOCK_HE, lockedEn: LOCK_EN },
  { id: "connector", he: "המחבר", en: "The connector", whatHe: "מחבר את הכלים, התוספים והמחשבים האחרים.", whatEn: "Connects the tools, the plugins and your other computers.", ramMb: 30, modes: ["boot"], default: "boot", lockedHe: LOCK_HE, lockedEn: LOCK_EN },
  { id: "chat-model", he: "מודל הצ'אט האחרון", en: "The last chat model", whatHe: "המודל המקומי שהיה טעון בפעם הקודמת. בשימוש הראשון: נטען עם ההודעה הראשונה.", whatEn: "The local model loaded last time. On first use: it loads with the first message.", ramMb: 500, modes: ["boot", "first-use"], default: "first-use" },
  { id: "comfyui", he: "מנוע התמונות (ComfyUI)", en: "Image engine (ComfyUI)", whatHe: "יוצר תמונות ווידאו. כבוי: לא עולה לבד, גם לא לעבודה.", whatEn: "Makes pictures and video. Off: never starts by itself, not even for a job.", ramMb: 1500, modes: ["boot", "first-use", "off"], default: "first-use" },
  { id: "telegram", he: "בוט הטלגרם", en: "Telegram bot", whatHe: "מקבל הודעות מטלגרם, כשהוא מוגדר.", whatEn: "Receives messages from Telegram, when it is set up.", ramMb: 20, modes: ["boot", "off"], default: "boot" },
  { id: "travel", he: "מעקב טיסות ומלונות", en: "Flight and hotel watches", whatHe: "בודק מחירים לפי המעקבים שלך.", whatEn: "Checks prices for your watches.", ramMb: 30, modes: ["boot", "off"], default: "boot" },
];

/**
 * When a part starts, from the saved choices: a choice the part does not offer falls back to its default, and a
 * locked part is always "boot".
 *
 * @param saved - `config.startup` (may be undefined).
 * @param id - A part's id.
 * @returns The mode, or "boot" for an unknown id (it is not in the list, so nothing changes for it).
 */
export function startupMode(saved: Record<string, string> | undefined, id: string): StartupMode {
  const part = STARTUP_PARTS.find((p) => p.id === id);
  if (!part) return "boot";
  const v = saved?.[id] as StartupMode | undefined;
  return v && part.modes.includes(v) ? v : part.default;
}
