/**
 * Automatic plugin updates as the interface shows them: the words for the last pass and the chat surface the
 * `plugin_update_status` tool opens. No React and no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `plugin_update_status` chat tool sets. */
export const UPDATES_DATA_KIND = "plugin-updates";

/** What `GET /api/claude-plugins/auto-update` says. */
export interface AutoUpdateState {
  on: boolean;
  hours: number;
  last: { at: number; refreshed: string[]; updated: string[]; failed: Array<{ name: string; reason: string }> } | null;
}

/** The choices of the interval, in hours. */
export const UPDATE_HOURS = [6, 12, 24, 72, 168] as const;

/**
 * One line about the last pass, in both languages.
 *
 * @param last - The server's last pass (null: none since KesherAI started).
 */
export function lastPassWords(last: AutoUpdateState["last"]): { he: string; en: string } {
  if (!last) return { he: "עדיין לא נבדק מאז שהאפליקציה עלתה.", en: "Not checked since KesherAI started." };
  const u = last.updated.length;
  const f = last.failed.length;
  const head = u ? { he: `עודכנו ${u}: ${last.updated.join(", ")}`, en: `${u} updated: ${last.updated.join(", ")}` } : { he: "הכול מעודכן", en: "Everything is up to date" };
  return f ? { he: `${head.he}; ${f} נכשלו`, en: `${head.en}; ${f} failed` } : head;
}

/**
 * The chat item for the tool's result, or undefined when the step is not the tool, failed, or has no read time.
 *
 * @param tool - The step's tool name.
 * @param ok - Whether the step worked.
 * @param extra - The step's surface data (`{ kind: "plugin-updates", data: { at } }`).
 */
export function updatesFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "plugin_update_status" || !ok || extra?.surface?.kind !== UPDATES_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: UPDATES_DATA_KIND, id: `plugin-updates-${at}`, title: "Plugin updates", data: JSON.stringify({ at }) };
}
