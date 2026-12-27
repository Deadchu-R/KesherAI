/**
 * Tasks › Code's autonomy inside the chat (the `autonomy_status` tool): the four PR counts, the auto-merge rule and the
 * self-release state (dry run or real, on hold after a rollback). The card shows them; the panel lists the PRs that
 * wait for Roee with Merge / Close, the auto-merge switch and the release mode, each its own call to
 * `/api/autonomy*` (no model turn). "On" for the release can be chosen only on the computer, as on the Code tab.
 */
import { useState } from "react";
import type { AutonomyView, ReleaseMode } from "@kesher/shared";
import { api, isRemote } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { autoMergeRule, autonomyCounts, loadState, policyLine, RELEASE_MODE, releaseLine } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { PlanNowButton, PrRow, StaleBar } from "./PrRow";

const read = () => api<AutonomyView>("/api/autonomy");

/** The four counts as chips (the Code tab's top row). */
function Counts({ v }: { v: AutonomyView }) {
  const n = autonomyCounts(v.prs);
  return (
    <div className="row wrap small status-counts" role="status">
      <span className="chip-text">{L("פתוחות", "Open")}: {n.open}</span>
      <span className="chip-text">{L("CI רץ", "CI running")}: {n.ci}</span>
      <span className="chip-text">{L("מוזגו", "Merged")}: {n.merged}</span>
      <span className={`chip-text${n.waiting ? " on" : ""}`}>{L("מחכות לך", "Needs Roee")}: {n.waiting}</span>
    </div>
  );
}

/** The rule and the release, one line each (in the card and the panel). */
function Lines({ v }: { v: AutonomyView }) {
  const rule = autoMergeRule(v.settings);
  const rel = releaseLine(v);
  const policy = policyLine(v.policy);
  return (
    <div className="stack small status-lines">
      {v.blocked && <span className="error" dir="auto">⚠ {v.blocked}</span>}
      <span dir="auto">{L(rule.he, rule.en)}</span>
      {policy && <span className={v.policy?.error ? "error" : undefined} dir="auto">{L(policy.he, policy.en)}</span>}
      <span dir="auto">{L(rel.he, rel.en)}</span>
    </div>
  );
}

/** The card's state word: blocked, then what waits for the owner. */
function stateWordOf(v: AutonomyView): { stateWord: string; tone: "good" | "warn" | "bad" } {
  if (v.blocked) return { stateWord: L("חסום", "Blocked"), tone: "bad" };
  const { waiting } = autonomyCounts(v.prs);
  return waiting ? { stateWord: L(`מחכות לך: ${waiting}`, `${waiting} need Roee`), tone: "warn" } : { stateWord: L("אין מה לאשר", "Nothing to approve"), tone: "good" };
}

/**
 * The chat's card: the four counts, the auto-merge rule and the self-release state.
 *
 * @param props - `item`: the item the tool made.
 */
export function AutonomyCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, !!data && data.prs.length === 0 && !data.blocked);
  const empty = data ? (() => { const r = autoMergeRule(data.settings); return `${L("עדיין אין בקשות מיזוג מהסוכנים.", "No pull requests from the agents yet.")} ${L(r.he, r.en)}`; })() : "";
  return (
    <StatusCard item={item} icon="🤖" title={L("אוטונומיה של קוד", "Code autonomy")} state={state} error={error} retry={reload} empty={empty} {...(data ? stateWordOf(data) : {})}>
      {data && <><Counts v={data} /><Lines v={data} /></>}
    </StatusCard>
  );
}

/**
 * The side panel: the counts, the PRs that wait for Roee (Merge / Close), the auto-merge switch and the release mode.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function AutonomyPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 15_000);
  const [busy, setBusy] = useState(false);
  const state = loadState(data, error, false);
  const act = (n: number, a: "merge" | "close") => {
    if (a === "merge" && !confirm(L(`למזג את #${n} ל-main?`, `Merge #${n} into main?`))) return;
    setBusy(true);
    void api(`/api/autonomy/prs/${n}/${a}`, { method: "POST", body: {} })
      .then(() => toast(a === "merge" ? L("מוזג", "Merged") : L("נסגר", "Closed")), (e: Error) => toast(e.message))
      .finally(() => { setBusy(false); reload(); });
  };
  const set = (body: Record<string, unknown>) => void api<AutonomyView>("/api/autonomy/settings", { method: "PUT", body }).then(reload, (e: Error) => toast(e.message));
  const waiting = data?.prs.filter((p) => p.stage === "needs-roee") ?? [];
  return (
    <StatusPanel icon="🤖" title={L("אוטונומיה של קוד", "Code autonomy")} full={full} onFull={onFull} className="autonomy-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <Counts v={data} />
          <Lines v={data} />
          <h3>{L(`מחכות לך (${waiting.length})`, `Needs Roee (${waiting.length})`)}</h3>
          <StaleBar prs={data.prs} done={reload} />
          {waiting.length ? waiting.map((p) => <PrRow key={p.number} p={p} act={act} busy={busy} />) : <p className="small muted">{L("אין בקשות מיזוג שמחכות לך.", "No pull requests wait for you.")}</p>}
          <label className="row wrap small status-switch">
            <input type="checkbox" role="switch" checked={data.settings.autoMerge} onChange={(e) => set({ autoMerge: e.target.checked })} />
            <span className="grow">{L("מיזוג לבד של משימות קטנות", "Merge small tasks by itself")}</span>
          </label>
          <div className="row wrap small">
            <span>{L("גרסה אוטומטית", "Self-release")}:</span>
            {(["off", "dry-run", "on"] as ReleaseMode[]).map((m) => (
              <button key={m} type="button" className={`chip-text${data.settings.release === m ? " on" : ""}`} aria-pressed={data.settings.release === m} disabled={m === "on" && isRemote() && data.settings.release !== "on"} onClick={() => set({ release: m })}>{L(RELEASE_MODE[m].he, RELEASE_MODE[m].en)}</button>
            ))}
          </div>
          <div className="row wrap"><PlanNowButton done={reload} /></div>
          {data.plan && <pre className="code-release-msg small">{data.plan.message}</pre>}
        </>
      )}
    </StatusPanel>
  );
}
