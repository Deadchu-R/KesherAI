import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";
import { Switch } from "../ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The quick answers' settings as GET /api/settings gives them. */
interface QuickSettings {
  localModel?: string;
  /** The one-off "large models in the daytime" ends at this time (ms). */
  largeUntil?: number;
  device: "gpu" | "cpu";
  daytime: boolean;
  idleMinutes: number;
  parallel: number;
  /** Quick answers a day from each provider asked by name. */
  providerCap: number;
}

/** GET /api/quick-ask/models. */
interface QuickModels {
  loaded: Array<{ device: "gpu" | "cpu"; path: string; slots: number }>;
  models: Array<{ name: string; path: string; sizeGiB: number; small: boolean }>;
}

/** A file's name without its folder and `.gguf`. */
const nameOf = (p: string) => p.split(/[\\/]/).pop()?.replace(/\.gguf$/i, "") ?? p;

/**
 * Settings → Connector → Quick answers (kesher_ask and POST /v1/ask, 14.12): which local model answers, and where it
 * runs (the graphics card, fast; or the processor, slower and the card stays free). A small model (up to 8 GB) may
 * answer in the daytime too; a larger one only in the night hours; none while a game runs. Also from the phone
 * (390 px: everything wraps). Each API call may choose its own with `device` and `model`.
 */
export function QuickAskCard() {
  const [q, setQ] = useState<QuickSettings | undefined>();
  const [m, setM] = useState<QuickModels | undefined>();
  useEffect(() => {
    void api<{ quickAsk?: QuickSettings }>("/api/settings").then((s) => setQ(s.quickAsk), () => undefined);
    void api<QuickModels>("/api/quick-ask/models").then(setM, () => undefined);
  }, []);
  if (!q) return null;
  const put = (v: Partial<Omit<QuickSettings, "localModel" | "largeUntil">> & { localModel?: string | null; largeUntil?: number | null }) => {
    const before = q;
    setQ({ ...q, ...v, ...(v.localModel === null ? { localModel: undefined } : {}), ...(v.largeUntil === null ? { largeUntil: undefined } : {}) } as QuickSettings);
    void api("/api/settings", { method: "PUT", body: { quickAsk: v } }).catch((e) => {
      setQ(before);
      toast((e as Error).message);
    });
  };
  const largeOn = (q.largeUntil ?? 0) > Date.now();
  const hhmm = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  /** Today at 23:00, when the night hours start anyway (or 12 hours ahead, the most). */
  const tonight = () => {
    const d = new Date();
    d.setHours(23, 0, 0, 0);
    return Math.min(d.getTime() > Date.now() + 60_000 ? d.getTime() : Date.now() + 12 * 3_600_000, Date.now() + 12 * 3_600_000);
  };
  const chosen = m?.models.find((x) => x.path.toLowerCase() === (q.localModel ?? "").toLowerCase());
  return (
    <Card as="section" variant="card" className="stack">
      <h3>⚡ {L("תשובות מהירות (מודל מקומי)", "Quick answers (local model)")}</h3>
      <p className="small muted">{L("המודל שעונה ל-kesher_ask ול-/v1/ask (למשל הסימולציות של בוטקה). נטען רק בשימוש, נפרק אחרי זמן בלי שימוש, ולא רץ כשמשחק פועל. מודל קטן (עד 8 GB) מותר גם ביום, מודל גדול רק בין 23:00 ל-08:00.", "The model that answers kesher_ask and /v1/ask (e.g. the Bootkeh simulations). Loads only when used, unloads after idle time, never runs while a game plays. A small model (up to 8 GB) may run in the daytime too, a large one only 23:00–08:00.")}</p>
      <label className="row wrap small">
        <span className="grow">{L("מודל", "Model")}</span>
        <Select className="ksel-field" value={chosen?.path ?? ""} onChange={(e) => put({ localModel: e.target.value || null })} aria-label={L("מודל לתשובות מהירות", "Quick-answer model")} dir="ltr">
          <option value="">{L("— ללא (מודל הצ'אט אם הוא מקומי) —", "— none (the chat model when local) —")}</option>
          {m?.models.map((x) => <option key={x.path} value={x.path}>{`${x.name} · ${x.sizeGiB} GB${x.small ? "" : L(" · לילה בלבד", " · night only")}`}</option>)}
        </Select>
      </label>
      <div className="row wrap small" role="radiogroup" aria-label={L("איפה הוא רץ", "Where it runs")}>
        <span className="grow">{L("איפה הוא רץ", "Where it runs")}</span>
        <label className="row"><input type="radio" name="quick-device" checked={q.device === "gpu"} onChange={() => put({ device: "gpu" })} /> {L("כרטיס מסך (מהיר)", "Graphics card (fast)")}</label>
        <label className="row"><input type="radio" name="quick-device" checked={q.device === "cpu"} onChange={() => put({ device: "cpu" })} /> {L("מעבד (איטי, הכרטיס פנוי)", "Processor (slow, card stays free)")}</label>
      </div>
      <label className="row wrap small">
        <span className="grow">{L("קריאות במקביל בכרטיס המסך", "Calls at once on the graphics card")}</span>
        <Select className="ksel-field" value={q.parallel} onChange={(e) => put({ parallel: Number(e.target.value) })} aria-label={L("קריאות במקביל", "Calls at once")}>
          {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("לפרוק אחרי (דקות בלי שימוש)", "Unload after (idle minutes)")}</span>
        <Select className="ksel-field" value={q.idleMinutes} onChange={(e) => put({ idleMinutes: Number(e.target.value) })} aria-label={L("דקות עד פריקה", "Idle minutes")}>
          {[...new Set([5, 10, 15, 30, 60, 120, q.idleMinutes])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </Select>
      </label>
      <label className="row wrap small">
        <span className="grow">{L("סף יומי לכל ספק ענן שמבקשים בשמו", "Daily limit for each cloud provider asked by name")}</span>
        <Select className="ksel-field" value={q.providerCap} onChange={(e) => put({ providerCap: Number(e.target.value) })} aria-label={L("סף יומי לתשובות מהירות לכל ספק", "Quick answers daily limit per provider")}>
          {[...new Set([0, 50, 100, 300, 600, 1000, 2000, q.providerCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n === 0 ? L("0 (כבוי)", "0 (off)") : n}</option>)}
        </Select>
      </label>
      <Switch checked={q.daytime} onChange={(on) => put({ daytime: on })} label={L("מודל קטן מותר גם ביום", "A small model may run in the daytime too")} />
      <div className="row wrap small" role="group" aria-label={L("מודל גדול ביום, חד-פעמי", "Large model in the daytime, one-off")}>
        <span className="grow" dir="auto">{largeOn ? L(`⚠ מודלים גדולים מותרים עכשיו עד ${hhmm(q.largeUntil!)} (נכבה לבד; לא בזמן משחק)`, `⚠ Large models allowed now until ${hhmm(q.largeUntil!)} (turns itself off; never during a game)`) : L("מודל גדול ביום, חד-פעמי (נכבה לבד):", "Large model in the daytime, one-off (turns itself off):")}</span>
        {largeOn ? (
          <button type="button" className="chip-text" onClick={() => put({ largeUntil: null })}>{L("כבה עכשיו", "Turn off now")}</button>
        ) : (
          <>
            <button type="button" className="chip-text" onClick={() => put({ largeUntil: Date.now() + 2 * 3_600_000 })}>{L("לשעתיים", "2 hours")}</button>
            <button type="button" className="chip-text" onClick={() => put({ largeUntil: tonight() })}>{L("עד 23:00", "Until 23:00")}</button>
          </>
        )}
      </div>
      {!!m?.loaded.length && (
        <p className="small muted" dir="auto">{L("טעון עכשיו: ", "Loaded now: ")}{m.loaded.map((x) => `${nameOf(x.path)} (${x.device === "gpu" ? L("כרטיס", "card") : L("מעבד", "processor")}, ×${x.slots})`).join(" · ")}</p>
      )}
      <p className="small muted" dir="ltr">POST /v1/ask {"{"} "prompt", "device": "gpu" | "cpu", "model": "{chosen?.name ?? "Qwen3.5-9B-UD-Q4_K_XL"}" {"}"} · GET /v1/ask/models</p>
    </Card>
  );
}
