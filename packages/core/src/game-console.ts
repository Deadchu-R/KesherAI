/**
 * The Console pane of the game workspace (research gemini-2026-11-30-game-engines-a-unity-like-work): the engine's
 * errors, warnings and prints as plain lines with a level, so one list and one filter serve Unity, Godot and Unreal.
 * Pure parsing only (no engine calls), so it is tested without an engine.
 */

/** A console line's weight, lowest first. */
export type ConsoleLevel = "info" | "warn" | "error";

/** One console line. */
export interface ConsoleLine { level: ConsoleLevel; text: string }

/** Longest line kept (a stack trace can be huge; the phone shows it wrapped). */
const MAX_LINE = 600;
const RANK: Record<ConsoleLevel, number> = { info: 0, warn: 1, error: 2 };

/** Reads a level name from an engine's own word ("Error", "Warning", "Exception", "assert", ...). */
function levelOf(word: unknown, text: string): ConsoleLevel {
  const w = typeof word === "string" ? word.toLowerCase() : "";
  if (/err|exception|assert|fatal|fail/.test(w)) return "error";
  if (/warn/.test(w)) return "warn";
  if (w) return "info";
  // A plain text line (Godot's log, Unreal's log file): decide from the line itself.
  if (/(^|\W)(error|exception|fatal|failed|parse error|SCRIPT ERROR)(\W|$)/i.test(text) || /^\s*ERROR:/.test(text)) return "error";
  if (/(^|\W)warning(\W|$)/i.test(text) || /^\s*WARNING:/.test(text)) return "warn";
  return "info";
}

/** Entries from the shapes the Unity CLI may give: an array, or an object holding one (entries, logs, lines). */
function jsonEntries(raw: string): unknown[] | undefined {
  try {
    const v = JSON.parse(raw) as unknown;
    if (Array.isArray(v)) return v;
    if (v && typeof v === "object") for (const k of ["entries", "logs", "lines", "messages"]) { const a = (v as Record<string, unknown>)[k]; if (Array.isArray(a)) return a; }
  } catch { /* not JSON: plain lines */ }
  return undefined;
}

/**
 * Turns an engine's console output (JSON entries or plain text) into lines, keeps those at or above `level`, and
 * returns the last `count` (newest last). Empty lines are dropped; long ones are cut.
 *
 * @param raw - The engine's output.
 * @param level - The lowest level to keep ("info" keeps all, "warn" keeps warnings and errors, "error" only errors).
 * @param count - How many lines to return at most (1-500).
 */
export function parseConsole(raw: string, level: ConsoleLevel, count: number): ConsoleLine[] {
  const max = Math.min(500, Math.max(1, Math.round(count) || 1));
  const entries = jsonEntries(raw.trim());
  const lines: ConsoleLine[] = [];
  if (entries) {
    for (const e of entries) {
      if (typeof e === "string") { if (e.trim()) lines.push({ level: levelOf("", e), text: e }); continue; }
      if (!e || typeof e !== "object") continue;
      const o = e as Record<string, unknown>;
      const text = String(o.message ?? o.text ?? o.condition ?? "").trim();
      if (text) lines.push({ level: levelOf(o.level ?? o.type ?? o.severity, text), text });
    }
  } else {
    for (const t of raw.split(/\r?\n/)) if (t.trim()) lines.push({ level: levelOf("", t), text: t.trim() });
  }
  return lines
    .filter((l) => RANK[l.level] >= RANK[level])
    .slice(-max)
    .map((l) => ({ level: l.level, text: l.text.length > MAX_LINE ? `${l.text.slice(0, MAX_LINE)}…` : l.text }));
}

/** A level from a query string; anything unknown means everything. */
export const consoleLevel = (v: unknown): ConsoleLevel => (v === "error" || v === "warn" ? v : "info");
