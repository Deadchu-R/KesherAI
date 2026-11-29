/**
 * The Gemini research reader's web logic (packages/core/src/gemini-reader.ts; boards GeminiResearchReader desktop + phone):
 * the state the server reports, how it is read safely, and the chat surface that shows the same card inside a chat. No
 * React and no network here.
 */
import type { ChatSurface, ResultExtra } from "./surfaces";

/** Where the reader stands (the server's `ReaderStatus`). */
export type ReaderStatus = "unknown" | "signed-in" | "sign-in-needed" | "chats-hidden" | "error";

/** The reader's settings (the server's `ReaderSettings`). */
export interface ReaderSettingsData {
  on: boolean;
  intervalHours: number;
  prefix: string;
  planOn: boolean;
  planPrefix: string;
  targetDir: string;
}

/** What `GET /api/gemini-reader` returns. */
export interface ReaderData {
  settings: ReaderSettingsData;
  status: ReaderStatus;
  lastRunAt?: number;
  lastNote?: string;
  results: Array<{ reqId?: number; title: string; at: number; file: string; tasks: number }>;
  plan?: { title: string; at: number; file: string; model: "cpu" | "gpu"; items: number };
  running: boolean;
  pane: boolean;
  targetName: string;
}

/** The surface data kind the `research_reader_status` tool sets. */
export const READER_DATA_KIND = "research-reader";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const STATUSES: readonly string[] = ["unknown", "signed-in", "sign-in-needed", "chats-hidden", "error"];

/**
 * Checks the reader's state before anything shows it.
 *
 * @param raw - The API's answer, the tool's `surface.data` or a card's saved JSON.
 * @returns The state, or undefined when it is not the reader's.
 */
export function parseReader(raw: unknown): ReaderData | undefined {
  if (!isObj(raw) || !isObj(raw.settings) || typeof raw.status !== "string" || !STATUSES.includes(raw.status)) return undefined;
  const s = raw.settings;
  const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
  const results = Array.isArray(raw.results) ? raw.results.filter((r): r is ReaderData["results"][number] => isObj(r) && typeof r.title === "string" && typeof r.file === "string").slice(-10) : [];
  const p = raw.plan;
  return {
    settings: { on: s.on === true, intervalHours: typeof s.intervalHours === "number" ? s.intervalHours : 3, prefix: str(s.prefix, ""), planOn: s.planOn === true, planPrefix: str(s.planPrefix, ""), targetDir: str(s.targetDir, "") },
    status: raw.status as ReaderStatus,
    ...(typeof raw.lastRunAt === "number" ? { lastRunAt: raw.lastRunAt } : {}),
    ...(typeof raw.lastNote === "string" ? { lastNote: raw.lastNote } : {}),
    results: results.map((r) => ({ ...(typeof r.reqId === "number" ? { reqId: r.reqId } : {}), title: String(r.title), at: Number(r.at) || 0, file: String(r.file), tasks: Number(r.tasks) || 0 })),
    ...(isObj(p) && typeof p.title === "string" && (p.model === "cpu" || p.model === "gpu") ? { plan: { title: p.title, at: Number(p.at) || 0, file: String(p.file ?? ""), model: p.model, items: Number(p.items) || 0 } } : {}),
    running: raw.running === true,
    pane: raw.pane === true,
    targetName: str(raw.targetName, ""),
  };
}

/** @returns The status line's words: Hebrew and English. */
export function statusText(r: Pick<ReaderData, "status" | "settings" | "pane" | "running">): { he: string; en: string } {
  if (r.running) return { he: "קורא עכשיו…", en: "Reading now…" };
  if (!r.pane) return { he: "דורש את הדפדפן של אפליקציית המחשב", en: "Needs the desktop app's browser" };
  if (r.status === "sign-in-needed") return { he: "צריך להתחבר ל-Gemini", en: "Sign-in needed" };
  if (r.status === "signed-in") return { he: r.settings.on ? "מחובר, קורא לפי הלו\"ז" : "מחובר (כבוי)", en: r.settings.on ? "Signed in, reading on schedule" : "Signed in (off)" };
  if (r.status === "chats-hidden") return { he: "רשימת הצ'אטים של Gemini לא נראתה", en: "Gemini's chat list was not visible" };
  if (r.status === "error") return { he: "הקריאה האחרונה נכשלה", en: "The last read failed" };
  return { he: "עוד לא נקרא", en: "Not read yet" };
}

/** @returns The reader item a successful `research_reader_status` step made (data kept as JSON), or undefined. */
export function readerFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "research_reader_status" || !ok || extra?.surface?.kind !== READER_DATA_KIND) return undefined;
  const d = parseReader(extra.surface.data);
  return d ? { kind: "research-reader", id: `reader-${d.lastRunAt ?? 0}`, title: "Gemini", data: JSON.stringify(d) } : undefined;
}

/** The chat surface: a small card in the message and the same page as in Settings, as the side panel (full screen on a phone). */
export const researchReaderSurface: ChatSurface = {
  id: "research-reader",
  title: { he: "קורא מחקרי Gemini", en: "Gemini research reader" },
  kinds: ["research-reader"],
  fromResult: (tool, ok, _output, extra) => readerFromResult(tool, ok, extra),
  card: () => import("./ResearchReaderSurface").then((m) => ({ default: m.ReaderCard })),
  panel: () => import("./ResearchReaderSurface").then((m) => ({ default: m.ReaderPanel })),
  tools: ["research_reader_status"],
  phone: "view+ask",
  versions: "none",
};
