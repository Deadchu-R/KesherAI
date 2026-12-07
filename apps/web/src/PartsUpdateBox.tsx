/**
 * "Update only the changed part" (packages/core/src/parts-update.ts): the state line, the download's progress and the
 * buttons, acting directly through `/api/updates/parts*` (no model turn). One component for the Updates page (which the
 * phone shows through remote) and the chat's Updates card and panel (AppUpdatesSurface.tsx).
 *
 * While the server restarts the requests fail for a few seconds: the last state stays and the box keeps asking. When
 * the interface part changed, the page offers a reload (the new interface is served only to a reloaded page).
 */
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { L } from "./StatusSurfaceShell";
import { partsBusy, partsLine, partsPercent, type PartsView } from "./parts-update-view";
import "./parts-update.css";
import { UpdateWaitChoice } from "./UpdateWaitList";
import type { UpdateWaits } from "@kesher/shared";

/**
 * The box.
 *
 * @param props.compact - The chat panel's smaller form (no heading).
 */
export function PartsUpdateBox({ compact = false }: { compact?: boolean }) {
  const [v, setV] = useState<PartsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const seen = useRef<string | undefined>(undefined);
  const [reload, setReload] = useState(false);
  /** "Update now" found work running: which action to repeat with force, and the list from its 409 answer. */
  const [asking, setAsking] = useState<{ path: string; waits: UpdateWaits | null } | null>(null);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let next: PartsView | null = null;
      try {
        next = await api<PartsView>("/api/updates/parts");
        if (!stop) setV(next);
      } catch {
        // The server restarts after a swap: keep the last state and ask again soon.
      }
      // The new interface reaches only a reloaded page.
      if (next?.phase === "done" && next.last?.parts.includes("ui") && seen.current && seen.current !== next.running?.version) setReload(true);
      if (next?.running) seen.current ??= next.running.version;
      if (!stop) timer = setTimeout(() => void tick(), partsBusy(next ?? v) ? 1_500 : 30_000);
    };
    void tick();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
    // Runs once; the loop reads the newest answer itself.
  }, []);

  if (!v?.available) return null;
  const act = async (path: string, force = false) => {
    setBusy(true);
    setNote("");
    setAsking(null);
    try {
      setV(await api<PartsView>(path, { method: "POST", body: force ? { force: true } : {} }));
    } catch (e) {
      // Work runs: the live list with "Wait" / "Update now anyway" instead of a bare confirm (UpdateWaitList.tsx).
      if (e instanceof ApiError && (e.code === "chats-working" || e.code === "agent-working") && !force) setAsking({ path, waits: (e.body?.waits as UpdateWaits | undefined) ?? null });
      else setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const line = partsLine(v, L);
  const pct = partsPercent(v);
  const working = busy || partsBusy(v);
  return (
    <div className={compact ? "parts-update stack small" : "card stack parts-update"}>
      {!compact && <h2>{L("עדכון בחלקים", "Update in parts")}</h2>}
      <p className="small muted parts-update-text">{L("כשרק חלק מ-KesherAI השתנה, מורידים רק אותו (כמה MB במקום ההתקנה המלאה) ומפעילים מחדש רק את השרת.", "When only part of KesherAI changed, only that part is downloaded (a few MB instead of the full installer) and only the server restarts.")}</p>
      {v.running && <p className="small parts-update-text"><bdi className="mono">{v.running.version}</bdi>{v.running.fromParts ? L(" · מחלקים מעודכנים", " · from updated parts") : ""}</p>}
      {line && <p className={`small parts-update-text${v.phase === "failed" ? " error" : ""}`} dir="auto" role="status">{line}</p>}
      {pct !== undefined && <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>}
      {note && <p className="small error parts-update-text" dir="auto">{note}</p>}
      {asking && (
        <UpdateWaitChoice
          first={asking.waits}
          restartWhat="server"
          onWait={() => {
            setAsking(null);
            void api("/api/updates/when-free", { method: "POST", body: { on: true } }).then(() => setNote(L("יותקן כשהמחשב יתפנה.", "Installs when the computer is free.")), (e: Error) => setNote(e.message));
          }}
          onForce={() => void act(asking.path, true)}
          onClose={() => setAsking(null)}
        />
      )}
      <div className="row parts-update-buttons">
        <button type="button" disabled={working} onClick={() => void act("/api/updates/parts/check")}>{L("בדוק", "Check")}</button>
        {v.phase === "ready" && v.offer?.action === "parts" && <button type="button" className="primary" disabled={working} onClick={() => void act("/api/updates/parts/apply")}>{L("עדכן רק את החלק שהשתנה", "Update only the changed part")}</button>}
        {reload && <button type="button" className="primary" onClick={() => location.reload()}>{L("טען מחדש את הדף", "Reload the page")}</button>}
      </div>
    </div>
  );
}
