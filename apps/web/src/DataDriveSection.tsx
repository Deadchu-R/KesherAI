import { listOf, withLists } from "./safe-answer";
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { startPolling } from "./poll";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";
import { Select } from "./ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const GB = 1024 ** 3;
const size = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1048576))} MB`);

/** `GET /api/storage/data-drive` (packages/core/src/routes/data-drive.ts). */
interface Info {
  setting: string;
  next: string | null;
  active: string | null;
  onSystemDrive: boolean;
  folder: string;
  drives: Array<{ id: string; label?: string; freeBytes: number; totalBytes: number; system?: boolean; autoEligible: boolean }>;
  sizes: { tmp: number; checkpoints: number; downloads: number; logs: number } | null;
  movable: { folders: string[]; bytes: number };
  move: { state: "idle" | "running" | "done" | "error"; doneBytes: number; totalBytes: number; error?: string };
  freed: { freed: Record<string, number> };
}

/**
 * "Bulky data drive": where KesherAI keeps temp, checkpoints, caches and logs (Settings and PC Health). Shows the
 * chosen drive and what lives there, lets the person pick another drive (applies at the next start) and move the old
 * checkpoints and caches there once. Only calls the PC's API, so it works from the phone.
 */
export function DataDriveSection() {
  const [info, setInfo] = useState<Info | null>(null);
  /** An answer with its lists made real (safe-answer.ts); kept as it was when the answer is not one. */
  const take = (r: unknown) => setInfo((old) => { const i = withLists<Info>(r, ["drives"]); return i ? { ...i, movable: { folders: listOf<string>(i.movable?.folders), bytes: typeof i.movable?.bytes === "number" ? i.movable.bytes : 0 } } : old; });
  const load = () => void api<unknown>("/api/storage/data-drive").then(take, () => undefined);
  useEffect(load, []);
  useEffect(() => {
    if (info?.move.state !== "running") return;
    const t = startPolling(load, 2000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [info?.move.state]);
  if (!info) return null;
  const choose = (setting: string) => void api<unknown>("/api/storage/data-drive", { method: "PUT", body: { setting } }).then(take, (e: Error) => toast(e.message));
  const move = () => void api<unknown>("/api/storage/data-drive/move", { method: "POST" }).then(take, (e: Error) => toast(e.message));
  const freed = Object.values(info.freed.freed).reduce((a, b) => a + b, 0);
  const pending = info.next !== info.active;
  return (
    <Card as="section" variant="card" className="stack data-drive-card">
      <h3>{L("כונן לנתונים כבדים", "Bulky data drive")}</h3>
      <p className="muted small">
        {L(`תיקיית עבודה זמנית, נקודות שחזור, מטמון הורדות, מתקינים ויומנים נשמרים ב-⁦${info.folder}⁩ ולא בכונן Windows.`, `Work temp, checkpoints, download cache, installers and logs live in ${info.folder}, not on the Windows drive.`)}
      </p>
      <label className="row">
        <span className="grow">{L("כונן", "Drive")}</span>
        <Select className="ksel-field" value={info.setting} onChange={(e) => choose(e.target.value)}>
          <option value="auto">{L("אוטומטי (הכונן הפנוי ביותר)", "Automatic (most free space)")}</option>
          <option value="system">{L("כונן המערכת", "System drive")}</option>
          {info.drives.map((d) => (
            <option key={d.id} value={d.id}>{`${d.id}${d.label ? ` ${d.label}` : ""} · ${size(d.freeBytes)} ${L("פנויים", "free")}`}</option>
          ))}
        </Select>
      </label>
      <p className="small">
        {L("בשימוש כעת", "In use now")}: <strong>{info.active ?? "—"}</strong>
        {pending && <span className="muted"> · {L(`ייכנס לתוקף בהפעלה הבאה (${info.next ?? "—"})`, `applies at the next start (${info.next ?? "—"})`)}</span>}
      </p>
      {info.sizes && <p className="muted small">{L(`זמני ${size(info.sizes.tmp)} · נקודות שחזור ${size(info.sizes.checkpoints)} · הורדות ${size(info.sizes.downloads)} · יומנים ${size(info.sizes.logs)}`, `Temp ${size(info.sizes.tmp)} · checkpoints ${size(info.sizes.checkpoints)} · downloads ${size(info.sizes.downloads)} · logs ${size(info.sizes.logs)}`)}</p>}
      {freed > 0 && <p className="muted small">{L(`הניקוי האוטומטי פינה ${size(freed)} מאז ההפעלה`, `Auto-clean freed ${size(freed)} since start`)}</p>}
      {!info.onSystemDrive && info.movable.bytes > 0 && info.move.state !== "running" && (
        <Button type="button" onClick={move}>{L(`העבר נתונים קיימים לכונן (${size(info.movable.bytes)})`, `Move existing bulky data to the drive (${size(info.movable.bytes)})`)}</Button>
      )}
      {info.move.state === "running" && <p className="small">{L(`מעביר… ${size(info.move.doneBytes)} מתוך ${size(info.move.totalBytes)}`, `Moving… ${size(info.move.doneBytes)} of ${size(info.move.totalBytes)}`)}</p>}
      {info.move.state === "done" && <p className="small">{L("הועתק. העותק הישן יימחק בהפעלה הבאה. פרויקטים ומודלים לא זזים.", "Copied. The old copy is removed at the next start. Projects and models are not moved.")}</p>}
      {info.move.state === "error" && <p className="small">{info.move.error}</p>}
    </Card>
  );
}
