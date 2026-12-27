/**
 * "What the update waits for": the named list of work in progress (chats, self-work, downloads, the agent task, a
 * compiling editor, background builds; never a game) with why the update waits for each, read live from `GET /api/updates/waiting`
 * (core update-waits.ts; the words are @kesher/shared `updateWaitText`, the same on every screen). Used by the Updates
 * page, "Update in parts" and the chat's Updates panel, on the computer and on the phone through remote.
 *
 * {@link UpdateWaitChoice} replaces the old `confirm()`: after "Update now" answers 409 it shows the list, live, with
 * "Wait" (install when the computer is free) and, when every item may be cut off, "Stop everything and update now".
 *
 * Each item that can be stopped on its own (a chat, a download, the agent task, self-work) has its own Stop, and
 * {@link StopAllAndUpdate} stops everything and installs at once; both act directly, on the computer and the phone.
 */
import { useEffect, useState } from "react";
import { STOP_AND_UPDATE_LABEL, updateWaitStopPath, updateWaitText, type UpdateWaitItem, type UpdateWaits } from "@kesher/shared";
import { api } from "./api";
import { getLocale } from "./i18n";
import { desktop, toast } from "./library";
import { reconnect } from "./Reconnect";
import { startPolling } from "./poll";
import { L } from "./StatusSurfaceShell";
import "./update-waits.css";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

/**
 * Reads the list every few seconds while shown (paused while the page is hidden).
 *
 * @param first - A list already in hand (from a 409 answer), shown until the first read.
 * @param on - False stops reading.
 * @returns The newest list, or null before any answer.
 */
export function useUpdateWaits(first: UpdateWaits | null | undefined, on = true): UpdateWaits | null {
  const [w, setW] = useState<UpdateWaits | null>(first ?? null);
  useEffect(() => {
    if (!on) return;
    return startPolling(() => api<UpdateWaits>("/api/updates/waiting").then(setW, () => undefined), 5_000, { whenHidden: "pause" });
  }, [on]);
  return w;
}

/**
 * "Stop everything and update now": records what runs (it continues after the restart), then installs at once.
 *
 * @param props - `onStarted`: called once the install started (the page shows its progress); `className`: the look.
 */
export function StopAllAndUpdate({ onStarted, className = "danger" }: { onStarted?: () => void; className?: string }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await api("/api/updates/stop-and-update", { method: "POST" });
      onStarted?.();
      // From the phone (or a browser): the computer's app installs and restarts; wait for it and reconnect.
      if (!desktop()?.restart) void reconnect({ update: true });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className={`update-waits-stop-all ${className}`} disabled={busy} onClick={() => void go()}>
      {busy ? "…" : L(STOP_AND_UPDATE_LABEL.he, STOP_AND_UPDATE_LABEL.en)}
    </button>
  );
}

/** A chat's own "Open": goes to the chat to see what it is doing (the update list stays in its tab). */
function OpenOne({ item }: { item: UpdateWaitItem }) {
  if ((item.kind !== "chat" && item.kind !== "waiting-chat") || !item.id) return null;
  return (
    <a className="button small update-waits-open" href={`#/c/${encodeURIComponent(item.id)}`}>
      {L("פתח", "Open")}
    </a>
  );
}

/** One item's own Stop (a chat, a download, the agent task, self-work); nothing for items that end by themselves. */
function StopOne({ item }: { item: UpdateWaitItem }) {
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const path = updateWaitStopPath(item);
  if (!path) return null;
  const stop = async () => {
    setState("busy");
    try {
      await api(path, { method: "POST", body: {} });
      setState("done");
    } catch (e) {
      toast((e as Error).message);
      setState("idle");
    }
  };
  return (
    <Button className="small update-waits-stop" disabled={state !== "idle"} onClick={() => void stop()}>
      {state === "done" ? L("נעצר", "Stopped") : state === "busy" ? "…" : L("עצור", "Stop")}
    </Button>
  );
}

/**
 * The list itself: each item's name and, under it, why the update waits for it, with its own Stop; when something
 * holds the update, "Stop everything and update now" under the list.
 *
 * @param props - `waits`: the list; `showFree`: also say so when nothing holds the update; `stopAll`: false hides
 *   "Stop everything and update now" (a dialog that has its own); `onStarted`: called once it started the install.
 */
export function UpdateWaitList({ waits, showFree = false, stopAll = true, onStarted }: { waits: UpdateWaits | null; showFree?: boolean; stopAll?: boolean; onStarted?: () => void }) {
  if (!waits) return null;
  const he = getLocale() === "he";
  if (!waits.items.length) return showFree ? <p className="small update-waits-free" role="status">{L("שום דבר לא מעכב את העדכון עכשיו.", "Nothing holds the update now.")}</p> : null;
  return (
    <div className="stack update-waits-box">
      <ul className="update-waits small" aria-live="polite">
        {waits.items.map((i, n) => {
          const t = updateWaitText(i, he);
          return (
            <li key={`${i.kind}-${i.id ?? i.name ?? ""}-${n}`} className={i.holds ? "holds" : "goes-on"}>
              <div className="update-waits-head">
                <span className="update-waits-what" dir="auto"><bdi>{t.what}</bdi></span>
                <span className={`update-waits-state tone-${i.holds ? "warn" : "good"}`}>{i.holds ? L("מעכב", "Holds the update") : L("ממשיך", "Goes on")}</span>
                <span className="row update-waits-actions">
                  <OpenOne item={i} />
                  <StopOne item={i} />
                </span>
              </div>
              <span className="update-waits-why muted" dir="auto">{t.why}</span>
            </li>
          );
        })}
      </ul>
      {stopAll && waits.holding > 0 && waits.canForce && <div className="row update-waits-buttons"><StopAllAndUpdate {...(onStarted ? { onStarted } : {})} /></div>}
    </div>
  );
}

/**
 * The choice after "Update now" found work running: the live list, "Wait" and (when safe) "Update now anyway".
 *
 * @param props - `first`: the list from the 409 answer; `onWait`: install when free; `onForce`: install now and stop
 *   the work; `onClose`: leave it; `restartWhat`: what restarts (the whole app, or only the server for "Update in parts").
 */
export function UpdateWaitChoice({ first, onWait, onForce, onClose, restartWhat = "app" }: { first?: UpdateWaits | null; onWait: () => void; onForce: () => void; onClose: () => void; restartWhat?: "app" | "server" }) {
  const w = useUpdateWaits(first);
  const holding = w?.holding ?? 0;
  return (
    <Card variant="card" className="update-wait-choice stack" role="alertdialog" aria-label={L("העדכון מחכה", "The update is waiting")}>
      <strong>{holding ? L(`העדכון מחכה ל-${holding} דברים שרצים עכשיו`, `The update waits for ${holding} thing${holding === 1 ? "" : "s"} running now`) : L("העבודה הסתיימה: אפשר לעדכן", "The work ended: the update can go ahead")}</strong>
      <p className="small muted update-waits-why">
        {restartWhat === "server"
          ? L("העדכון מפעיל מחדש את השרת ועוצר את מה שרץ; \"המשך מה שרץ\" מחזיר את הצ'אטים אחריו.", "The update restarts the server and stops what runs; \"Continue what was running\" brings the chats back after it.")
          : L("העדכון מפעיל מחדש את KesherAI ועוצר את מה שרץ; \"המשך מה שרץ\" מחזיר את הצ'אטים אחריו.", "The update restarts KesherAI and stops what runs; \"Continue what was running\" brings the chats back after it.")}
      </p>
      <UpdateWaitList waits={w} showFree stopAll={false} />
      <div className="row update-waits-buttons">
        {holding > 0 && <Button variant="primary" onClick={onWait}>{L("חכה (יותקן כשהמחשב יתפנה)", "Wait (installs when the computer is free)")}</Button>}
        {(!w || w.canForce || !holding) && <Button className={holding ? "danger" : "primary"} onClick={onForce}>{holding ? L(STOP_AND_UPDATE_LABEL.he, STOP_AND_UPDATE_LABEL.en) : L("עדכן עכשיו", "Update now")}</Button>}
        <Button onClick={onClose}>{L("סגור", "Close")}</Button>
      </div>
      {w && holding > 0 && !w.canForce && <p className="small muted">{L("עדכון כבר מותקן עכשיו, לכן אין \"עצור הכל ועדכן עכשיו\".", "An update is already installing, so there is no \"Stop everything and update now\".")}</p>}
    </Card>
  );
}
