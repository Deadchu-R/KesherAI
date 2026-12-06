/**
 * One autonomy PR row, shared by Tasks › Code (CodeTab.tsx) and the autonomy chat surface (AutonomySurface.tsx). Its
 * own module so the chat surface does not load the whole Code tab (2026-12-06, surface budget).
 */
import type { AutonomyPr } from "@kesher/shared";
import { getLocale } from "../i18n";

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
