/**
 * The pure parts of Settings > Connector and its chat card (`connector-tools`): the areas with their words in Hebrew
 * and English, the line for a call waiting for the owner's yes, the log's words, and the chat item for the
 * `connector_tools_status` tool. No React and no network, so it is tested on its own. The data comes from the computer
 * (`GET /api/connector-tools`, packages/core/src/tool-exposure.ts).
 */
import { EXPOSURE_AREAS, GAME_DEV_PRESET, type ExposureJobState, type ExposureLogLine, type ExposureStatus } from "@kesher/shared";
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `connector_tools_status` chat tool sets. */
export const CONNECTOR_TOOLS_KIND = "connector-tools";

/** One area as the page draws it: words, switch, and a line saying what the switch does. */
export interface AreaRow {
  id: string;
  title: string;
  about: string;
  on: boolean;
  tools: number;
  changesFiles: boolean;
  /** The area's tools and their own switches. */
  names?: Array<{ name: string; on: boolean }>;
  /** Why the switch starts where it starts (read only: on; changes files: off). */
  hint: string;
}

/** What each area is for, in Hebrew (the English line is `about` of the shared list). */
const ABOUT_HE: Record<string, string> = {
  design: "לוחות עיצוב, סידור שלבים וגרפי חומרים: קריאה ובדיקה",
  "3d": "יצירת מודל תלת־ממד, עצמות והחלקת רשת",
  sound: "מוזיקה, אפקטים, הקראה, תמלול וחיתוך שמע",
  pictures: "יצירה, עריכה, הגדלה והנפשה של תמונות, טקסטורות וספרייטים",
  video: "יצירת קליפ וידאו מטקסט או מתמונה",
  engines: "פרויקטים ב-Unity, Unreal ו-Godot: יצירה, בדיקה, בנייה וייבוא",
  study: "כרטיסיות, חידונים וחבילות לימוד",
};

/**
 * The rows of the areas.
 *
 * @param s - The computer's status.
 * @param he - Hebrew words.
 */
export function areaRows(s: ExposureStatus, he: boolean): AreaRow[] {
  return s.areas.map((a) => {
    const def = EXPOSURE_AREAS.find((x) => x.id === a.id);
    return {
      id: a.id,
      title: def ? (he ? def.he : def.en) : a.id,
      about: he ? (ABOUT_HE[a.id] ?? def?.about ?? "") : (def?.about ?? ""),
      on: a.on,
      tools: a.tools,
      changesFiles: a.changesFiles,
      names: a.names,
      hint: a.changesFiles
        ? he ? "משנה קבצים או פרויקטים, ולכן כבוי כברירת מחדל. כל שינוי מחכה לאישור שלך." : "Changes files or projects, so it starts off. Each change waits for your yes."
        : he ? "קריאה בלבד, ולכן דלוק כברירת מחדל." : "Read only, so it starts on.",
    };
  });
}

/** Whether the "Game dev" preset is exactly what is on now. */
export function isGameDevPreset(s: ExposureStatus): boolean {
  return s.areas.every((a) => a.on === GAME_DEV_PRESET.includes(a.id));
}

/** A word in both languages. */
type Words = readonly [he: string, en: string];

const RESULT: Record<ExposureLogLine["result"], Words> = {
  ok: ["בוצע", "done"],
  refused: ["נדחה", "refused"],
  approval: ["מחכה לאישור", "waiting for your yes"],
  denied: ["לא אושר", "not allowed"],
  failed: ["נכשל", "failed"],
};

const STATE: Record<ExposureJobState, Words> = {
  awaiting_approval: ["מחכה לאישור", "Waiting for your yes"],
  running: ["רץ", "Running"],
  done: ["בוצע", "Done"],
  failed: ["נכשל", "Failed"],
  denied: ["לא אושר", "Not allowed"],
  cancelled: ["הופסק", "Stopped"],
  expired: ["פג תוקף", "Expired"],
};

/**
 * One log line in words.
 *
 * @param l - The line.
 * @param he - Hebrew words.
 * @returns The tool, its area and what came of it.
 */
export function logText(l: ExposureLogLine, he: boolean): string {
  const r = RESULT[l.result];
  return `${l.tool} · ${l.area} · ${he ? r[0] : r[1]}${l.note ? ` (${l.note})` : ""}`;
}

/**
 * A job's state in words.
 *
 * @param state - The state.
 * @param he - Hebrew words.
 */
export function stateText(state: ExposureJobState, he: boolean): string {
  const w = STATE[state];
  return he ? w[0] : w[1];
}

/** Whether the page should ask again soon: a call waits for the owner or a job is still running. */
export function shouldPoll(s: ExposureStatus | undefined): boolean {
  return !!s && (s.pending.length > 0 || s.recent.some((j) => j.state === "running"));
}

/**
 * The chat item for the `connector_tools_status` tool's result.
 *
 * @param tool - The tool's name.
 * @param ok - Whether it worked.
 * @param extra - What the step carried.
 */
export function connectorToolsFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "connector_tools_status" || !ok || extra?.surface?.kind !== CONNECTOR_TOOLS_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: CONNECTOR_TOOLS_KIND, id: `connector-tools-${at}`, title: "Connector", data: JSON.stringify({ at }) };
}
