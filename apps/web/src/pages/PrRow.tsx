/**
 * One autonomy PR row, shared by Tasks › Code (CodeTab.tsx) and the autonomy chat surface (AutonomySurface.tsx). Its
 * own module so the chat surface does not load the whole Code tab (2026-12-06, surface budget).
 */
import type { AutonomyPr } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { toast } from "../library";
import { staleCount, whyWords } from "../status-surfaces-view";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

const STAGE: Record<AutonomyPr["stage"], [string, string]> = {
  "needs-roee": ["מחכה לך", "Needs you"],
  watching: ["CI בודק", "CI checking"],
  fixing: ["חזר לתיקון", "Back for a fix"],
  merged: ["מוזג", "Merged"],
  closed: ["נסגר", "Closed"],
};
const CI: Record<AutonomyPr["ci"], string> = { none: "—", pending: "⏳", success: "✅", failure: "❌" };

/**
 * One PR row: title, who did it, size and stats, CI, why it waits, and Merge / Close while it is open.
 *
 * @param props - The PR `p`, `act` (merge or close it) and `busy` while an action runs.
 */
export function PrRow({ p, act, busy }: { p: AutonomyPr; act: (n: number, a: "merge" | "close") => void; busy: boolean }) {
  const open = p.stage === "needs-roee" || p.stage === "watching" || p.stage === "fixing";
  return (
    <Card variant="card" className={`stack code-pr code-pr-${p.stage}`}>
      <div className="row wrap">
        <a className="grow code-pr-title" href={p.url} target="_blank" rel="noreferrer">#{p.number} {p.title}</a>
        {p.stale && <span className="tinbox-chip code-pr-stale">{L("ישנה", "Stale")}</span>}
        <span className="tinbox-chip">{L(...STAGE[p.stage])}</span>
      </div>
      <div className="small muted">
        {p.executor} · {p.size} · {L(`${p.files} קבצים`, `${p.files} files`)} · {L(`${p.lines} שורות`, `${p.lines} lines`)} · CI {CI[p.ci]}
        {p.ageDays !== undefined && p.ageDays > 0 ? ` · ${L(`${p.ageDays} ימים`, `${p.ageDays} d`)}` : ""}
        {p.fixes ? ` · ${L("תיקון אחד נוסה", "one fix tried")}` : ""}
      </div>
      {p.why.length > 0 && p.stage !== "merged" && <div className="small code-pr-why">{L("למה לא מוזג לבד", "Why it did not merge by itself")}: {p.why.map((w) => { const x = whyWords(w, p.reviewTries); return L(x.he, x.en); }).join(" · ")}</div>}
      {open && (
        <div className="row wrap">
          <Button variant="primary" type="button" disabled={busy} onClick={() => act(p.number, "merge")}>{L("מיזוג", "Merge")}</Button>
          <Button type="button" disabled={busy} onClick={() => act(p.number, "close")}>{L("סגירה", "Close")}</Button>
        </div>
      )}
    </Card>
  );
}

/**
 * "Close all stale": a bar with one button, shown only while some PR is stale (open over 14 days with failed CI). It
 * closes them after Roee's confirm; the loop never closes one by itself.
 *
 * @param props - The PR list and `done` (called after the close, to reload).
 */
export function StaleBar({ prs, done }: { prs: AutonomyPr[]; done: () => void }) {
  const n = staleCount(prs);
  if (!n) return null;
  const close = () => {
    if (!confirm(L(`לסגור ${n} בקשות מיזוג ישנות עם CI שנכשל?`, `Close ${n} stale pull requests with failed CI?`))) return;
    void api<{ closed: number; failed: number }>("/api/autonomy/stale/close", { method: "POST", body: {} })
      .then((r) => toast(L(`נסגרו ${r.closed}${r.failed ? `, ${r.failed} נכשלו` : ""}`, `Closed ${r.closed}${r.failed ? `, ${r.failed} failed` : ""}`)), (e: Error) => toast(e.message))
      .finally(done);
  };
  return (
    <div className="row wrap small code-stale-bar">
      <span className="grow" dir="auto">{L(`${n} בקשות מיזוג ישנות (מעל 14 יום, CI נכשל)`, `${n} stale pull requests (over 14 days, CI failed)`)}</span>
      <Button type="button" onClick={close}>{L("סגירת כל הישנות", "Close all stale")}</Button>
    </div>
  );
}

/**
 * "Plan now": makes the release plan again for the current main. Never publishes anything.
 *
 * @param props - `done`: called after the plan is made (to reload).
 */
export function PlanNowButton({ done }: { done: () => void }) {
  const go = () => void api<{ version: string }>("/api/autonomy/plan-now", { method: "POST", body: {} })
    .then((r) => toast(L(`התוכנית עודכנה: ${r.version}`, `Plan updated: ${r.version}`)), (e: Error) => toast(e.message))
    .finally(done);
  return <Button type="button" onClick={go}>{L("תכנן עכשיו", "Plan now")}</Button>;
}
