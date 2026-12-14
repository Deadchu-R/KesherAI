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
export type UpdateWaitKind = "chat" | "waiting-chat" | "self-work" | "download" | "update" | "study" | "agent" | "engine" | "build" | "local-run" | "lead";

/*
 * A running game is never on this list and never holds an update (Roee 2026-12-08: "games must not affect updates").
 * Game mode still keeps local models from loading (game-signal.ts); that rule is separate from updates.
 */

/** One thing in progress that the update waits for (or that keeps going through it). */
export interface UpdateWaitItem {
  kind: UpdateWaitKind;
  /** Its name as the user knows it (a chat title, a download, a task); absent when it has none. */
  name?: string;
  /** The model a working chat runs on (its id), when known; shown next to the name so the provider is not the only thing named. */
  model?: string;
  /** What its own Stop button acts on (a chat, a download or an agent task id); absent when it has no Stop of its own. */
  id?: string;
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
  /**
   * Open chats that work or wait for the user, with their titles. Only working chats hold the update: a chat that waits
   * for an answer runs nothing, and "Continue what was running" brings it back after the restart.
   */
  chats: Array<{ id?: string; name: string; status: "running" | "waiting"; since?: number; model?: string }>;
  /**
   * Self-work's running run (its goal), when it runs. `ownProcess`: it runs in the window-less worker, which keeps
   * running through the update and moves to the new version after its current item, so it does not hold the update.
   */
  selfWork?: { goal?: string; ownProcess?: boolean } | undefined;
  /** Downloads that are moving (downloading or queued). */
  downloads: Array<{ id?: string; label: string }>;
  /** An update is already being installed. */
  updating: boolean;
  /** Study model calls running. */
  study: number;
  /** The inbox agent task that runs. */
  agentTask?: { id?: string; title: string } | undefined;
  /** Engine editors compiling now. */
  engineBusy: number;
  /** Background build jobs (they keep running through the update). */
  builds: Array<{ key: string; since?: number }>;
  /** Local runs making a picture, video, music or 3D model on this PC (core local-runs.ts); absent on older servers. */
  localRuns?: Array<{ kind: "image" | "video" | "music" | "3d"; since?: number }>;
  /**
   * The lead session (a Claude Code session working through KesherAI's MCP server; lead-session.ts), when it called
   * KesherAI recently. `capped`: the update already waited the longest it waits for the lead, so it no longer holds.
   */
  lead?: { lastSeen: number; capped?: boolean } | undefined;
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
  // Working chats first (they hold), then the ones that only wait for the user (they do not).
  const chats = [...f.chats].sort((a, b) => (a.status === b.status ? 0 : a.status === "running" ? -1 : 1));
  for (const c of chats.slice(0, PER_KIND)) {
    const working = c.status === "running";
    items.push({ kind: working ? "chat" : "waiting-chat", name: short(c.name), ...(c.id ? { id: c.id } : {}), ...(c.since !== undefined ? { since: c.since } : {}), ...(c.model ? { model: short(c.model) } : {}), holds: working, forceable: true });
  }
  const moreWorking = chats.slice(PER_KIND).filter((c) => c.status === "running").length;
  if (moreWorking > 0) items.push({ kind: "chat", count: moreWorking, holds: true, forceable: true });
  if (f.selfWork) items.push({ kind: "self-work", ...(f.selfWork.goal?.trim() ? { name: short(f.selfWork.goal) } : {}), holds: !f.selfWork.ownProcess, forceable: true });
  for (const d of f.downloads.slice(0, PER_KIND)) items.push({ kind: "download", name: short(d.label), ...(d.id ? { id: d.id } : {}), holds: true, forceable: true });
  if (f.downloads.length > PER_KIND) items.push({ kind: "download", count: f.downloads.length - PER_KIND, holds: true, forceable: true });
  if (f.agentTask) items.push({ kind: "agent", name: short(f.agentTask.title), ...(f.agentTask.id ? { id: f.agentTask.id } : {}), holds: true, forceable: true });
  if (f.study > 0) items.push({ kind: "study", count: f.study, holds: true, forceable: true });
  if (f.engineBusy > 0) items.push({ kind: "engine", count: f.engineBusy, holds: true, forceable: true });
  // A local run (picture, video, music, 3D): one item per run; cut off, it can be made again after the restart.
  for (const r of (f.localRuns ?? []).slice(0, PER_KIND)) items.push({ kind: "local-run", name: r.kind, ...(r.since !== undefined ? { since: r.since } : {}), holds: true, forceable: true });
  // The lead session holds until it is quiet or the wait reached its cap; cut off, KesherAI starts it again after the restart.
  if (f.lead) items.push({ kind: "lead", since: f.lead.lastSeen, holds: !f.lead.capped, forceable: true });
  // An install already running: a second one must never start over it.
  if (f.updating) items.push({ kind: "update", holds: true, forceable: false });
  for (const b of f.builds.slice(0, PER_KIND)) items.push({ kind: "build", name: short(b.key.split(":")[0] ?? b.key), ...(b.since !== undefined ? { since: b.since } : {}), holds: false, forceable: true });
  // Holding items first: the screens and the notification name what the update really waits for.
  items.sort((a, b) => Number(b.holds) - Number(a.holds));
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
  // A chat's model goes right after its name (the provider is already in the name), so "which model" is never hidden.
  const n = i.name ? `: ${i.name}${i.model ? ` · ${i.model}` : ""}` : "";
  const more = (heWord: string, enWord: string) => (i.count !== undefined && !i.name ? (he ? ` (${i.count} ${heWord})` : ` (${i.count} ${enWord})`) : "");
  switch (i.kind) {
    case "chat":
      return he
        ? { what: `צ'אט עובד${n}${more("נוספים", "more")}`, why: "העדכון מפעיל מחדש את KesherAI ועוצר אותו באמצע; אחרי העדכון \"המשך מה שרץ\" מחזיר אותו." }
        : { what: `Chat working${n}${more("נוספים", "more")}`, why: "The update restarts KesherAI and stops it midway; afterwards \"Continue what was running\" brings it back." };
    case "waiting-chat":
      return he
        ? { what: `צ'אט מחכה לך${n}`, why: "לא מעכב: שום דבר לא רץ בו, הוא רק מחכה לתשובה או לאישור שלך; אחרי העדכון \"המשך מה שרץ\" מחזיר אותו." }
        : { what: `Chat waiting for you${n}`, why: "Does not hold it: nothing runs there, it only waits for your answer or approval; after the update \"Continue what was running\" brings it back." };
    case "self-work":
      if (!i.holds)
        return he
          ? { what: `עבודה עצמית רצה${n}`, why: "לא מעכבת: היא רצה בתהליך משלה, ממשיכה בזמן העדכון ועוברת לגרסה החדשה אחרי הפריט הנוכחי." }
          : { what: `Self-work running${n}`, why: "Does not hold it: it runs in its own process, keeps going through the update and moves to the new version after its current item." };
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
    case "local-run": {
      const what: Record<string, [string, string]> = { image: ["תמונה", "a picture"], video: ["סרטון", "a video"], music: ["מוזיקה", "music"], "3d": ["מודל תלת-ממד", "a 3D model"] };
      const [heWhat, enWhat] = what[i.name ?? ""] ?? ["תמונה, סרטון או מוזיקה", "a picture, video or music"];
      return he
        ? { what: `יצירה מקומית: ${heWhat}`, why: "מודל במחשב יוצר אותה עכשיו; העדכון יעצור אותה באמצע, ואחריו צריך ליצור אותה שוב." }
        : { what: `Local run: making ${enWhat}`, why: "A model on this PC is making it now; the update would stop it midway, and it would have to be made again." };
    }
    case "lead":
      if (!i.holds)
        return he
          ? { what: "שיחת הניהול (Claude Code) עובדת", why: "לא מעכבת עוד: העדכון חיכה לה שעתיים; הוא יותקן, ואחרי ההפעלה מחדש KesherAI ימשיך אותה לבד." }
          : { what: "Lead session (Claude Code) working", why: "No longer holds it: the update waited two hours for it; it installs, and after the restart KesherAI resumes the lead by itself." };
      return he
        ? { what: "שיחת הניהול (Claude Code) עובדת", why: "העדכון מחכה שתסיים את הפריט הנוכחי (עד שעתיים); אחרי ההפעלה מחדש KesherAI ממשיך אותה לבד." }
        : { what: "Lead session (Claude Code) working", why: "The update waits for it to finish its current item (up to two hours); after the restart KesherAI resumes the lead by itself." };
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

/** The one button that stops what holds the update and installs it now, in both languages (every screen and the phone). */
export const STOP_AND_UPDATE_LABEL = { he: "עצור הכל ועדכן עכשיו", en: "Stop everything and update now" } as const;

/**
 * Where an item's own Stop button posts, or undefined when it has none (study calls, compiles, local runs, builds and
 * an install in progress finish by themselves; "Stop everything and update now" still cuts them off).
 *
 * @param i - The item.
 * @returns The API path (POST), or undefined.
 */
export function updateWaitStopPath(i: UpdateWaitItem): string | undefined {
  const id = i.id ? encodeURIComponent(i.id) : undefined;
  switch (i.kind) {
    case "chat":
    case "waiting-chat":
      return id ? `/api/conversations/${id}/stop` : undefined;
    case "download":
      return id ? `/api/downloads/${id}/pause` : undefined;
    case "agent":
      return id ? `/api/task-inbox/tasks/${id}/stop` : undefined;
    case "self-work":
      return i.holds ? "/api/self-work/stop" : undefined;
    default:
      return undefined;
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
