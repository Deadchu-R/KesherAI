/**
 * Structured Handoff card for game-team orchestration: connects engine workspace inspection,
 * UI/UX checks, and QA verification into one summary that lists what was verified, what is open,
 * and what still needs human play-testing.
 *
 * Pure (no I/O) so the PC, the page and the tests share it. The card is rendered by the chat
 * surface `game-handoff` (apps/web/src/surfaces-game-handoff.tsx) from a tool step whose
 * `surface.kind` is `"game-handoff"`.
 */

/** One check the team ran. */
export interface GameHandoffCheck {
  /** Short name of the check (e.g. "scene loads", "navmesh builds"). */
  name: string;
  /** Whether it passed. */
  ok: boolean;
  /** Optional note (the error, the warning, or how it was verified). */
  note?: string;
}

/** One item left for the next agent or the human. */
export interface GameHandoffOpenItem {
  /** What is left. */
  title: string;
  /** Who should pick it up: an agent role or "human". */
  owner: "engine" | "ui-ux" | "qa" | "human" | string;
  /** Priority when several are open. */
  priority?: "high" | "medium" | "low";
}

/** One thing only a human can verify (play-feel, fun, art direction). */
export interface GameHandoffHumanPlay {
  /** What to try. */
  prompt: string;
  /** What to look for. */
  success: string;
}

/** The structured handoff summary. */
export interface GameHandoffSummary {
  /** The game or project this handoff belongs to. */
  project: string;
  /** When it was produced (ISO). */
  at: string;
  /** Verified checks (engine workspace, UI/UX, automated QA). */
  verified: readonly GameHandoffCheck[];
  /** Open items for the next agent or the human. */
  open: readonly GameHandoffOpenItem[];
  /** Things only a human can verify by playing. */
  humanPlay: readonly GameHandoffHumanPlay[];
  /** Free-form context for the next reader. */
  notes?: string;
}

/**
 * Builds a minimal valid summary. Used by tests and by the surface when the tool step's data
 * is missing fields (old steps, partial runs).
 */
export function emptyGameHandoff(project = "Untitled"): GameHandoffSummary {
  return { project, at: new Date().toISOString(), verified: [], open: [], humanPlay: [] };
}

/**
 * Validates and normalises a raw payload into a {@link GameHandoffSummary}. Returns undefined
 * when the payload is not a game handoff at all (so the surface can fall back to plain text).
 */
export function parseGameHandoff(raw: unknown): GameHandoffSummary | undefined {
  if (!isObj(raw)) return undefined;
  const project = typeof raw.project === "string" && raw.project.trim() ? raw.project.trim() : "Untitled";
  const at = typeof raw.at === "string" && raw.at ? raw.at : new Date().toISOString();
  const verified = Array.isArray(raw.verified) ? raw.verified.filter(isCheck).map(normaliseCheck) : [];
  const open = Array.isArray(raw.open) ? raw.open.filter(isOpen).map(normaliseOpen) : [];
  const humanPlay = Array.isArray(raw.humanPlay) ? raw.humanPlay.filter(isHuman).map(normaliseHuman) : [];
  const notes = typeof raw.notes === "string" ? raw.notes : undefined;
  return { project, at, verified, open, humanPlay, ...(notes ? { notes } : {}) };
}

/**
 * Renders the summary as a short text block for places that cannot show the card (logs,
 * plain-text handoff notes). Keeps the three sections explicit so the acceptance test can
 * grep for them.
 */
export function renderGameHandoffText(s: GameHandoffSummary): string {
  const lines: string[] = [`# Handoff: ${s.project}`, `At: ${s.at}`, ""];
  lines.push("## Verified checks");
  if (s.verified.length === 0) lines.push("- (none)");
  else for (const c of s.verified) lines.push(`- ${c.ok ? "✓" : "✗"} ${c.name}${c.note ? ` — ${c.note}` : ""}`);
  lines.push("", "## Open items");
  if (s.open.length === 0) lines.push("- (none)");
  else for (const o of s.open) lines.push(`- [${o.owner}] ${o.title}${o.priority ? ` (${o.priority})` : ""}`);
  lines.push("", "## Unverified human-play items");
  if (s.humanPlay.length === 0) lines.push("- (none)");
  else for (const h of s.humanPlay) lines.push(`- ${h.prompt} → success: ${h.success}`);
  if (s.notes) lines.push("", "## Notes", s.notes);
  return lines.join("\n");
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isCheck(v: unknown): v is { name: string; ok: boolean; note?: string } {
  return isObj(v) && typeof v.name === "string" && typeof v.ok === "boolean";
}

function isOpen(v: unknown): v is { title: string; owner: string; priority?: string } {
  return isObj(v) && typeof v.title === "string" && typeof v.owner === "string";
}

function isHuman(v: unknown): v is { prompt: string; success: string } {
  return isObj(v) && typeof v.prompt === "string" && typeof v.success === "string";
}

function normaliseCheck(c: { name: string; ok: boolean; note?: string }): GameHandoffCheck {
  return { name: c.name.trim(), ok: c.ok, ...(typeof c.note === "string" && c.note.trim() ? { note: c.note.trim() } : {}) };
}

function normaliseOpen(o: { title: string; owner: string; priority?: string }): GameHandoffOpenItem {
  const p = o.priority === "high" || o.priority === "medium" || o.priority === "low" ? o.priority : undefined;
  return { title: o.title.trim(), owner: o.owner.trim() || "human", ...(p ? { priority: p } : {}) };
}

function normaliseHuman(h: { prompt: string; success: string }): GameHandoffHumanPlay {
  return { prompt: h.prompt.trim(), success: h.success.trim() };
}