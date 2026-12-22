import { useEffect, useState } from "react";
import { CardHead, SwitchRow } from "./ui/Rows";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { modelsBackLine, whyGameLine, type ModelsBack, type WhyGame } from "./models-back";
import { startPolling } from "./poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

type Rule = "light" | "ignore";
/** What counts as a game by how much a program takes (core heavy-app.ts `Thresholds`; all filled by the server). */
interface Limits { vramMb: number; gpuPct: number; gpuPctAlone: number; cpuOn: boolean; cpuPct: number; cpuSeconds: number; ramOn: boolean; ramGb: number }
interface Settings { gpuMode?: "auto" | "light" | "heavy"; thresholds?: Partial<Limits>; enabled: boolean; unloadGpu: boolean; keepCpuPool: boolean; pauseInbox: boolean; reloadWhenDone: boolean; chatOnCpu: boolean; stopRuns?: boolean; releaseMinutes?: number; programs: Record<string, Rule> }
interface Info { on: boolean; enabled: boolean; apps: string[]; why?: WhyGame[]; unloaded: string[]; chatOnCpu?: boolean; freed?: string[]; waits?: Array<"local-work" | "cpu-models">; reloadAt?: number; back?: ModelsBack; settings: Settings }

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
  const [vram, setVram] = useState<{ used: number; total: number } | null>(null);
  const loadVram = () => void api<{ gpus: Array<{ vramTotal: number; vramFree: number }> }>("/api/hardware").then((h) => { const g = h.gpus[0]; setVram(g && g.vramTotal > 0 ? { used: g.vramTotal - g.vramFree, total: g.vramTotal } : null); }, () => undefined);
  const load = () => { void api<Info>("/api/light-profile").then(setInfo, () => undefined); loadVram(); };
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
  /** One switch of the profile: a short name, its text state, and the long explanation as a hint line under it. */
  const flag = (key: Exclude<keyof Settings, "programs" | "releaseMinutes" | "thresholds" | "gpuMode">, he: string, en: string, hintHe?: string, hintEn?: string) => (
    <SwitchRow disabled={remote} checked={s[key] !== false} defaultChecked onChange={(v) => save({ [key]: v })} label={L(he, en)} {...(hintHe ? { hint: L(hintHe, hintEn ?? hintHe) } : {})} />
  );
  const setRule = (k: string, rule?: Rule) => {
    const next = { ...s.programs };
    if (rule) next[k] = rule;
    else delete next[k];
    save({ programs: next });
  };
  const entries = Object.entries(s.programs);
  const lim = s.thresholds ?? {};
  const setLimit = (patch: Partial<Limits>) => save({ thresholds: patch });
  /** One number box of the limits (a whole number inside its range; saved when the box is left). */
  const num = (key: Exclude<keyof Limits, "cpuOn" | "ramOn">, he: string, en: string, unit: string, min: number, max: number) => (
    <label className="row small wrap">
      <span className="grow">{L(he, en)}</span>
      <input type="number" inputMode="numeric" min={min} max={max} disabled={remote} defaultValue={lim[key]} key={`${key}-${lim[key]}`} dir="ltr" style={{ width: "6.5em", maxWidth: "100%" }}
        onBlur={(e) => { const v = Math.round(Number(e.target.value)); if (e.target.value !== "" && Number.isFinite(v) && v !== lim[key]) setLimit({ [key]: Math.min(max, Math.max(min, v)) }); }} />
      <span className="muted">{unit}</span>
    </label>
  );
  const why = whyGameLine(info.why, getLocale() === "he");

  return (
    <section className="card has-head stack light-profile">
      <CardHead icon="gamepad" title={L("פרופיל קל אוטומטי", "Automatic light profile")} state={info.on ? L("מצב משחק פעיל", "Game mode on") : s.enabled !== false ? L("מחכה למשחק", "Waiting for a game") : L("כבוי", "Off")} tone={info.on ? "warn" : "muted"} />
      <div className="row small wrap" role="group" aria-label={L("מצב כרטיס מסך", "GPU mode")}>
        {([["auto", "אוטומטי", "Auto"], ["heavy", "נעילה כבדה", "Lock Heavy"], ["light", "נעילה קלה", "Lock Light"]] as const).map(([m, he, en]) => (
          <button key={m} type="button" disabled={remote} aria-pressed={(s.gpuMode ?? "auto") === m} className={(s.gpuMode ?? "auto") === m ? "primary" : ""}
            onClick={() => { save({ gpuMode: m }); window.setTimeout(loadVram, 1500); }}>{L(he, en)}</button>
        ))}
        {vram && <span className="grow" dir="ltr"><progress max={vram.total} value={vram.used} /> {(vram.used / 1024 ** 3).toFixed(1)} / {(vram.total / 1024 ** 3).toFixed(0)} GB{info.on && info.apps[0] ? ` · ${info.apps[0]}` : ""}</span>}
      </div>
      {flag("enabled", "להפעיל פרופיל קל כשמשחק רץ", "Turn on the light profile while a game runs")}
      <p className={info.on ? "small" : "muted small"} dir="auto"><b>{lightLine(info)}</b>{lightDetail(info) && <span className="muted"> · <bdi>{lightDetail(info)}</bdi></span>}</p>
      {info.on && why && <p className="small" dir="auto">{L("למה זה משחק: ", "Why this is a game: ")}<bdi>{why}</bdi></p>}
      <p className="muted small">{L("מצב משחק מלא: משחק, תוכנה במסך מלא או תוכנה שמעסיקה את כרטיס המסך מפעילים אותו מיד; הוא נגמר אחרי שהמשחק סגור מספר הדקות שבחרת, ודקה אחר כך מודל הצ'אט חוזר.", "Full game mode: a game, a full-screen program or a program working the graphics card turns it on at once; it ends once the game has been closed for the minutes you chose, and a minute later the chat model comes back.")}</p>
      <label className="row small wrap">
        <span>{L("לחזור אחרי שהמשחק סגור", "Come back once the game is closed for")}</span>
        <select disabled={remote} value={s.releaseMinutes ?? 3} onChange={(e) => save({ releaseMinutes: Number(e.target.value) })}>
          {[1, 3, 5, 10, 15].map((m) => <option key={m} value={m}>{L(`${m} דק'`, `${m} min`)}</option>)}
        </select>
      </label>
      {flag("unloadGpu", "לשחרר את המודלים מכרטיס המסך", "Unload the models from the graphics card")}
      {flag("keepCpuPool", "להשאיר את המודלים הקטנים על המעבד פועלים", "Keep the small models on the processor running", "כבוי: הם נפרקים וכלום לא רץ עליהם.", "Off: they are unloaded and nothing runs on them.")}
      {flag("chatOnCpu", "הצ'אט עונה במודל הקטן על המעבד", "Chat answers on the small processor model", "בזמן המשחק המודל הקטן נשאר טעון והגדול לא נטען.", "While a game runs the small model stays loaded and the big one is not loaded.")}
      {flag("pauseInbox", "לעצור עבודה מקומית חדשה", "Stop new local work", "הפעלת מודל מקומי (צ'אט במודל הגדול, כלים, משימות, תמונות ווידאו) מקבלת הודעה קצרה; משימות בענן ממשיכות.", "A local model start (chat on the big model, tools, tasks, pictures and video) gets a short message; cloud tasks go on.")}
      {flag("stopRuns", "לעצור מיד ריצה מקומית שכבר רצה", "Stop a local run already going at once", "היא חוזרת לתור וממשיכה אחרי המשחק, לא נכשלת.", "It is put back and goes on after the game, not failed.")}
      {flag("reloadWhenDone", "לטעון את מודל הצ'אט חזרה", "Load the chat model back", "דקה אחרי שהמשחק נסגר.", "A minute after the game closes.")}
      <h3>{L("מה נחשב משחק לפי השימוש במשאבים", "What counts as a game by how much it takes")}</h3>
      <p className="muted small">{L("תוכנה שעוברת את הספים נחשבת משחק, גם אם היא לא ברשימת המשחקים. הרשימה למטה גוברת תמיד.", "A program over these limits counts as a game even when it is not on the games list. The list below always wins.")}</p>
      {num("gpuPct", "כרטיס מסך (3D), מעל", "Graphics card (3D), over", "%", 1, 100)}
      {num("vramMb", "זיכרון וידאו, מעל", "Video memory, over", "MB", 0, 262144)}
      {num("gpuPctAlone", "כרטיס מסך לבד כשהזיכרון לא מדווח (Windows), מעל", "Graphics card alone when memory is not reported (Windows), over", "%", 1, 100)}
      <SwitchRow disabled={remote} checked={lim.cpuOn === true} defaultChecked={false} onChange={(v) => setLimit({ cpuOn: v })} label={L("גם לפי המעבד", "Also by the processor")} />
      {lim.cpuOn === true && <>{num("cpuPct", "מעבד (כל הליבות), לפחות", "Processor (all cores), at least", "%", 1, 100)}{num("cpuSeconds", "ברצף של", "for", L("שניות", "seconds"), 10, 3600)}</>}
      <SwitchRow disabled={remote} checked={lim.ramOn === true} defaultChecked={false} onChange={(v) => setLimit({ ramOn: v })} label={L("גם לפי הזיכרון", "Also by memory")} />
      {lim.ramOn === true && num("ramGb", "זיכרון, לפחות", "Memory, at least", "GB", 1, 1024)}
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
