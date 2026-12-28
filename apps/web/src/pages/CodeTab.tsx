/**
 * Tasks › Code ("קוד"): the autonomy loop's review list (packages/core/src/autonomy.ts). The PRs the PC agents' work
 * became: "Needs Roee" first (with why each one did not merge by itself, and one-tap Merge / Close: the PC holds the
 * GitHub account, so the phone needs no GitHub sign-in), then the ones CI is checking or a fix is running for, then the
 * recently merged or closed. Below: the self-release (dry run or real, its last plan) and the loop's settings. Every
 * action is the page's own API call (routes/autonomy.ts), never a chat message.
 */
import { useEffect, useState } from "react";
import type { AutonomyView, ReleaseMode } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { autonomyCounts, policyLine } from "../status-surfaces-view";
import { PlanNowButton, PrRow, StaleBar } from "./PrRow";
import { startPolling } from "../poll";
import { LoadingRows } from "../ui/StateViews";
import { Card } from "../ui/Look";
import { Switch } from "../ui/Switch";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

const RELEASE: Record<ReleaseMode, [string, string]> = { off: ["כבוי", "Off"], "dry-run": ["ניסיון בלבד", "Dry run"], on: ["אמיתי", "On"] };

/** The Code tab of the task inbox. */
export function CodeTab() {
  const [v, setV] = useState<AutonomyView | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => void api<AutonomyView>("/api/autonomy").then(setV, () => undefined);
  useEffect(() => {
    load();
    const t = startPolling(load, 15_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  const act = async (n: number, a: "merge" | "close") => {
    if (a === "merge" && !confirm(L(`למזג את #${n} ל-main?`, `Merge #${n} into main?`))) return;
    setBusy(true);
    try {
      await api(`/api/autonomy/prs/${n}/${a}`, { method: "POST", body: {} });
      toast(a === "merge" ? L("מוזג", "Merged") : L("נסגר", "Closed"));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  };
  const set = async (body: Record<string, unknown>) => {
    try {
      setV(await api<AutonomyView>("/api/autonomy/settings", { method: "PUT", body }));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  if (!v) return <div className="stack code-tab"><LoadingRows what={L("את משימות הקוד", "the code tasks")} /></div>;
  const waiting = v.prs.filter((p) => p.stage === "needs-roee");
  const going = v.prs.filter((p) => p.stage === "watching" || p.stage === "fixing");
  const ended = v.prs.filter((p) => p.stage === "merged" || p.stage === "closed").slice(0, 10);
  const s = v.settings;
  const n = autonomyCounts(v.prs);
  return (
    <div className="stack code-tab">
      {v.blocked && <Card variant="card" className="small code-blocked">⚠ {v.blocked}</Card>}
      {/* The agents' PR snapshot at a glance (the board's top row): open, CI running, merged, needs Roee. */}
      <div className="row wrap code-snapshot small" role="status">
        <span className="chip-text">{L("פתוחות", "Open")}: {n.open}</span>
        <span className="chip-text">{L("CI רץ", "CI running")}: {n.ci}</span>
        <span className="chip-text">{L("מוזגו", "Merged")}: {n.merged}</span>
        <span className={`chip-text${n.waiting ? " on" : ""}`}>{L("מחכות לך", "Waiting for you")}: {n.waiting}</span>
      </div>
      <h2>{L(`מחכות לך (${waiting.length})`, `Waiting for you (${waiting.length})`)}</h2>
      <StaleBar prs={v.prs} done={load} />
      {waiting.length ? waiting.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />) : <p className="small muted">{L("אין בקשות מיזוג שמחכות לך.", "No pull requests wait for you.")}</p>}
      {going.length > 0 && <h2>{L("בבדיקה", "In progress")}</h2>}
      {going.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />)}
      {ended.length > 0 && <h2>{L("לאחרונה", "Recently")}</h2>}
      {ended.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />)}

      <Card variant="card" className="stack code-release">
        <h2>{L("גרסה אוטומטית", "Self-release")}</h2>
        <div className="small muted">
          {L(`מוזגו מאז הגרסה האחרונה: ${v.mergedSinceRelease}`, `Merged since the last release: ${v.mergedSinceRelease}`)}
          {v.lastRelease ? ` · ${L("אחרונה", "Last")}: ${v.lastRelease.version}` : ""}
          {v.releaseWatch ? ` · ${v.releaseWatch.version}: ${v.releaseWatch.state === "pending" ? L("נבנית", "building") : v.releaseWatch.state === "success" ? L("יצאה", "out") : L("נכשלה", "failed")}` : ""}
        </div>
        <div className="row wrap"><PlanNowButton done={load} /></div>
        {v.plan && (
          <div className="stack small">
            <div>{v.plan.result === "dry-run" ? L(`ניסיון: הייתה יוצאת ${v.plan.version} (מגרסה ${v.plan.from})`, `Dry run: would release ${v.plan.version} (from ${v.plan.from})`) : v.plan.result === "pushed" ? L(`יצאה ${v.plan.version}`, `Released ${v.plan.version}`) : L(`נכשלה: ${v.plan.note ?? ""}`, `Failed: ${v.plan.note ?? ""}`)}</div>
            <pre className="code-release-msg">{v.plan.message}</pre>
          </div>
        )}
      </Card>

      <Card variant="card" className="stack code-settings">
        <h2>{L("הגדרות", "Settings")}</h2>
        <Switch checked={s.prs} onChange={(on) => void set({ prs: on })} label={L("בקשת מיזוג לכל משימת קוד שהסתיימה", "A pull request for every finished code task")} />
        <Switch checked={s.autoMerge} onChange={(on) => void set({ autoMerge: on })} label={L(`מיזוג לבד של משימות קטנות (עד ${s.maxFiles} קבצים, ${s.maxLines} שורות, CI ירוק, סקירה תקינה)`, `Merge small tasks by itself (≤${s.maxFiles} files, ≤${s.maxLines} lines, CI green, review ok)`)} />
        {(() => {
          // The repository's .kesher/automerge.yml (read from main): it can only make these limits stricter.
          const p = policyLine(v.policy);
          return p ? <p className={`small status-lines${v.policy?.error ? " error" : " muted"}`} dir="auto">{L(p.he, p.en)}</p> : null;
        })()}
        <div className="row wrap">
          <span>{L("גרסה אוטומטית", "Self-release")}:</span>
          {(["off", "dry-run", "on"] as const).map((m) => (
            <Button key={m} className={`chip-text${s.release === m ? " on" : ""}`} aria-pressed={s.release === m} onClick={() => void set({ release: m })}>{L(...RELEASE[m])}</Button>
          ))}
        </div>
        <div className="small muted">{L(`אחרי ${s.releaseAfter} מיזוגים או כל ${s.releaseHours} שעות, כש-CI על main ירוק. "אמיתי" מופעל רק מהמחשב.`, `After ${s.releaseAfter} merges or every ${s.releaseHours} hours, with CI on main green. "On" can be turned on only on the computer.`)}</div>
      </Card>
    </div>
  );
}
