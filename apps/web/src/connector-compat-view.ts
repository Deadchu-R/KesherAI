/**
 * "Does it work here?" for connectors, extensions and plugins (WORK_LIST category 8) as the interface shows it: the
 * server's report (core/connector-compat.ts) worded in Hebrew and English, and the chat surface the `connector_compat`
 * tool opens. No React and no network here, so it is tested on its own.
 */
import type { ResultExtra } from "./surfaces";

/** The surface data kind the `connector_compat` chat tool sets. */
export const COMPAT_DATA_KIND = "connector-compat";

/** One checked item, as `GET /api/connector-compat` sends it. */
export interface CompatItem {
  kind: "connector" | "extension" | "plugin";
  id: string;
  name: string;
  verdict: "works" | "partly" | "not";
  reasons: Array<{ code: string; level: "limit" | "info"; detail?: string }>;
  todo: string[];
  counts?: Record<string, number>;
}

/** The report. */
export interface CompatReport {
  items: CompatItem[];
  summary: Record<"works" | "partly" | "not", number>;
}

/** A pair of words. */
interface Words {
  he: string;
  en: string;
}

/** The pill of a verdict: tone and words. */
export function verdictBadge(v: CompatItem["verdict"]): Words & { tone: "good" | "warn" | "bad" } {
  return v === "works" ? { tone: "good", he: "עובד", en: "Works" } : v === "partly" ? { tone: "warn", he: "עובד חלקית", en: "Partly" } : { tone: "bad", he: "לא עובד", en: "Not working" };
}

/** What kind of thing it is. */
export function kindWords(k: CompatItem["kind"]): Words {
  return k === "plugin" ? { he: "תוסף", en: "plugin" } : k === "extension" ? { he: "הרחבה", en: "extension" } : { he: "מחבר", en: "connector" };
}

/**
 * One reason in both languages. `detail` (a name, a count, a short error) is added in `{d}`; it is data, never markup.
 *
 * @param code - The reason code from the server.
 * @param detail - Its short detail, if any.
 */
export function reasonWords(code: string, detail = ""): Words {
  const d = detail;
  switch (code) {
    case "unused-parts":
      return { he: `חלקים שאין להם מקביל ב-KesherAI: ${d}`, en: `Parts KesherAI has no equivalent for: ${d}` };
    case "skipped-files":
      return { he: `${d} קבצים דולגו (גדולים מדי או לא תקינים)`, en: `${d} files were skipped (too big or not valid)` };
    case "hook-events":
      return { he: `הוקים לאירועים שלא נתמכים כאן: ${d}`, en: `Hooks for events not used here: ${d}` };
    case "prompt-hooks":
      return { he: `${d} הוקים נשאלים את המודל המקומי (לא יוצא מהמחשב)`, en: `${d} hooks ask the local model (nothing leaves this computer)` };
    case "empty":
      return { he: "אין בו שום דבר שאפשר להשתמש בו כאן", en: "It brings nothing usable here" };
    case "dependency-version":
      return { he: `תוסף נדרש בגרסה לא מתאימה: ${d}`, en: `A needed plugin has the wrong version: ${d}` };
    case "runtime":
      return { he: `השרת הוא תוכנה (${d}) שצריכה להיות מותקנת במחשב; לא נבדק`, en: `Its server is a program (${d}) that must be installed on this computer; not checked` };
    case "signature-invalid":
      return { he: `החתימה של היוצר לא תקינה${d ? `: ${d}` : ""}`, en: `The publisher signature is not valid${d ? `: ${d}` : ""}` };
    case "signature-untrusted":
      return { he: "החתימה לא מגיעה מגורם מהימן", en: "The signature is not from a trusted authority" };
    case "no-sandbox":
      return { he: "התוכנות שלו רצות בלי ארגז חול", en: "Its programs run without the sandbox" };
    case "no-tools":
      return { he: "מחובר, אבל לא מציע שום כלי", en: "Connected, but it offers no tools" };
    case "connect-error":
      return { he: `החיבור נכשל${d ? `: ${d}` : ""}`, en: `Connecting failed${d ? `: ${d}` : ""}` };
    case "off":
      return { he: "כבוי", en: "Switched off" };
    default:
      return { he: code, en: code };
  }
}

/** What the owner still has to do, in both languages. */
export function todoWords(code: string): Words {
  switch (code) {
    case "turn-on":
      return { he: "להפעיל", en: "Turn it on" };
    case "approve-hooks":
      return { he: "לאשר את ההוקים בכרטיס התוסף", en: "Approve its hooks on the plugin card" };
    case "approve-servers":
      return { he: "לאשר את השרתים בכרטיס התוסף", en: "Approve its servers on the plugin card" };
    case "approve-extension":
      return { he: "לאשר הרצה בכרטיס ההרחבה", en: "Approve running it on the extension card" };
    case "fill-settings":
      return { he: "למלא את ההגדרות הנדרשות", en: "Fill in the required settings" };
    case "install-dependency":
      return { he: "להתקין או להפעיל את התוסף הנדרש", en: "Install or turn on the plugin it needs" };
    case "sign-in":
      return { he: "להתחבר לחשבון", en: "Sign in" };
    case "more-access":
      return { he: "להתחבר שוב עם הרשאות נוספות", en: "Sign in again with more access" };
    default:
      return { he: code, en: code };
  }
}

/** A short summary line for the card. */
export function summaryWords(s: CompatReport["summary"]): Words {
  const total = s.works + s.partly + s.not;
  if (!total) return { he: "אין מחברים, הרחבות או תוספים", en: "No connectors, extensions or plugins" };
  return { he: `${s.works} עובדים, ${s.partly} חלקית, ${s.not} לא`, en: `${s.works} work, ${s.partly} partly, ${s.not} not` };
}

/**
 * The item a `connector_compat` step opens.
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step succeeded.
 * @param extra - The step's surface data (`{ kind: "connector-compat", data: { at } }`).
 * @returns The item, or undefined when the step is not one.
 */
export function compatFromResult(tool: string, ok: boolean, extra?: ResultExtra): { kind: string; id: string; title: string; data: string } | undefined {
  if (tool !== "connector_compat" || !ok || extra?.surface?.kind !== COMPAT_DATA_KIND) return undefined;
  const raw = extra.surface.data as { at?: unknown } | undefined;
  const at = typeof raw?.at === "number" && Number.isFinite(raw.at) ? Math.round(raw.at) : undefined;
  return at === undefined ? undefined : { kind: COMPAT_DATA_KIND, id: `connector-compat-${at}`, title: "Connector check", data: JSON.stringify({ at }) };
}
