/**
 * What an update waits for, by name: one list for every place that holds an update back until the computer is free
 * (the Updates page, the chat's Updates card and panel, "Update in parts", the phone, the desktop tray's "Restart and
 * update" and the long-wait phone notification). The server builds it once (core `readUpdateWaits`, served at
 * `GET /api/updates/waiting`); every screen shows it with {@link updateWaitText}, so they all say the same thing in
 * Hebrew and English.
 *
 * Pure and small: no I/O, safe to import in the interface, the desktop shell and the server.
 */

/** What kind of work an item is. */
export type UpdateWaitKind = "chat" | "waiting-chat" | "self-work" | "download" | "update" | "study" | "agent" | "game" | "engine" | "build" | "local-run";

/** One thing in progress that the update waits for (or that keeps going through it). */
export interface UpdateWaitItem {
  kind: UpdateWaitKind;
  /** Its name as the user knows it (a chat title, a download, a task); absent when it has none. */
  name?: string;
  /** How many, for kinds counted without names (study calls, compiling editors). */
  count?: number;
  /** Since when it runs (ms), when known. */
  since?: number;
  /** True when it holds the update back; false for work that keeps going through the update (a build job). */
  holds: boolean;
  /** True when "Update now anyway" may cut it off (it can be continued or redone after the restart). */
  forceable: boolean;
}

/** The whole answer of `GET /api/updates/waiting`. */
export interface UpdateWaits {
  /** Everything in progress, the items that hold first. */
  items: UpdateWaitItem[];
  /** How many items hold the update back (0: free now). */
  holding: number;
  /** True when every holding item may be cut off, so "Update now anyway" is offered. */
  canForce: boolean;
  /** When this was read (ms). */
  at: number;
}

/** The facts the server reads; {@link updateWaitsOf} turns them into the list. */
export interface UpdateWaitFacts {
  /** Chats that block (working, or waiting for the user for a short while), with their titles. */
  chats: Array<{ name: string; status: "running" | "waiting"; since?: number }>;
  /** Self-work's running run (its goal), when it runs. */
  selfWork?: { goal?: string } | undefined;
  /** Downloads that are moving (downloading or queued). */
  downloads: Array<{ label: string }>;
  /** An update is already being installed. */
  updating: boolean;
  /** Study model calls running. */
  study: number;
  /** The inbox agent task that runs. */
  agentTask?: { title: string } | undefined;
  /** Game mode holds local work (a game runs). */
  gameMode: boolean;
  /** Engine editors compiling now. */
  engineBusy: number;
  /** Background build jobs (they keep running through the update). */
  builds: Array<{ key: string; since?: number }>;
  /** Local runs making a picture, video, music or 3D model on this PC (core local-runs.ts); absent on older servers. */
  localRuns?: Array<{ kind: "image" | "video" | "music" | "3d"; since?: number }>;
}

/** The longest name kept (a chat title can be long; the screens wrap, the phone notification must stay short). */
const NAME_MAX = 80;
/** At most this many items of one kind are named; the rest are counted in the last one. */
const PER_KIND = 8;

/** A name cut to {@link NAME_MAX} characters, one line. */
function short(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > NAME_MAX ? `${one.slice(0, NAME_MAX - 1)}…` : one;
}

/**
 * The list from the facts (pure, for the tests and every caller).
 *
 * @param f - What runs now.
 * @param now - The time now (ms).
 * @returns The items (holding first), how many hold, and whether "Update now anyway" is safe.
 */
export function updateWaitsOf(f: UpdateWaitFacts, now: number): UpdateWaits {
  const items: UpdateWaitItem[] = [];
  for (const c of f.chats.slice(0, PER_KIND)) items.push({ kind: c.status === "running" ? "chat" : "waiting-chat", name: short(c.name), ...(c.since !== undefined ? { since: c.since } : {}), holds: true, forceable: true });
  if (f.chats.length > PER_KIND) items.push({ kind: "chat", count: f.chats.length - PER_KIND, holds: true, forceable: true });
  if (f.selfWork) items.push({ kind: "self-work", ...(f.selfWork.goal?.trim() ? { name: short(f.selfWork.goal) } : {}), holds: true, forceable: true });
  for (const d of f.downloads.slice(0, PER_KIND)) items.push({ kind: "download", name: short(d.label), holds: true, forceable: true });
  if (f.downloads.length > PER_KIND) items.push({ kind: "download", count: f.downloads.length - PER_KIND, holds: true, forceable: true });
  if (f.agentTask) items.push({ kind: "agent", name: short(f.agentTask.title), holds: true, forceable: true });
  if (f.study > 0) items.push({ kind: "study", count: f.study, holds: true, forceable: true });
  if (f.engineBusy > 0) items.push({ kind: "engine", count: f.engineBusy, holds: true, forceable: true });
  if (f.gameMode) items.push({ kind: "game", holds: true, forceable: true });
  // A local run (picture, video, music, 3D): one item per run; cut off, it can be made again after the restart.
  for (const r of (f.localRuns ?? []).slice(0, PER_KIND)) items.push({ kind: "local-run", name: r.kind, ...(r.since !== undefined ? { since: r.since } : {}), holds: true, forceable: true });
  // An install already running: a second one must never start over it.
  if (f.updating) items.push({ kind: "update", holds: true, forceable: false });
  for (const b of f.builds.slice(0, PER_KIND)) items.push({ kind: "build", name: short(b.key.split(":")[0] ?? b.key), ...(b.since !== undefined ? { since: b.since } : {}), holds: false, forceable: true });
  const holding = items.filter((i) => i.holds).length;
  return { items, holding, canForce: items.every((i) => !i.holds || i.forceable), at: now };
}

/**
 * One item's words: what it is and why the update waits for it.
 *
 * @param i - The item.
 * @param he - True for Hebrew.
 * @returns `what` (a short label with the name) and `why` (one sentence).
 */
export function updateWaitText(i: UpdateWaitItem, he: boolean): { what: string; why: string } {
  const n = i.name ? `: ${i.name}` : "";
  const more = (heWord: string, enWord: string) => (i.count !== undefined && !i.name ? (he ? ` (${i.count} ${heWord})` : ` (${i.count} ${enWord})`) : "");
  switch (i.kind) {
    case "chat":
      return he
        ? { what: `צ'אט עובד${n}${more("נוספים", "more")}`, why: "העדכון מפעיל מחדש את KesherAI ועוצר אותו באמצע; אחרי העדכון \"המשך מה שרץ\" מחזיר אותו." }
        : { what: `Chat working${n}${more("נוספים", "more")}`, why: "The update restarts KesherAI and stops it midway; afterwards \"Continue what was running\" brings it back." };
    case "waiting-chat":
      return he
        ? { what: `צ'אט מחכה לך${n}`, why: "הוא מחכה לתשובה או לאישור שלך; אחרי 6 שעות הוא כבר לא מעכב את העדכון." }
        : { what: `Chat waiting for you${n}`, why: "It waits for your answer or approval; after 6 hours it no longer holds the update." };
    case "self-work":
      return he
        ? { what: `עבודה עצמית רצה${n}`, why: "המשימה הנוכחית תיעצר באמצע; היא ממשיכה אחרי ההפעלה מחדש." }
        : { what: `Self-work running${n}`, why: "Its current task would stop midway; it goes on after the restart." };
    case "download":
      return he
        ? { what: `הורדה${n}${more("נוספות", "more")}`, why: "ההורדה נעצרת בהפעלה מחדש וממשיכה ממקום שעצרה אחריה." }
        : { what: `Download${n}${more("נוספות", "more")}`, why: "The restart pauses it; it resumes where it stopped afterwards." };
    case "agent":
      return he
        ? { what: `משימת סוכן${n}`, why: "הסוכן ייעצר באמצע המשימה; אפשר להריץ אותה שוב אחרי העדכון." }
        : { what: `Agent task${n}`, why: "The agent would stop midway; the task can run again after the update." };
    case "study":
      return he
        ? { what: `לימודים${more("קריאות", "calls")}`, why: "המודל כותב עכשיו סיכום או בוחן; הוא יאבד אם העדכון יתחיל." }
        : { what: `Study${more("קריאות", "calls")}`, why: "The model is writing a summary or quiz now; it would be lost if the update starts." };
    case "engine":
      return he
        ? { what: `עורך מנוע מקמפל${more("עורכים", "editors")}`, why: "הקישור לעורך נקטע באמצע הקימפול; עדיף לחכות שיסתיים." }
        : { what: `Engine editor compiling${more("עורכים", "editors")}`, why: "The link to the editor would drop mid-compile; better to wait for it to end." };
    case "game":
      return he
        ? { what: "משחק פעיל (מצב משחק)", why: "ההתקנה מאטה את המחשב באמצע משחק; העדכון מחכה שהמשחק ייסגר." }
        : { what: "A game is running (game mode)", why: "Installing slows the computer mid-game; the update waits for the game to close." };
    case "local-run": {
      const what: Record<string, [string, string]> = { image: ["תמונה", "a picture"], video: ["סרטון", "a video"], music: ["מוזיקה", "music"], "3d": ["מודל תלת-ממד", "a 3D model"] };
      const [heWhat, enWhat] = what[i.name ?? ""] ?? ["תמונה, סרטון או מוזיקה", "a picture, video or music"];
      return he
        ? { what: `יצירה מקומית: ${heWhat}`, why: "מודל במחשב יוצר אותה עכשיו; העדכון יעצור אותה באמצע, ואחריו צריך ליצור אותה שוב." }
        : { what: `Local run: making ${enWhat}`, why: "A model on this PC is making it now; the update would stop it midway, and it would have to be made again." };
    }
    case "update":
      return he
        ? { what: "עדכון כבר מותקן", why: "התקנה אחת כבר רצה; אי אפשר להתחיל עוד אחת מעליה." }
        : { what: "An update is already installing", why: "One install already runs; another cannot start over it." };
    case "build":
      return he
        ? { what: `בנייה ברקע${n}`, why: "לא מעכבת: היא ממשיכה לרוץ בזמן העדכון, ואחריו הצ'אט מתחבר אליה שוב." }
        : { what: `Background build${n}`, why: "Does not hold it: it keeps running through the update, and the chat picks it up afterwards." };
  }
}

/**
 * The holding items in one short line ("Chat working: X · Download: Y +2"), for a notification or a card line.
 *
 * @param w - The list.
 * @param he - True for Hebrew.
 * @param max - How many items to name before "+N".
 * @returns The line, or "" when nothing holds.
 */
export function updateWaitsLine(w: UpdateWaits, he: boolean, max = 3): string {
  const hold = w.items.filter((i) => i.holds);
  if (!hold.length) return "";
  const named = hold.slice(0, max).map((i) => updateWaitText(i, he).what);
  return named.join(" · ") + (hold.length > max ? ` +${hold.length - max}` : "");
}
