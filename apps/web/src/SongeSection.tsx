import { useEffect, useState } from "react";
import { CardHead, SwitchRow } from "./ui/Rows";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The trial's settings (core songe.ts `SongeSettings`; all filled by the server). */
interface Settings { enabled: boolean; port: number; model: string; nightFrom: string; nightTo: string; frontier: "off" | "codex"; frontierBudget: number }
interface Info { settings: Settings; plan: { proxy: boolean; deepDream: boolean; reason: string }; frontierAllowed: boolean; version: string | null }

/** Why the night training waits, in the user's language. */
function reasonText(r: string): string {
  const t: Record<string, [string, string]> = {
    off: ["כבוי", "Off"],
    "window ended": ["חלון הלילה נגמר, הכל נעצר", "The night window ended, everything stopped"],
    "outside the night window": ["מחוץ לחלון הלילה", "Outside the night window"],
    "a game runs": ["משחק רץ", "A game runs"],
    "the model is in use": ["המודל בשימוש", "The model is in use"],
  };
  const p = t[r];
  return p ? L(p[0], p[1]) : r;
}

/**
 * Settings → Computer: the Songe night trial (core routes/songe.ts). The local quick-ask model learns from use with a
 * LoRA trained only at night, with a one-tap rollback. Works from the phone too (over remote).
 */
export function SongeSection() {
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState("");
  const load = () => void api<Info>("/api/songe").then(setInfo, () => undefined);
  useEffect(load, []);
  if (!info) return null;
  const s = info.settings;
  const save = (patch: Partial<Settings>) => {
    setMsg("");
    api<Info>("/api/songe/settings", { method: "PUT", body: patch }).then(setInfo, (e: Error) => setMsg(e.message));
  };
  const rollback = () => {
    setMsg("");
    api<{ ok: boolean }>("/api/songe/rollback", { method: "POST" }).then(() => setMsg(L("חזרנו לגרסה הקודמת", "Back to the previous version")), (e: Error) => setMsg(e.message));
  };
  const state = !s.enabled ? L("כבוי", "Off") : info.plan.deepDream ? L("לומד עכשיו", "Learning now") : reasonText(info.plan.reason);
  return (
    <section className="card has-head stack songe">
      <CardHead icon="moon" title={L("ניסיון לילה: המודל המקומי לומד (Songe)", "Night trial: the local model learns (Songe)")} state={state} tone={info.plan.deepDream ? "warn" : "muted"} />
      <SwitchRow checked={s.enabled} onChange={(v) => save({ enabled: v })} label={L("הפעל את הניסיון", "Run the trial")} hint={L(`מודל: ${s.model}. אימון רק ${s.nightFrom}–${s.nightTo}, לא בזמן משחק; ב-${s.nightTo} הכל נעצר.`, `Model: ${s.model}. Training only ${s.nightFrom}–${s.nightTo}, never during a game; at ${s.nightTo} everything stops.`)} />
      <p className="small muted" dir="auto">
        {info.frontierAllowed ? L(`זיקוק ממודל ענן: Codex, עד $${s.frontierBudget} ללילה`, `Frontier distillation: Codex, up to $${s.frontierBudget} a night`) : L("זיקוק ממודל ענן: כבוי", "Frontier distillation: off")}
        {" · "}
        {info.version ? `songe ${info.version}` : L("גרסה עוד לא נקבעה", "Version not pinned yet")}
      </p>
      <div className="row">
        <button type="button" onClick={rollback}>{L("חזרה לגרסה הקודמת", "Roll back to the previous version")}</button>
      </div>
      {msg && <p className="small" dir="auto">{msg}</p>}
    </section>
  );
}
