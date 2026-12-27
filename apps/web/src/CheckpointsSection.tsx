import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const GB = 1024 ** 3;
const size = (b: number) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : `${Math.max(0, Math.round(b / 1048576))} MB`);

/** `GET /api/checkpoints` (packages/core/src/routes/checkpoints.ts). */
interface Info {
  bytes: number;
  stores: number;
  checkpoints: number;
  retentionDays: number;
  maxGb: number;
}

/**
 * Coding-session checkpoints on disk: what they take, how long they are kept, the size limit, and "Clean old
 * checkpoints". Works from the phone (it only calls the PC's API). Used in Settings and in PC Health.
 */
export function CheckpointsSection() {
  const [info, setInfo] = useState<Info | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api<Info>("/api/checkpoints").then(setInfo, () => undefined), []);
  if (!info) return null;
  const save = (body: Partial<Pick<Info, "retentionDays" | "maxGb">>) => void api<Info>("/api/checkpoints", { method: "PUT", body }).then(setInfo, (e: Error) => toast(e.message));
  const clean = async () => {
    setBusy(true);
    try {
      const r = await api<Info & { freed: number }>("/api/checkpoints/clean", { method: "POST" });
      setInfo(r);
      toast(L(`נוקו נקודות שחזור ישנות: ${size(r.freed)} שוחררו`, `Old checkpoints cleaned: ${size(r.freed)} freed`));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card as="section" variant="card" className="stack checkpoints-card">
      <h3>{L("נקודות שחזור של צ'אטי קוד", "Coding checkpoints")}</h3>
      <p className="muted small">
        {L(`תופסות ${size(info.bytes)} בכונן (${info.checkpoints} נקודות). קבצים זהים נשמרים פעם אחת לכל תיקיית פרויקט; קבצים מעל 50MB ותיקיות מטמון/בנייה לא נשמרים. כשנשארים פחות מ-20GB פנויים השמירה נעצרת.`, `Taking ${size(info.bytes)} on the drive (${info.checkpoints} points). Identical files are stored once per project folder; files over 50 MB and cache/build folders are skipped. Below 20 GB free, saving pauses.`)}
      </p>
      <label className="row">
        <span className="grow">{L("לשמור (ימים)", "Keep (days)")}</span>
        <input type="number" inputMode="numeric" min={1} max={365} style={{ width: 80 }} defaultValue={info.retentionDays} onBlur={(e) => save({ retentionDays: Math.round(Number(e.target.value)) })} />
      </label>
      <label className="row">
        <span className="grow">{L("מקסימום (GB)", "Size limit (GB)")}</span>
        <input type="number" inputMode="decimal" min={0.5} max={500} step={0.5} style={{ width: 80 }} defaultValue={info.maxGb} onBlur={(e) => save({ maxGb: Number(e.target.value) })} />
      </label>
      <Button type="button" disabled={busy} onClick={() => void clean()}>{busy ? L("מנקה…", "Cleaning…") : L("נקה נקודות שחזור ישנות", "Clean old checkpoints")}</Button>
    </Card>
  );
}
