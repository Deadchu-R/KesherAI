import { useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { modelsBackLine, type ModelsBack } from "./models-back";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Rule = "light" | "ignore";
interface Settings { enabled: boolean; unloadGpu: boolean; keepCpuPool: boolean; pauseInbox: boolean; reloadWhenDone: boolean; chatOnCpu: boolean; programs: Record<string, Rule> }
interface Info { on: boolean; enabled: boolean; apps: string[]; unloaded: string[]; chatOnCpu?: boolean; freed?: string[]; waits?: Array<"local-work" | "cpu-models">; reloadAt?: number; back?: ModelsBack; settings: Settings }

/**
 * The status line of the light profile ("Light profile: on (Slay the Spire 2)"), also shown on the phone.
 *
 * @param p - The status from /api/light-profile.
 */
export function lightLine(p: Pick<Info, "on" | "enabled" | "apps">): string {
  if (!p.enabled) return L("פרופיל קל: כבוי", "Light profile: off");
  if (!p.on) return L("פרופיל קל: לא פעיל, המחשב פנוי", "Light profile: idle, the computer is free");
  return L(`פרופיל קל: פעיל (${p.apps.slice(0, 2).join(", ")})`, `Light profile: on (${p.apps.slice(0, 2).join(", ")})`);
}

/**
 * What the full game mode did, in a second line for the status: what was freed, what waits, and when the chat model returns.
 *
 * @param p - The status from /api/light-profile.
 * @param now - The time now (ms), for the minute before the chat model returns.
 * @returns The line, or an empty string when nothing was freed and nothing waits.
 */
export function lightDetail(p: Pick<Info, "on" | "unloaded" | "chatOnCpu" | "freed" | "waits" | "reloadAt" | "back">, now = Date.now()): string {
  const freed = p.freed ?? p.unloaded;
  const waits = [...(p.waits?.includes("local-work") ? [L("משימות ויצירות מקומיות", "local tasks and media jobs")] : []), ...(p.waits?.includes("cpu-models") ? [L("המודלים הקטנים על המעבד", "the small CPU models")] : [])];
  const parts = [
    freed.length ? L(`שוחררו: ${freed.join(", ")}`, `Freed: ${freed.join(", ")}`) : "",
    p.on && p.chatOnCpu ? L("הצ'אט עונה במודל הקטן על המעבד", "Chat answers on the small CPU model") : "",
    p.on && waits.length ? L(`ממתינים: ${waits.join(", ")} (משימות בענן ממשיכות)`, `Waiting: ${waits.join(", ")} (cloud tasks go on)`) : "",
    !p.on && p.reloadAt && p.reloadAt > now ? L("מודל הצ'אט חוזר בעוד דקה", "The chat model comes back in a minute") : "",
    !p.on && p.back ? modelsBackLine(p.back, getLocale() === "he") : "",
  ];
  return parts.filter(Boolean).join(" · ");
}

/**
 * Settings → Computer: the automatic light profile (heavy-app.ts). A game or a full-screen program makes KesherAI step
 * aside; what it does is set here, and a program can be forced to count ("light") or never count ("ignore"). The status
 * shows on the phone too; the settings change only on the computer.
 */
export function LightProfileSection() {
  const [info, setInfo] = useState<Info | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const remote = isRemote();
  const load = () => void api<Info>("/api/light-profile").then(setInfo, () => undefined);
  useEffect(() => {
    load();
    const t = startPolling(load, 5000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  if (!info) return null;
  const s = info.settings;
  const save = (patch: Partial<Settings>) => {
    setError("");
    api<Info>("/api/light-profile", { method: "PUT", body: patch }).then(setInfo, (e: Error) => setError(e.message));
  };
  const flag = (key: Exclude<keyof Settings, "programs">, he: string, en: string) => (
    <label className="row small"><input type="checkbox" disabled={remote} checked={s[key]} onChange={(e) => save({ [key]: e.target.checked })} /> {L(he, en)}</label>
  );
  const setRule = (k: string, rule?: Rule) => {
    const next = { ...s.programs };
    if (rule) next[k] = rule;
    else delete next[k];
    save({ programs: next });
  };
  const entries = Object.entries(s.programs);

  return (
    <section className="card stack light-profile">
      <div className="row">
        <h2 className="grow">{L("פרופיל קל אוטומטי", "Automatic light profile")}</h2>
        {flag("enabled", "פעיל", "On")}
      </div>
      <p className={info.on ? "small" : "muted small"} dir="auto"><b>{lightLine(info)}</b>{lightDetail(info) && <span className="muted"> · <bdi>{lightDetail(info)}</bdi></span>}</p>
      <p className="muted small">{L("מצב משחק מלא: משחק או תוכנה במסך מלא מפעילים אותו; הוא נגמר דקה אחרי שהמחשב שקט, ורק אז, אחרי עוד דקה, מודל הצ'אט חוזר.", "Full game mode: a game or a full-screen program turns it on; it ends a minute after the computer is quiet, and a minute later the chat model comes back.")}</p>
      {flag("unloadGpu", "לשחרר את המודלים מכרטיס המסך", "Unload the models from the graphics card")}
      {flag("keepCpuPool", "להשאיר את המודלים הקטנים על המעבד פועלים (כבוי: הם נפרקים וכלום לא רץ עליהם)", "Keep the small models on the processor running (off: they are unloaded and nothing runs on them)")}
      {flag("chatOnCpu", "בזמן המשחק, הצ'אט עונה במודל הקטן על המעבד (נשאר טעון) ולא טוען את המודל הגדול", "While it is on, chat answers on the small CPU model (kept loaded), not the big one")}
      {flag("pauseInbox", "להשהות עבודה מקומית (משימות עצמיות, מודל מקומי, תמונות ווידאו); משימות בענן ממשיכות", "Pause local work (self-work, local-model tasks, pictures and video); cloud tasks go on")}
      {flag("reloadWhenDone", "לטעון את מודל הצ'אט חזרה דקה אחרי שהמשחק נסגר", "Load the chat model back a minute after the game closes")}
      <h3>{L("תוכנות", "Programs")}</h3>
      {entries.length === 0 && <p className="muted small">{L("אין תוכנות ברשימה.", "No programs in the list.")}</p>}
      {entries.map(([k, rule]) => (
        <div className="row small" key={k}>
          <b className="grow" dir="ltr">{k}</b>
          <select value={rule} disabled={remote} onChange={(e) => setRule(k, e.target.value as Rule)}>
            <option value="light">{L("תמיד קל", "Always light")}</option>
            <option value="ignore">{L("להתעלם", "Ignore")}</option>
          </select>
          <button type="button" disabled={remote} onClick={() => setRule(k)} aria-label={L("הסר", "Remove")}>✕</button>
        </div>
      ))}
      {!remote && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { setRule(name.trim().replace(/\.exe$/i, "").toLowerCase(), "light"); setName(""); } }}>
          <input className="grow" dir="auto" value={name} maxLength={120} placeholder={L("שם תוכנה, למשל blender", "Program name, e.g. blender")} onChange={(e) => setName(e.target.value)} />
          <button type="submit">{L("הוסף", "Add")}</button>
        </form>
      )}
      {error && <p className="small error" dir="auto">{error}</p>}
    </section>
  );
}
