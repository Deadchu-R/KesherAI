import { useCallback, useEffect, useState } from "react";
import type { GeminiBatchRow } from "@kesher/shared";
import { api } from "../api";
import { getLocale } from "../i18n";
import { startPolling } from "../poll";
import { EmptyState, LoadingRows } from "../ui/StateViews";
import "./gemini-batch.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** The four states of the in-chat card, plus the live one while copies are out at Gemini. */
export type BatchCardState = "loading" | "empty" | "error" | "live" | "done";

/**
 * Which state the card shows.
 *
 * @param rows - The batch rows, or null while the first load runs.
 * @param failed - The last load failed.
 * @param finished - Items were imported or cancelled in this card and none are left in progress.
 */
export function batchCardState(rows: readonly GeminiBatchRow[] | null, failed: boolean, finished: boolean): BatchCardState {
  if (failed) return "error";
  if (!rows) return "loading";
  if (rows.some((r) => r.state === "sent")) return "live";
  return finished ? "done" : "empty";
}

/**
 * The in-chat Gemini batch card (max 560 px): live progress (sent of all), and one-tap Refresh, Import (mark the
 * sent items as done) and Cancel (put them back to waiting). Everything goes to the PC's API; nothing is sent as a
 * chat message.
 */
export function GeminiBatchInChatCard() {
  const [rows, setRows] = useState<GeminiBatchRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [finished, setFinished] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (): Promise<void> => {
    try {
      const r = await api<{ rows: GeminiBatchRow[] }>("/api/gemini-batch");
      setRows(r.rows);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    return startPolling(() => void load(), 15000);
  }, [load]);
  const sent = (rows ?? []).filter((r) => r.state === "sent");
  const act = async (action: "done" | "waiting"): Promise<void> => {
    setBusy(true);
    try {
      await api("/api/gemini-batch/state", { method: "POST", body: { ids: sent.map((r) => r.key), action } });
      setFinished(true);
      await load();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const state = batchCardState(rows, failed, finished);
  const total = rows?.length ?? 0;
  return (
    <div className="gbatch-inchat card stack" data-state={state} role="region" aria-label={L("העתקה מרוכזת ל-Gemini", "Gemini batch")}>
      <div className="row wrap">
        <strong className="grow" dir="auto">📦 {L("העתקה מרוכזת ל-Gemini", "Copy many for Gemini")}</strong>
        <button type="button" className="ghost" disabled={busy} onClick={() => void load()}>↻ {L("רענון", "Refresh")}</button>
      </div>
      {state === "loading" && <LoadingRows what={L("מצב האצווה", "the batch")} rows={2} />}
      {state === "empty" && <EmptyState text={L("אין פריטים באצווה כרגע.", "Nothing in the batch right now.")} />}
      {state === "error" && (
        <div className="state-view state-error" role="alert">
          <p className="state-text" dir="auto">{L("לא הצלחנו לטעון את האצווה.", "Could not load the batch.")}</p>
          <button type="button" className="state-action" onClick={() => void load()}>{L("נסו שוב", "Try again")}</button>
        </div>
      )}
      {state === "done" && <p className="state-text" role="status" dir="auto">✓ {L("הכול הושלם.", "All done.")}</p>}
      {state === "live" && (
        <>
          <progress className="gbatch-inchat-bar" max={total} value={sent.length} aria-label={L("התקדמות", "Progress")} />
          <p className="small muted" role="status" dir="auto">{L(`${sent.length} מתוך ${total} בטיפול ב-Gemini`, `${sent.length} of ${total} in progress at Gemini`)}</p>
          <div className="row wrap">
            <button type="button" disabled={busy} onClick={() => void act("done")}>⬇ {L("ייבוא", "Import")}</button>
            <button type="button" className="ghost" disabled={busy} onClick={() => void act("waiting")}>✕ {L("ביטול", "Cancel")}</button>
          </div>
        </>
      )}
    </div>
  );
}
