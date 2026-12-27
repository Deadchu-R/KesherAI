import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { startPolling } from "./poll";
import { toast } from "./library";
import { SwitchRow, StatusRow } from "./ui/Rows";
import { measureNotes, measureProgress, measureRows, nativeStateLine, verdictText, type NativeView } from "./native-capture-view";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * "Faster capture (experimental)" in Settings > Computer > Remote control, on the PC, on the phone and in the chat
 * panel (it is part of the remote page): the switch (default off), its state with the reason when it fell back to JPEG,
 * and a Measure button that runs native then JPEG on the PC and shows the numbers side by side. It acts by itself
 * through `/api/remote-desktop/native`, never through a chat message.
 */
export function NativeCaptureSection() {
  const [v, setV] = useState<NativeView | null>(null);
  const [now, setNow] = useState(Date.now());
  const running = v?.job.state === "running";
  const read = () => api<NativeView>("/api/remote-desktop/native").then(setV, () => undefined);
  const readRef = useRef(read);
  readRef.current = read;
  useEffect(() => void readRef.current(), []);
  // Polls only while a measurement runs (and not while the page is hidden).
  useEffect(() => {
    if (!running) return;
    const tick = setInterval(() => setNow(Date.now()), 500);
    const stop = startPolling(() => readRef.current(), 1500, { whenHidden: "pause", skipFirst: true });
    return () => {
      clearInterval(tick);
      stop();
    };
  }, [running]);
  if (!v) return null;
  const he = getLocale() === "he";
  const line = nativeStateLine(v, he);
  const save = (enabled: boolean) => void api<NativeView>("/api/remote-desktop/native", { method: "PUT", body: { enabled } }).then(setV, (e: Error) => toast(e.message));
  const measure = () => void api<NativeView>("/api/remote-desktop/native/measure", { method: "POST", body: {} }).then(setV, (e: Error) => toast(e.message));
  const last = v.measures.at(-1);
  return (
    <Card as="section" variant="card" className="stack native-capture" aria-label={L("קליטה מהירה (ניסיוני)", "Faster capture (experimental)")}>
      <SwitchRow
        checked={v.enabled || v.forcedByEnv}
        defaultChecked={false}
        disabled={v.forcedByEnv}
        onChange={save}
        label={L("קליטה מהירה (ניסיוני)", "Faster capture (experimental)")}
        hint={L("מסך חי חלק יותר בטלפון: קליטה וקידוד H.264 בכרטיס המסך, בלי להעמיס על המעבד. אם משהו נכשל, KesherAI חוזר לבד ל-JPEG.", "A smoother live screen on the phone: capture and H.264 encoding on the graphics card, light on the CPU. If anything fails, KesherAI goes back to JPEG by itself.")}
      />
      <StatusRow
        name={L("מצב", "State")}
        state={line.tone === "good" ? L("פעיל", "On") : line.tone === "warn" ? L("שים לב", "Note") : L("כבוי", "Off")}
        tone={line.tone}
        detail={line.text}
        {...(v.state === "fallback" ? { action: { label: L("נסה שוב", "Try again"), onClick: () => save(true) } } : {})}
      />
      {v.forcedByEnv && <p className="muted small" dir="auto">{L("מופעל בכוח על ידי משתנה הסביבה KESHER_NATIVE_CAPTURE, ולכן המתג נעול.", "Forced on by the KESHER_NATIVE_CAPTURE environment variable, so the switch is locked.")}</p>}
      <div className="row wrap">
        <Button variant="primary" type="button" disabled={running} onClick={measure}>
          {running ? L("מודד…", "Measuring…") : L("מדידה", "Measure")}
        </Button>
        <span className="muted small grow nc-hint" dir="auto">{L("בודק קליטה מהירה ואז JPEG, כמה שניות כל אחד, ומשווה. גללו משהו על מסך המחשב בזמן המדידה. אי אפשר בזמן שהטלפון צופה.", "Tests faster capture, then JPEG, a few seconds each, and compares. Scroll something on the PC's screen while it runs. Not while the phone is watching.")}</span>
      </div>
      {v.job.state === "running" && (
        <div role="status" className="stack small">
          <span dir="auto">{v.job.phase === "jpeg" ? L("עכשיו JPEG…", "Now JPEG…") : L("עכשיו קליטה מהירה…", "Now faster capture…")}</span>
          <progress max={100} value={measureProgress(v.job, now)} aria-label={L("התקדמות המדידה", "Measurement progress")} />
        </div>
      )}
      {v.job.state === "failed" && <p className="warn-note" role="status" dir="auto">{L("המדידה נכשלה: ", "The measurement failed: ")}{v.job.error}</p>}
      {last && (
        <div className="stack small nc-result">
          <strong dir="auto">{L("המדידה האחרונה", "Last measurement")} <span className="muted" dir="ltr">{new Date(last.at).toLocaleString()}</span></strong>
          <table className="nc-table">
            <thead>
              <tr><th scope="col" /><th scope="col">{L("מהירה", "Faster")}</th><th scope="col">JPEG</th></tr>
            </thead>
            <tbody>
              {measureRows(last, he).map((r) => (
                <tr key={r.label}><th scope="row" dir="auto">{r.label}</th><td dir="ltr">{r.native}</td><td dir="ltr">{r.jpeg}</td></tr>
              ))}
            </tbody>
          </table>
          <p dir="auto"><strong>{verdictText(last.verdict, he)}</strong></p>
          {measureNotes(last, he).map((n) => <p key={n} className="muted" dir="auto">{n}</p>)}
        </div>
      )}
    </Card>
  );
}
