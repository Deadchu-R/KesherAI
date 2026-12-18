import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import "../control-card.css";
import "./vision-models.css";
import { startPolling } from "../poll";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One decision model as GET /api/models/decision shows it. */
interface DecisionModelView {
  id: string;
  name: string;
  installId: string;
  sizeGb: number;
  bf16Gb: number;
  vramGb: number;
  license: string;
  licenseUrl: string;
  installed: boolean;
  downloading: boolean;
  loaded: boolean;
  preflight: { ok: boolean; problems: string[] };
  note: { en: string; he: string };
}

interface DecisionState {
  models: DecisionModelView[];
  where: string;
  error?: string;
}

interface DecideResult {
  ok: boolean;
  best?: string;
  probabilities?: Array<{ option: string; p: number }>;
  error?: string;
}

/**
 * The Models screen's "Decision" tab: the optional decision models (Nemotron 3.5 Decision 8B), their license, the VRAM
 * and disk check, Install (nothing downloads until tapped), and a small "try it" form that calls /v1/decide. Works from
 * the phone too: the install and the call run on the computer.
 */
export function DecisionModelsSection() {
  const [s, setS] = useState<DecisionState | null>(null);
  const [msg, setMsg] = useState("");
  const [prompt, setPrompt] = useState("");
  const [options, setOptions] = useState("");
  const [result, setResult] = useState<DecideResult | null>(null);
  const [asking, setAsking] = useState(false);
  const load = () => api<DecisionState>("/api/models/decision").then((r) => { if (r && Array.isArray(r.models)) setS(r); }, () => undefined);
  useEffect(() => void load(), []);
  const live = !!s && s.models.some((m) => m.downloading);
  useEffect(() => {
    if (!live) return;
    return startPolling(() => void load(), 3000, { whenHidden: "pause", skipFirst: true });
  }, [live]);
  if (!s) return null;
  const install = (m: DecisionModelView) => {
    setMsg("");
    const force = !m.preflight.ok && window.confirm(`${m.preflight.problems.join("\n")}\n\n${L("להתקין בכל זאת?", "Install anyway?")}`);
    if (!m.preflight.ok && !force) return;
    void api(`/api/models/decision/${encodeURIComponent(m.id)}/install`, { method: "POST", body: force ? { force: true } : {} }).then(load, (e: Error) => setMsg(e.message));
  };
  const decide = () => {
    const list = options.split("\n").map((o) => o.trim()).filter(Boolean);
    setAsking(true);
    setResult(null);
    void api<DecideResult>("/v1/decide", { method: "POST", body: { prompt, options: list } })
      .then(setResult, (e: Error) => setResult({ ok: false, error: e.message }))
      .finally(() => setAsking(false));
  };
  const ready = s.models.some((m) => m.installed);
  return (
    <section className="card stack vision-models">
      <h2>{L("מודלי החלטה", "Decision models")}</h2>
      <p className="muted small" dir="auto">
        {L(
          "מודל מקומי שמקבל שאלה ורשימת אפשרויות ועונה הסתברות לכל אחת. סוכנים וניתוב משתמשים בו דרך /v1/decide והכלי kesher_decide. לא מותקן עד שתלחץ התקנה, נטען רק בשימוש הראשון, יורד מהזיכרון אחרי כמה דקות בלי שימוש, ולא רץ בזמן משחק.",
          "A local model that gets a question and a list of options and answers a probability for each. Agents and routing use it through /v1/decide and the kesher_decide tool. Nothing is installed until you tap Install; it loads at its first use, unloads after a few idle minutes, and never runs while a game plays.",
        )}
      </p>
      <ul className="vm-list">
        {s.models.map((m) => (
          <li key={m.id} className="vm-item">
            <div className="vm-head">
              <b dir="ltr">{m.name}</b>
              <span className="pill">{L("אופציונלי", "Optional")}</span>
              {m.installed ? <span className="pill ok">{L("מותקן", "Installed")}</span> : m.downloading ? <span className="pill">{L("מוריד…", "Downloading…")}</span> : null}
              {m.loaded && <span className="pill">{L("טעון עכשיו", "Loaded now")}</span>}
            </div>
            <p className="muted small" dir="auto">{getLocale() === "he" ? he$(m.note.he) : m.note.en}</p>
            <p className="muted small vm-facts">
              <span dir="ltr">~{m.sizeGb} GB (GGUF)</span> · <span>{L(`כ־${m.vramGb} GB זיכרון גרפי`, `about ${m.vramGb} GB VRAM`)}</span> · <a dir="ltr" href={m.licenseUrl} target="_blank" rel="noreferrer">{m.license}</a>
            </p>
            {!m.preflight.ok && !m.installed && <p className="muted small" dir="auto">⚠ {m.preflight.problems.join(" ")}</p>}
            {!m.installed && !m.downloading && (
              <button type="button" className="primary small" onClick={() => install(m)}>
                {L(`התקנה (~${m.sizeGb} GB)`, `Install (~${m.sizeGb} GB)`)}
              </button>
            )}
          </li>
        ))}
      </ul>
      {s.error && <p className="error small" dir="auto">{s.error}</p>}
      {msg && <p className="error small" dir="auto">{msg}</p>}
      <p className="muted small vm-where" dir="auto">
        {L("נשמר ב־", "Saved in ")}<span className="mono" dir="ltr">{s.where}</span>
      </p>
      {ready && (
        <>
          <h3>{L("לנסות", "Try it")}</h3>
          <textarea dir="auto" rows={2} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={L("השאלה", "The question")} />
          <textarea dir="auto" rows={3} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={L("אפשרות אחת בכל שורה", "One option per line")} />
          <button type="button" className="small" disabled={asking || !prompt.trim() || options.split("\n").filter((o) => o.trim()).length < 2} onClick={decide}>
            {asking ? L("חושב…", "Thinking…") : L("החלט", "Decide")}
          </button>
          {result?.probabilities && (
            <ul className="vm-list">
              {result.probabilities.map((p) => (
                <li key={p.option} dir="auto">{p.option === result.best ? <b>{p.option}</b> : p.option} · <span dir="ltr">{Math.round(p.p * 1000) / 10}%</span></li>
              ))}
            </ul>
          )}
          {result && !result.ok && <p className="error small" dir="auto">{result.error}</p>}
        </>
      )}
    </section>
  );
}
