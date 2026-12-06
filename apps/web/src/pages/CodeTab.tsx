/**
 * Tasks › Code ("קוד"): the autonomy loop's review list (packages/core/src/autonomy.ts). The PRs the PC agents' work
 * became: "Needs Roee" first (with why each one did not merge by itself, and one-tap Merge / Close: the PC holds the
 * GitHub account, so the phone needs no GitHub sign-in), then the ones CI is checking or a fix is running for, then the
 * recently merged or closed. Below: the self-release (dry run or real, its last plan) and the loop's settings. Every
 * action is the page's own API call (routes/autonomy.ts), never a chat message.
 */
import { useEffect, useState } from "react";
import type { AutonomyPr, AutonomyView, ReleaseMode } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { autonomyCounts } from "../status-surfaces-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

const STAGE: Record<AutonomyPr["stage"], [string, string]> = {
  "needs-roee": ["מחכה לך", "Needs you"],
  watching: ["CI בודק", "CI checking"],
  fixing: ["חזר לתיקון", "Back for a fix"],
  merged: ["מוזג", "Merged"],
  closed: ["נסגר", "Closed"],
};
const CI: Record<AutonomyPr["ci"], string> = { none: "—", pending: "⏳", success: "✅", failure: "❌" };
const RELEASE: Record<ReleaseMode, [string, string]> = { off: ["כבוי", "Off"], "dry-run": ["ניסיון בלבד", "Dry run"], on: ["אמיתי", "On"] };

/**
 * One PR row: title, who did it, size and stats, CI, why it waits, and Merge / Close while it is open (also the
 * autonomy chat surface's panel, AutonomySurface.tsx).
 *
 * @param props - The PR `p`, `act` (merge or close it) and `busy` while an action runs.
 */
export function PrRow({ p, act, busy }: { p: AutonomyPr; act: (n: number, a: "merge" | "close") => void; busy: boolean }) {
  const open = p.stage === "needs-roee" || p.stage === "watching" || p.stage === "fixing";
  return (
    <div className={`card stack code-pr code-pr-${p.stage}`}>
      <div className="row wrap">
        <a className="grow code-pr-title" href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}</a>
        <span className="tinbox-chip">{L(...STAGE[p.stage])}</span>
      </div>
      <div className="small muted">
        {p.executor} · {p.size} · {L(`${p.files} קבצים`, `${p.files} files`)} · {L(`${p.lines} שורות`, `${p.lines} lines`)} · CI {CI[p.ci]}
        {p.fixes ? ` · ${L("תיקון אחד נוסה", "one fix tried")}` : ""}
      </div>
      {p.why.length > 0 && p.stage !== "merged" && <div className="small code-pr-why">{L("למה לא מוזג לבד", "Why it did not merge by itself")}: {p.why.join(" · ")}</div>}
      {open && (
        <div className="row wrap">
          <button type="button" className="primary" disabled={busy} onClick={() => act(p.number, "merge")}>{L("מיזוג", "Merge")}</button>
          <button type="button" disabled={busy} onClick={() => act(p.number, "close")}>{L("סגירה", "Close")}</button>
        </div>
      )}
    </div>
  );
}

/** The Code tab of the task inbox. */
export function CodeTab() {
  const [v, setV] = useState<AutonomyView | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => void api<AutonomyView>("/api/autonomy").then(setV, () => undefined);
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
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
  if (!v) return <div className="stack code-tab"><p className="muted">{L("טוען…", "Loading…")}</p></div>;
  const waiting = v.prs.filter((p) => p.stage === "needs-roee");
  const going = v.prs.filter((p) => p.stage === "watching" || p.stage === "fixing");
  const ended = v.prs.filter((p) => p.stage === "merged" || p.stage === "closed").slice(0, 10);
  const s = v.settings;
  const n = autonomyCounts(v.prs);
  return (
    <div className="stack code-tab">
      {v.blocked && <div className="card small code-blocked">⚠ {v.blocked}</div>}
      {/* The agents' PR snapshot at a glance (the board's top row): open, CI running, merged, needs Roee. */}
      <div className="row wrap code-snapshot small" role="status">
        <span className="chip-text">{L("פתוחות", "Open")}: {n.open}</span>
        <span className="chip-text">{L("CI רץ", "CI running")}: {n.ci}</span>
        <span className="chip-text">{L("מוזגו", "Merged")}: {n.merged}</span>
        <span className={`chip-text${n.waiting ? " on" : ""}`}>{L("מחכות לך", "Needs Roee")}: {n.waiting}</span>
      </div>
      <h2>{L(`מחכות לך (${waiting.length})`, `Needs Roee (${waiting.length})`)}</h2>
      {waiting.length ? waiting.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />) : <p className="small muted">{L("אין בקשות מיזוג שמחכות לך.", "No pull requests wait for you.")}</p>}
      {going.length > 0 && <h2>{L("בבדיקה", "In progress")}</h2>}
      {going.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />)}
      {ended.length > 0 && <h2>{L("לאחרונה", "Recently")}</h2>}
      {ended.map((p) => <PrRow key={p.number} p={p} act={(n, a) => void act(n, a)} busy={busy} />)}

      <div className="card stack code-release">
        <h2>{L("גרסה אוטומטית", "Self-release")}</h2>
        <div className="small muted">
          {L(`מוזגו מאז הגרסה האחרונה: ${v.mergedSinceRelease}`, `Merged since the last release: ${v.mergedSinceRelease}`)}
          {v.lastRelease ? ` · ${L("אחרונה", "Last")}: ${v.lastRelease.version}` : ""}
          {v.releaseWatch ? ` · ${v.releaseWatch.version}: ${v.releaseWatch.state === "pending" ? L("נבנית", "building") : v.releaseWatch.state === "success" ? L("יצאה", "out") : L("נכשלה", "failed")}` : ""}
        </div>
        {v.plan && (
          <div className="stack small">
            <div>{v.plan.result === "dry-run" ? L(`ניסיון: הייתה יוצאת ${v.plan.version}`, `Dry run: would release ${v.plan.version}`) : v.plan.result === "pushed" ? L(`יצאה ${v.plan.version}`, `Released ${v.plan.version}`) : L(`נכשלה: ${v.plan.note ?? ""}`, `Failed: ${v.plan.note ?? ""}`)}</div>
            <pre className="code-release-msg">{v.plan.message}</pre>
          </div>
        )}
      </div>

      <div className="card stack code-settings">
        <h2>{L("הגדרות", "Settings")}</h2>
        <label className="row"><input type="checkbox" checked={s.prs} onChange={(e) => void set({ prs: e.target.checked })} /> {L("בקשת מיזוג לכל משימת קוד שהסתיימה", "A pull request for every finished code task")}</label>
        <label className="row"><input type="checkbox" checked={s.autoMerge} onChange={(e) => void set({ autoMerge: e.target.checked })} /> {L(`מיזוג לבד של משימות קטנות (עד ${s.maxFiles} קבצים, ${s.maxLines} שורות, CI ירוק, סקירה תקינה)`, `Merge small tasks by itself (≤${s.maxFiles} files, ≤${s.maxLines} lines, CI green, review ok)`)}</label>
        <div className="row wrap">
          <span>{L("גרסה אוטומטית", "Self-release")}:</span>
          {(["off", "dry-run", "on"] as const).map((m) => (
            <button key={m} type="button" className={`chip-text${s.release === m ? " on" : ""}`} aria-pressed={s.release === m} onClick={() => void set({ release: m })}>{L(...RELEASE[m])}</button>
          ))}
        </div>
        <div className="small muted">{L(`אחרי ${s.releaseAfter} מיזוגים או כל ${s.releaseHours} שעות, כש-CI על main ירוק. "אמיתי" מופעל רק מהמחשב.`, `After ${s.releaseAfter} merges or every ${s.releaseHours} hours, with CI on main green. "On" can be turned on only on the computer.`)}</div>
      </div>
    </div>
  );
}
