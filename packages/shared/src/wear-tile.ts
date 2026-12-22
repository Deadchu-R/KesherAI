/**
 * The shared data of the watch's Tile and complication (WearTileComplication): one status, a short label, one
 * measured value, a timestamp and a deep link. Pure; the PC fills it, the watch only draws it.
 * Nothing private travels: no task titles, no chat text.
 */

/** Health and alert states, from calmest to most urgent. */
export const WEAR_TILE_STATES = ["ok", "busy", "quiet", "attention", "offline", "error"] as const;

/** One state of the tile. */
export type WearTileState = (typeof WEAR_TILE_STATES)[number];

/** The longest short label (a complication slot is tiny). */
export const WEAR_TILE_LABEL_MAX = 12;

/** The measured value of the tile (a count or a percent). */
export interface WearTileValue {
  /** The number shown. */
  n: number;
  /** What it counts. */
  unit: "tasks" | "approvals" | "percent";
}

/** What the tile and the complication draw. */
export interface WearTileComplication {
  v: 1;
  /** Health or alert state. */
  state: WearTileState;
  /** Short label, at most {@link WEAR_TILE_LABEL_MAX} characters. */
  label: string;
  /** The measured value; missing when there is none. */
  value?: WearTileValue;
  /** When it was computed (ms since 1970). */
  at: number;
  /** Where a tap goes: a `kesher://watch/` path of its own. */
  deepLink: string;
}

/** The deep link a tap opens for each state. */
export const WEAR_TILE_DEEP_LINKS: Record<WearTileState, string> = {
  ok: "kesher://watch/status",
  busy: "kesher://watch/tasks",
  quiet: "kesher://watch/status",
  attention: "kesher://watch/approvals",
  offline: "kesher://watch/connect",
  error: "kesher://watch/connect",
};

/**
 * Picks the state: error and offline win, then waiting approvals, then quiet hours, then running tasks.
 * @param i `online`/`error` for the connection, `approvals` waiting, `tasks` running, `quiet` hours in force.
 */
export function wearTileState(i: { online: boolean; error?: boolean; approvals: number; tasks: number; quiet: boolean }): WearTileState {
  if (i.error) return "error";
  if (!i.online) return "offline";
  if (i.approvals > 0) return "attention";
  if (i.quiet) return "quiet";
  if (i.tasks > 0) return "busy";
  return "ok";
}

/**
 * Builds the tile data.
 * @param i the same input as {@link wearTileState}, and `now` (ms since 1970).
 */
export function wearTileOf(i: { online: boolean; error?: boolean; approvals: number; tasks: number; quiet: boolean; now: number }): WearTileComplication {
  const n = (x: number) => (Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
  const approvals = n(i.approvals);
  const tasks = n(i.tasks);
  const state = wearTileState({ ...i, approvals, tasks });
  const tile: WearTileComplication = { v: 1, state, label: state, at: i.now, deepLink: WEAR_TILE_DEEP_LINKS[state] };
  if (state === "attention") tile.value = { n: approvals, unit: "approvals" };
  else if (state === "busy" || (state === "quiet" && tasks > 0)) tile.value = { n: tasks, unit: "tasks" };
  return tile;
}

/**
 * Whether a value is a well-formed {@link WearTileComplication}.
 * @param x any value.
 */
export function isWearTile(x: unknown): x is WearTileComplication {
  if (!x || typeof x !== "object") return false;
  const t = x as Record<string, unknown>;
  if (t.v !== 1 || !WEAR_TILE_STATES.includes(t.state as WearTileState)) return false;
  if (typeof t.label !== "string" || t.label.length === 0 || t.label.length > WEAR_TILE_LABEL_MAX) return false;
  if (typeof t.at !== "number" || !Number.isFinite(t.at)) return false;
  if (typeof t.deepLink !== "string" || !t.deepLink.startsWith("kesher://watch/")) return false;
  if (t.value !== undefined) {
    const v = t.value as Record<string, unknown> | null;
    if (!v || typeof v.n !== "number" || !Number.isFinite(v.n) || !["tasks", "approvals", "percent"].includes(v.unit as string)) return false;
  }
  return true;
}
