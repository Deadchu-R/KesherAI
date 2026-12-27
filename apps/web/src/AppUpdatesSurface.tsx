/**
 * The Updates page inside the chat (the `app_update_status` tool): the installed version, the wait for a free moment
 * ("Install when the computer is free" / "Stop waiting") and the last rollback's details. The card shows the state, the
 * panel acts directly through `/api/updates/when-free` (no model turn). While an update waits, both name what it waits
 * for and why (UpdateWaitList.tsx, the same list as the Updates page). Works on the phone through remote too.
 */
import { useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "./StatusSurfaceShell";
import { loadState, recentRollback, type RollbackInfo } from "./status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { PartsUpdateBox } from "./PartsUpdateBox";
import { LineIcon } from "./ui/Glyph";
import { partsLine, type PartsView } from "./parts-update-view";
import { updateWaitsLine, type UpdateWaits } from "@kesher/shared";
import { StopAllAndUpdate, UpdateWaitList } from "./UpdateWaitList";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

/** What the surface reads: `/api/version` and `/api/updates/ready` (the same as UpdatesPage.tsx). */
interface UpdatesState {
  version: { version: string; commit?: string };
  whenFree: boolean;
  wait?: { waitingSince?: number; gaveUpUntil?: number; blockedBy: string[]; lastError?: string };
  /** What the update waits for, by name and why (core update-waits.ts). */
  waits?: UpdateWaits;
  guard?: { bad: string[]; lastRollback?: RollbackInfo; checking: "idle" | "running" | "passed" | "failed" } | null;
  /** "Update in parts" (null when this copy cannot, or the server did not answer). */
  parts?: PartsView | null;
}

/** Reads both answers at once. */
async function readUpdates(): Promise<UpdatesState> {
  const [version, ready, parts] = await Promise.all([api<UpdatesState["version"]>("/api/version"), api<Omit<UpdatesState, "version" | "parts">>("/api/updates/ready"), api<PartsView>("/api/updates/parts").catch(() => null)]);
  return { version, ...ready, parts };
}

/** A time on the clock, with the day when it is not today. */
function clock(ms: number): string {
  const d = new Date(ms);
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(getLocale() === "he" ? "he-IL" : "en-GB", today ? { hour: "2-digit", minute: "2-digit" } : { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

/** The wait for a free moment in one line, or "" when nothing waits. */
function waitLine(s: UpdatesState): string {
  // A failed install also waits (an hour), but the line must say it failed, not that no free moment came.
  if (s.wait?.gaveUpUntil && s.wait.lastError) return L(`ההתקנה האחרונה נכשלה: ניסיון נוסף ב-${clock(s.wait.gaveUpUntil)}`, `The last install failed: tries again ${clock(s.wait.gaveUpUntil)}`);
  if (s.wait?.gaveUpUntil) return L(`לא נמצא רגע פנוי: ניסיון נוסף ב-${clock(s.wait.gaveUpUntil)}`, `No free moment found: tries again ${clock(s.wait.gaveUpUntil)}`);
  if (s.wait?.waitingSince) return `⏳ ${L(`ממתין לרגע פנוי (מאז ${clock(s.wait.waitingSince)})`, `Waiting for a free moment (since ${clock(s.wait.waitingSince)})`)}`;
  if (s.whenFree) return `⏳ ${L("יותקן כשהמחשב יתפנה", "Installs when the computer is free")}`;
  return "";
}

/** The card's state word (the card shows only with a wait or a recent rollback). */
function stateWordOf(s: UpdatesState, wait: string): { stateWord: string; tone: "warn" | "bad" } {
  if (s.wait?.gaveUpUntil && s.wait.lastError) return { stateWord: L("ההתקנה נכשלה", "Install failed"), tone: "bad" };
  return wait ? { stateWord: L("ממתין", "Waiting"), tone: "warn" } : { stateWord: L("בוטל עדכון", "Rolled back"), tone: "warn" };
}

/** The installed version as text. */
const versionText = (s: UpdatesState) => `KesherAI v${s.version.version}${s.version.commit ? ` (${s.version.commit})` : ""}`;

/** The words of the empty state: the version, nothing waiting and no recent rollback. */
const emptyWords = (s: UpdatesState | null) => `${s ? `${versionText(s)} · ` : ""}${L("אין עדכון שממתין ואין ביטול ב-14 הימים האחרונים.", "No update waiting and no rollback in the last 14 days.")}`;

/**
 * The chat's card: the installed version, the wait and the last rollback in one line each.
 *
 * @param props - `item`: the item the tool made.
 */
export function AppUpdatesCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(readUpdates, 0);
  const back = data ? recentRollback(data.guard?.lastRollback, Date.now()) : undefined;
  const wait = data ? waitLine(data) : "";
  const state = loadState(data, error, !!data && !wait && !back);
  return (
    <StatusCard item={item} icon={<LineIcon name="upload" size={16} />} title={L("עדכונים", "Updates")} state={state} error={error} retry={reload} empty={emptyWords(data)} {...(data ? stateWordOf(data, wait) : {})}>
      {data && (
        <div className="stack small status-lines">
          <bdi className="mono">{versionText(data)}</bdi>
          {wait && <span dir="auto">{wait}</span>}
          {wait && !!data.waits?.holding && <span dir="auto" className="parts-update-text">{L("מחכה ל: ", "Waiting for: ")}<bdi>{updateWaitsLine(data.waits, getLocale() === "he", 2)}</bdi></span>}
          {wait && !!data.waits?.holding && data.waits.canForce && <StopAllAndUpdate onStarted={reload} />}
          {data.parts?.available && partsLine(data.parts, L) && <span dir="auto" className="parts-update-text"><LineIcon name="puzzle" size={14} /> {partsLine(data.parts, L)}</span>}
          {back && <span className="error" dir="auto">↩ {L(`${back.from} בוטל (${clock(back.at)}), חזרה ל-${back.to}`, `${back.from} rolled back (${clock(back.at)}), back on ${back.to}`)}</span>}
        </div>
      )}
    </StatusCard>
  );
}

/** The last rollback's details (the page's "last rollback" card). */
function RollbackDetails({ r, bad }: { r: RollbackInfo; bad: string[] }) {
  const he = getLocale() === "he";
  return (
    <Card variant="card" className="stack small">
      <strong>↩ {L("הביטול האחרון", "Last rollback")}</strong>
      <dl className="update-rollback-list">
        <dt>{L("גרסה שבוטלה", "Rolled back")}</dt><dd><bdi className="mono">{r.from}</bdi></dd>
        <dt>{L("חזרה לגרסה", "Back to")}</dt><dd><bdi className="mono">{r.to}</bdi></dd>
        <dt>{L("מתי", "When")}</dt><dd><bdi>{new Date(r.at).toLocaleString(he ? "he-IL" : "en-GB")}</bdi></dd>
        <dt>{L("סיבה", "Reason")}</dt><dd dir="auto">{r.reason}</dd>
        <dt>{L("התקנה קודמת", "Previous installer")}</dt><dd>{r.reinstalled ? L("הותקנה מחדש", "Reinstalled") : L("לא נמצאה", "Not found")}</dd>
        {bad.length > 0 && <><dt>{L("גרסאות שמדלגים עליהן", "Skipped versions")}</dt><dd><bdi className="mono">{bad.join(", ")}</bdi></dd></>}
      </dl>
    </Card>
  );
}

/**
 * The side panel: the version, the wait with its button, and the rollback details, acting directly.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function AppUpdatesPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(readUpdates, 10_000);
  const [busy, setBusy] = useState(false);
  const back = data ? recentRollback(data.guard?.lastRollback, Date.now()) : undefined;
  const wait = data ? waitLine(data) : "";
  const state = loadState(data, error, false);
  const setWhenFree = (on: boolean) => {
    setBusy(true);
    void api("/api/updates/when-free", { method: "POST", body: { on } }).then(reload, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  return (
    <StatusPanel icon={<LineIcon name="upload" size={16} />} title={L("עדכונים", "Updates")} full={full} onFull={onFull} className="app-updates-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <p className="mono">{versionText(data)}</p>
          <p className="small" dir="auto" role="status">{wait || L("אין עדכון שממתין לרגע פנוי.", "No update is waiting for a free moment.")}</p>
          {wait && <UpdateWaitList waits={data.waits ?? null} onStarted={reload} />}
          {data.whenFree
            ? <Button type="button" disabled={busy} onClick={() => setWhenFree(false)}>{L("בטל המתנה", "Stop waiting")}</Button>
            : <Button variant="primary" type="button" disabled={busy} onClick={() => setWhenFree(true)}>{L("התקן כשהמחשב פנוי", "Install when the computer is free")}</Button>}
          <PartsUpdateBox compact />
          {data.guard?.checking === "running" && <p className="small muted" role="status">{L("בודק שהגרסה החדשה עובדת…", "Checking that the new version works…")}</p>}
          {back ? <RollbackDetails r={back} bad={data.guard?.bad ?? []} /> : <p className="small muted">{L("אין ביטול ב-14 הימים האחרונים.", "No rollback in the last 14 days.")}</p>}
        </>
      )}
    </StatusPanel>
  );
}
