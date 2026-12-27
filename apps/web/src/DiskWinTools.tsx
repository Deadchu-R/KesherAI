import { useEffect, useState } from "react";
import { api } from "./api";
import { L, size } from "./disk-ui";
import { Button } from "./ui/Button.js";

interface TaskCard { id: string; he: string; en: string; riskHe: string; riskEn: string; undo?: { he: string; en: string } }
interface Step { id: string; he: string; en: string; command?: string; runs: boolean; approval?: boolean }
interface Plan { kind: "compact" | "move"; path: string; bytes: number; steps: Step[] }
/** The recommendations this part reads (the same objects DiskManager has). */
interface RecLite { ruleId: string; path: string; bytes: number }

/** Which found place says how much each Windows task can free (the others cannot be known in advance). */
const SIZE_FROM: Record<string, string> = { "windows-old": "windows-old", "hibernate-off": "hiberfil" };

/**
 * PC Health's disk manager, Windows part: (1) Windows' own cleaning tools from a FIXED list (the screen sends only an
 * id; each is explained with its risk and needs one confirmation, then one Windows prompt on the computer), and
 * (2) WSL / Docker virtual disks: "compact" (only after you approve stopping WSL) and "move to another drive" as
 * steps to follow. A virtual disk is never deleted. Works from the phone too: it only calls the PC's API.
 */
export function DiskWinTools({ recs, onDone }: { recs: RecLite[]; onDone: (msg: string) => void }) {
  const [tasks, setTasks] = useState<TaskCard[]>([]);
  const [ask, setAsk] = useState<string | undefined>();
  const [plan, setPlan] = useState<Plan | undefined>();
  const [stop, setStop] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api<{ available: boolean; tasks: TaskCard[] }>("/api/pc-health/disk/win-tasks").then((r) => setTasks(r.available ? r.tasks : []), () => undefined), []);
  const disks = recs.filter((r) => r.ruleId === "vhdx");
  if (!tasks.length && !disks.length) return null;

  const runTask = async (id: string) => {
    setAsk(undefined);
    setBusy(true);
    try {
      const r = await api<{ freed: number }>("/api/pc-health/disk/win-task", { method: "POST", body: { id, confirm: true } });
      onDone(r.freed > 0 ? L(`שוחררו ${size(r.freed)}`, `Freed ${size(r.freed)}`) : L("הכלי סיים. לא נמדד מקום חדש (ייתכן שיתפנה אחרי הפעלה מחדש)", "The tool finished. No new space measured (it may show after a restart)"));
    } catch (e) {
      onDone((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openPlan = (path: string, kind: Plan["kind"]) => {
    setStop(false);
    void api<Plan>(`/api/pc-health/disk/vhdx?kind=${kind}&path=${encodeURIComponent(path)}`).then(setPlan, (e: Error) => onDone(e.message));
  };
  const compact = async (path: string) => {
    setBusy(true);
    try {
      const r = await api<{ freed: number }>("/api/pc-health/disk/vhdx/compact", { method: "POST", body: { path, approveStopWsl: true } });
      setPlan(undefined);
      onDone(r.freed > 0 ? L(`הדיסק הווירטואלי התכווץ ב-${size(r.freed)}`, `The virtual disk shrank by ${size(r.freed)}`) : L("הכיווץ הסתיים, אין מה לכווץ כרגע", "Compact finished, nothing to give back right now"));
    } catch (e) {
      onDone((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack disk-wintools">
      {tasks.length > 0 && (
        <>
          <strong>{L("כלי הניקוי של Windows", "Windows' own cleaning tools")}</strong>
          <p className="muted small" dir="auto">{L("רשימה קבועה של כלים רשמיים של Windows. כל אחד מוסבר, דורש אישור, ואז אישור אחד של Windows על המחשב.", "A fixed list of Windows' official tools. Each is explained, needs your confirmation, then one Windows prompt on the computer.")}</p>
          <ul className="disk-entries">
            {tasks.map((t) => {
              const from = recs.find((r) => r.ruleId === SIZE_FROM[t.id]);
              return (
                <li key={t.id} className="disk-entry stack">
                  <span className="small" dir="auto">{L(t.he, t.en)}{from ? L(` · עד ${size(from.bytes)}`, ` · up to ${size(from.bytes)}`) : ""}</span>
                  <span className="muted small" dir="auto">{L(t.riskHe, t.riskEn)}{t.undo ? ` · ${L(t.undo.he, t.undo.en)}` : ""}</span>
                  {ask === t.id ? (
                    <div className="health-item warn stack" role="alertdialog" aria-label={L("אישור", "Confirm")} dir="auto">
                      <strong>{L("להריץ את הכלי הזה?", "Run this tool?")}</strong>
                      <span className="small">{L(t.riskHe, t.riskEn)}</span>
                      <div className="row">
                        <Button variant="primary" type="button" disabled={busy} onClick={() => void runTask(t.id)}>{L("כן, הרץ", "Yes, run")}</Button>
                        <Button type="button" onClick={() => setAsk(undefined)}>{L("ביטול", "Cancel")}</Button>
                      </div>
                    </div>
                  ) : (
                    <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => setAsk(t.id)}>{busy ? L("רץ…", "Running…") : L("הרץ…", "Run…")}</Button>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {disks.length > 0 && (
        <>
          <strong>{L("דיסקים וירטואליים (WSL / Docker)", "Virtual disks (WSL / Docker)")}</strong>
          <p className="muted small" dir="auto">{L("לא נמחקים לעולם. אפשר לכווץ (מחזיר מקום שכבר לא בשימוש) או להעביר לכונן אחר.", "Never deleted. You can compact (gives back space no longer used) or move to another drive.")}</p>
          <ul className="disk-entries">
            {disks.map((d) => (
              <li key={d.path} className="disk-entry stack">
                <span className="row small"><bdi className="grow disk-path" dir="ltr">{d.path}</bdi><bdi className="muted" dir="ltr">{size(d.bytes)}</bdi></span>
                <div className="row">
                  <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => openPlan(d.path, "compact")}>{L("כווץ…", "Compact…")}</Button>
                  <Button type="button" size="small" className="disk-remove" disabled={busy} onClick={() => openPlan(d.path, "move")}>{L("העבר לכונן אחר…", "Move to another drive…")}</Button>
                </div>
                {plan?.path === d.path && (
                  <div className="health-item stack disk-steps" role="group" aria-label={L("שלבים", "Steps")} dir="auto">
                    <strong>{plan.kind === "compact" ? L("כיווץ: השלבים", "Compact: the steps") : L("העברה: שלבים לביצוע על ידך", "Move: steps for you to follow")}</strong>
                    <ol className="disk-step-list">
                      {plan.steps.map((s) => (
                        <li key={s.id}><span className="small">{L(s.he, s.en)}</span>{s.command && <bdi dir="ltr" className="disk-cmd small">{s.command}</bdi>}</li>
                      ))}
                    </ol>
                    {plan.kind === "compact" && (
                      <>
                        <label className="disk-rec-pick"><input type="checkbox" checked={stop} onChange={(ev) => setStop(ev.target.checked)} /><span className="small">{L("אני מאשר לעצור את WSL (וגם את המנוע של Docker). חלונות WSL פתוחים ייסגרו", "I approve stopping WSL (and Docker's engine). Open WSL windows will close")}</span></label>
                        <div className="row">
                          <Button variant="primary" type="button" disabled={!stop || busy} onClick={() => void compact(d.path)}>{busy ? L("מכווץ…", "Compacting…") : L("כווץ עכשיו", "Compact now")}</Button>
                          <Button type="button" onClick={() => setPlan(undefined)}>{L("ביטול", "Cancel")}</Button>
                        </div>
                      </>
                    )}
                    {plan.kind === "move" && <div className="row"><Button type="button" onClick={() => setPlan(undefined)}>{L("סגור", "Close")}</Button></div>}
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
