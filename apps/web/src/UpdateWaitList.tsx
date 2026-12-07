/**
 * "What the update waits for": the named list of work in progress (chats, self-work, downloads, the agent task, a game,
 * a compiling editor, background builds) with why the update waits for each, read live from `GET /api/updates/waiting`
 * (core update-waits.ts; the words are @kesher/shared `updateWaitText`, the same on every screen). Used by the Updates
 * page, "Update in parts" and the chat's Updates panel, on the computer and on the phone through remote.
 *
 * {@link UpdateWaitChoice} replaces the old `confirm()`: after "Update now" answers 409 it shows the list, live, with
 * "Wait" (install when the computer is free) and, when every item may be cut off, "Update now anyway".
 */
import { useEffect, useState } from "react";
import { updateWaitText, type UpdateWaits } from "@kesher/shared";
import { api } from "./api";
import { getLocale } from "./i18n";
import { startPolling } from "./poll";
import { L } from "./StatusSurfaceShell";
import "./update-waits.css";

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
    return startPolling(() => void api<UpdateWaits>("/api/updates/waiting").then(setW, () => undefined), 5_000, { whenHidden: "pause" });
  }, [on]);
  return w;
}

/**
 * The list itself: each item's name and, under it, why the update waits for it.
 *
 * @param props - `waits`: the list; `showFree`: also say so when nothing holds the update.
 */
export function UpdateWaitList({ waits, showFree = false }: { waits: UpdateWaits | null; showFree?: boolean }) {
  if (!waits) return null;
  const he = getLocale() === "he";
  if (!waits.items.length) return showFree ? <p className="small update-waits-free" role="status">{L("שום דבר לא מעכב את העדכון עכשיו.", "Nothing holds the update now.")}</p> : null;
  return (
    <ul className="update-waits small" aria-live="polite">
      {waits.items.map((i, n) => {
        const t = updateWaitText(i, he);
        return (
          <li key={`${i.kind}-${i.name ?? ""}-${n}`} className={i.holds ? "holds" : "goes-on"}>
            <span className="update-waits-what" dir="auto"><bdi>{t.what}</bdi></span>
            <span className="update-waits-why muted" dir="auto">{t.why}</span>
          </li>
        );
      })}
    </ul>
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
    <div className="update-wait-choice card stack" role="alertdialog" aria-label={L("העדכון מחכה", "The update is waiting")}>
      <strong>{holding ? L(`העדכון מחכה ל-${holding} דברים שרצים עכשיו`, `The update waits for ${holding} thing${holding === 1 ? "" : "s"} running now`) : L("העבודה הסתיימה: אפשר לעדכן", "The work ended: the update can go ahead")}</strong>
      <p className="small muted update-waits-why">
        {restartWhat === "server"
          ? L("העדכון מפעיל מחדש את השרת ועוצר את מה שרץ; \"המשך מה שרץ\" מחזיר את הצ'אטים אחריו.", "The update restarts the server and stops what runs; \"Continue what was running\" brings the chats back after it.")
          : L("העדכון מפעיל מחדש את KesherAI ועוצר את מה שרץ; \"המשך מה שרץ\" מחזיר את הצ'אטים אחריו.", "The update restarts KesherAI and stops what runs; \"Continue what was running\" brings the chats back after it.")}
      </p>
      <UpdateWaitList waits={w} showFree />
      <div className="row update-waits-buttons">
        {holding > 0 && <button type="button" className="primary" onClick={onWait}>{L("חכה (יותקן כשהמחשב יתפנה)", "Wait (installs when the computer is free)")}</button>}
        {(!w || w.canForce || !holding) && <button type="button" className={holding ? "danger" : "primary"} onClick={onForce}>{holding ? L("עדכן עכשיו בכל זאת", "Update now anyway") : L("עדכן עכשיו", "Update now")}</button>}
        <button type="button" onClick={onClose}>{L("סגור", "Close")}</button>
      </div>
      {w && holding > 0 && !w.canForce && <p className="small muted">{L("עדכון כבר מותקן עכשיו, לכן אין \"עדכן בכל זאת\".", "An update is already installing, so there is no \"Update anyway\".")}</p>}
    </div>
  );
}
