/**
 * "Update in parts" as words and numbers (packages/core/src/parts-update.ts): the line the Updates page, the phone and
 * the chat's Updates card show, the progress percent and sizes. Pure, so it is tested without React.
 */

/** A part of a release. */
export type PartName = "core" | "ui";

/** `GET /api/updates/parts`. */
export interface PartsView {
  available: boolean;
  phase?: "idle" | "checking" | "ready" | "downloading" | "unpacking" | "swapping" | "restarting" | "done" | "failed";
  running?: { version: string; fromParts: boolean };
  offer?: { version: string; action: "parts" | "installer" | "none"; changed: Array<{ name: PartName; size: number }>; bytes: number; why?: "shell" | "failed-before" | "no-restart" };
  received?: number;
  total?: number;
  part?: PartName;
  error?: string;
  fallback?: boolean;
  last?: { version: string; parts: PartName[]; bytes: number; at: string; ok: boolean };
  checkedAt?: string;
}

type Say = (he: string, en: string) => string;

/** @returns A size in MB with one decimal (at least 0.1). */
export function mb(bytes: number): string {
  return `${Math.max(0.1, Math.round(bytes / 104857.6) / 10).toFixed(1)} MB`;
}

/** @returns The part's name in words. */
export function partName(p: PartName, say: Say): string {
  return p === "core" ? say("השרת", "the server") : say("הממשק", "the interface");
}

/** @returns The parts in words, joined ("the server and the interface"). */
export function partsWords(parts: PartName[], say: Say): string {
  const words = parts.map((p) => partName(p, say));
  return words.length > 1 ? words.slice(0, -1).join(", ") + say(" ו", " and ") + words.at(-1)! : (words[0] ?? "");
}

/** @returns The download's percent (0-100), or undefined when nothing downloads. */
export function partsPercent(v: PartsView): number | undefined {
  if (v.phase !== "downloading" || !v.total) return undefined;
  return Math.min(100, Math.round(((v.received ?? 0) / v.total) * 100));
}

/** Whether the updater is working now (the page polls faster and the button waits). */
export function partsBusy(v: PartsView | null | undefined): boolean {
  return !!v && ["checking", "downloading", "unpacking", "swapping", "restarting"].includes(v.phase ?? "");
}

/**
 * The one status line.
 *
 * @param v - The state.
 * @param say - `L(he, en)`.
 * @returns The line, or "" when there is nothing to say (no check yet).
 */
export function partsLine(v: PartsView, say: Say): string {
  const o = v.offer;
  switch (v.phase) {
    case "checking":
      return say("בודק אם יש חלק חדש…", "Looking for a new part…");
    case "ready":
      return o ? say(`גרסה ${o.version}: רק ${partsWords(o.changed.map((c) => c.name), say)} השתנה (${mb(o.bytes)})`, `Version ${o.version}: only ${partsWords(o.changed.map((c) => c.name), say)} changed (${mb(o.bytes)})`) : "";
    case "downloading":
      return say(`מוריד את ${v.part ? partName(v.part, say) : say("החלק", "the part")}: ${partsPercent(v) ?? 0}%`, `Downloading ${v.part ? partName(v.part, say) : "the part"}: ${partsPercent(v) ?? 0}%`);
    case "unpacking":
      return say("החתימה והקובץ נבדקו, פורס…", "Signature and file checked, unpacking…");
    case "swapping":
      return say("מחליף לגרסה החדשה…", "Switching to the new version…");
    case "restarting":
      return say("מפעיל מחדש רק את השרת (החלון נשאר)…", "Restarting only the server (the window stays)…");
    case "done":
      return v.last ? say(`עודכן ל-${v.last.version}: רק ${partsWords(v.last.parts, say)} (${mb(v.last.bytes)})`, `Updated to ${v.last.version}: only ${partsWords(v.last.parts, say)} (${mb(v.last.bytes)})`) : "";
    case "failed":
      return v.fallback
        ? say(`העדכון בחלקים לא הצליח, הגרסה הקודמת נשארה. ממשיך עם ההתקנה המלאה. (${v.error ?? ""})`, `The update in parts did not work; the previous version stays. Using the full installer. (${v.error ?? ""})`)
        : say(`לא ניתן לבדוק עדכון בחלקים (${v.error ?? ""})`, `Could not check for an update in parts (${v.error ?? ""})`);
    default:
      if (o?.action === "installer") {
        const why = o.why === "shell" ? say("גרסה זו צריכה אפליקציה חדשה יותר", "this version needs a newer app") : o.why === "failed-before" ? say("בפעם הקודמת החלק לא עלה", "the part did not start last time") : say("כאן אי אפשר להחליף חלק", "parts cannot be swapped here");
        return say(`גרסה ${o.version}: נדרשת התקנה מלאה (${why})`, `Version ${o.version}: the full installer is needed (${why})`);
      }
      if (o?.action === "none") return say("אין חלק חדש: הגרסה עדכנית", "No new part: up to date");
      return "";
  }
}
