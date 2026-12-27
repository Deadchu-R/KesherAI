import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { surfaceTimes, type SurfaceTime } from "../surface-timing";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What `GET /api/media/encoders` answers (core/video-encoder.ts). */
interface Report {
  setting: string;
  tried: Array<{ id: string; ok: boolean }>;
  picked: string;
  noFfmpeg?: boolean;
}

/** Each encoder's name in the list. */
const NAMES: Record<string, { he: string; en: string }> = {
  libx264: { he: "המעבד (x264)", en: "Processor (x264)" },
  h264_nvenc: { he: "NVIDIA ‏(NVENC)", en: "NVIDIA (NVENC)" },
  h264_amf: { he: "AMD ‏(AMF)", en: "AMD (AMF)" },
  h264_qsv: { he: "Intel ‏(Quick Sync)", en: "Intel (Quick Sync)" },
  h264_videotoolbox: { he: "Mac ‏(VideoToolbox)", en: "Mac (VideoToolbox)" },
  h264_vaapi: { he: "Linux ‏(VAAPI)", en: "Linux (VAAPI)" },
};
const nameOf = (id: string): string => (NAMES[id] ? L(NAMES[id].he, NAMES[id].en) : id);

/**
 * Settings › Computer: which encoder makes the phone editor's preview copies and exports. "Automatic" uses the
 * graphics card's encoder when its test encode works here (the processor stays free while a game runs), else x264.
 * Works from the phone too: it only changes how the PC encodes.
 */
export function VideoEncoderSection() {
  const [r, setR] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const load = (again = false) => {
    setBusy(true);
    void api<Report>(`/api/media/encoders${again ? "?again=1" : ""}`).then(setR, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  useEffect(() => {
    load();
  }, []);
  if (!r) return null;
  const choose = (encoder: string) => {
    setBusy(true);
    void api<Report>("/api/media/encoders", { method: "PUT", body: { encoder } }).then(setR, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  const works = new Set(r.tried.filter((t) => t.ok).map((t) => t.id));
  const options = ["auto", "libx264", ...r.tried.map((t) => t.id)];
  if (!options.includes(r.setting)) options.push(r.setting);
  return (
    <Card as="section" variant="card" className="stack video-encoder">
      <h2>{L("קידוד וידאו", "Video encoding")}</h2>
      <p className="muted">{L("מה מכין את עותקי התצוגה והייצוא של עורך הווידאו (גם בטלפון). כרטיס המסך מהיר יותר ומשאיר את המעבד פנוי בזמן משחק; המעבד עובד בכל מחשב. אם הכרטיס נכשל, הקידוד חוזר למעבד לבד.", "What makes the video editor's preview copies and exports (the phone's too). The graphics card is faster and leaves the processor free while a game runs; the processor works on every computer. If the card fails, the encode goes back to the processor by itself.")}</p>
      <label className="stack" style={{ gap: "var(--sp-1)" }}>
        <span className="small">{L("מקודד", "Encoder")}</span>
        <Select className="ksel-field" value={r.setting} disabled={busy} onChange={(e) => choose(e.target.value)} style={{ maxWidth: "100%" }}>
          {options.map((id) => (
            <option key={id} value={id}>
              {id === "auto" ? L(`אוטומטי (עכשיו: ${nameOf(r.picked)})`, `Automatic (now: ${nameOf(r.picked)})`) : nameOf(id) + (id === "libx264" || works.has(id) ? "" : L(" — לא עובד במחשב הזה", " — does not work on this computer"))}
            </option>
          ))}
        </Select>
      </label>
      {r.noFfmpeg ? (
        <p className="muted small">{L("FFmpeg עוד לא הותקן: הוא יורד בפעם הראשונה שפותחים וידאו בעורך, ואז אפשר לבדוק את הכרטיס.", "FFmpeg is not installed yet: it downloads the first time a video opens in the editor; then the card can be checked.")}</p>
      ) : (
        <p className="muted small">
          {r.tried.length ? r.tried.map((t) => `${nameOf(t.id)} ${t.ok ? "✓" : "✗"}`).join(" · ") : L("לא נמצא מקודד של כרטיס מסך ב-FFmpeg הזה.", "This FFmpeg has no graphics-card encoder.")}
          {r.setting !== "auto" && r.setting !== "libx264" && r.picked === "libx264" && L(" · הבחירה לא עובדת כאן, משתמשים במעבד.", " · That choice does not work here; the processor is used.")}
        </p>
      )}
      {!r.noFfmpeg && <Button style={{ alignSelf: "start" }} disabled={busy} onClick={() => load(true)}>{L("בדוק שוב (דרייבר או כרטיס חדש)", "Check again (new driver or card)")}</Button>}
      {!r.noFfmpeg && !isRemote() && <EncoderBench name={nameOf} />}
      <SurfaceTimes />
    </Card>
  );
}

/**
 * "Measure encoders" (core encoder-bench.ts): encodes a 10-second 1080p test clip with each working encoder and shows
 * seconds, times real time and the whole processor's busy share (start a game first to see its cost beside one). This
 * computer only; the encode goes nowhere, nothing is written.
 */
function EncoderBench({ name }: { name: (id: string) => string }) {
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<string[]>([]);
  const run = () => {
    setBusy(true);
    setLines([]);
    api<{ rows: Array<{ encoder: string; seconds?: number; speed?: number; cpuPercent?: number; error?: string }>; seconds: number }>("/api/media/encoders/bench", { method: "POST", body: { seconds: 10 } })
      .then((r) => setLines(r.rows.map((x) => (x.error ? `${name(x.encoder)}: ${x.error}` : `${name(x.encoder)}: ${x.seconds} s / ${r.seconds} s · ${x.speed}× · CPU ${x.cpuPercent}%`))), (e: Error) => setLines([e.message]))
      .finally(() => setBusy(false));
  };
  return (
    <div className="stack">
      <Button style={{ alignSelf: "start" }} disabled={busy} onClick={run}>{busy ? L("מודד…", "Measuring…") : L("מדוד מקודדים", "Measure encoders")}</Button>
      {lines.length > 0 && <ul className="small muted" aria-label={L("תוצאות המדידה", "Measurement results")}>{lines.map((t, i) => <li key={i} dir="auto"><bdi>{t}</bdi></li>)}</ul>}
    </div>
  );
}

/**
 * "Surface times": how long each chat panel took to open in this browser (the phone over remote too, since it reads this
 * page's own timings, surface-timing.ts); the newest ten, with the code's load time. Nothing leaves the device.
 */
function SurfaceTimes() {
  const [rows, setRows] = useState<SurfaceTime[] | null>(null);
  return (
    <div className="stack">
      <Button style={{ alignSelf: "start" }} onClick={() => setRows(surfaceTimes().slice(-10).reverse())}>{L("זמני פתיחת חלוניות", "Panel open times")}</Button>
      {rows && (rows.length ? <ul className="small muted">{rows.map((t, i) => <li key={i}><bdi>{t.id}: {t.openMs} ms{t.loadMs !== undefined ? ` (${L("טעינה", "load")} ${t.loadMs} ms)` : ""}</bdi></li>)}</ul> : <p className="small muted">{L("עוד לא נפתחה חלונית בצ'אט הזה. פתחו כמה ונסו שוב.", "No panel has opened yet. Open a few in a chat and try again.")}</p>)}
    </div>
  );
}
