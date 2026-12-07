/**
 * The OS sandbox of Claude Code plugins as the interface shows it (WORK_LIST category 8): the badge on a plugin card, its
 * words in Hebrew and English, and the chat surface the `plugin_sandbox_status` tool opens. No React and no network
 * here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** How a plugin's programs run (the server's `PluginInfo.sandbox`). */
export interface PluginSandboxInfo {
  /** `on`: sandboxed; `none`: it brings no program; `off`: the setting is off; `no-tool`: no working tool here; `unsupported-os`: Windows. */
  state: "on" | "none" | "off" | "no-tool" | "unsupported-os";
  tool?: "bwrap" | "sandbox-exec";
  /** The user allowed its programs the network. */
  network: boolean;
}

/** The surface data kind the `plugin_sandbox_status` chat tool sets. */
export const SANDBOX_DATA_KIND = "plugin-sandbox";

/** What a badge says: a tone for the pill and the two languages. */
export interface SandboxBadge {
  tone: "good" | "warn";
  he: string;
  en: string;
  /** One line that explains it (in both languages). */
  whyHe: string;
  whyEn: string;
}

/**
 * The badge of one plugin, or undefined when it brings no program (nothing to sandbox, nothing to say).
 * "Not sandboxed" is always visible and says why; it is never hidden.
 *
 * @param s - The plugin's (or extension's) sandbox info.
 * @param kind - Whose programs: a Claude Code plugin's, or a `.mcpb` extension's server (only the "Sandboxed" words differ).
 */
export function sandboxBadge(s: PluginSandboxInfo, kind: "plugin" | "extension" = "plugin"): SandboxBadge | undefined {
  const tool = s.tool === "bwrap" ? "bwrap" : "sandbox-exec";
  switch (s.state) {
    case "none":
      return undefined;
    case "on":
      return kind === "extension"
        ? { tone: "good", he: "בארגז חול", en: "Sandboxed", whyHe: `השרת של ההרחבה רץ בבידוד (${tool}): רק התיקייה שלה, בלי מפתחות ו-SSH.`, whyEn: `The extension's server runs isolated (${tool}): only its own folder, never your keys or SSH.` }
        : { tone: "good", he: "בארגז חול", en: "Sandboxed", whyHe: `התוכנות של התוסף רצות בבידוד (${tool}): רק התיקייה שלו, בלי מפתחות ו-SSH.`, whyEn: `The plugin's programs run isolated (${tool}): only their own folder, never your keys or SSH.` };
    case "off":
      return { tone: "warn", he: "לא בארגז חול", en: "Not sandboxed", whyHe: "הארגז חול כבוי בהגדרות.", whyEn: "The sandbox is turned off in the setting." };
    case "unsupported-os":
      return { tone: "warn", he: "לא בארגז חול", en: "Not sandboxed", whyHe: "ב-Windows אין עדיין בידוד כזה: התוכנות רצות עם ההרשאות שלך.", whyEn: "There is no such isolation on Windows yet: the programs run with your permissions." };
    default:
      return { tone: "warn", he: "לא בארגז חול", en: "Not sandboxed", whyHe: "במחשב הזה אין כלי בידוד שעובד (bwrap או sandbox-exec).", whyEn: "This computer has no working isolation tool (bwrap or sandbox-exec)." };
  }
}

/** The network line of a plugin that has programs: closed unless the user opened it. */
export function networkWords(network: boolean): { he: string; en: string } {
  return network ? { he: "אינטרנט פתוח", en: "Network allowed" } : { he: "אינטרנט חסום", en: "Network blocked" };
}

/**
 * The item a `plugin_sandbox_status` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "plugin-sandbox", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function sandboxFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "plugin_sandbox_status" || !ok || extra?.surface?.kind !== SANDBOX_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: SANDBOX_DATA_KIND, id: `plugin-sandbox-${at}`, title: "Plugin sandbox", data: JSON.stringify({ at }) };
}
