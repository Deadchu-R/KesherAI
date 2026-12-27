import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { chipState, secondsLeft, type SceneLock } from "./scene-lock";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The locks of one project, asked again every 15 s while this is shown (not while the tab is hidden), and after a take or release. */
export function useSceneLocks(base: string): { locks: SceneLock[]; you: string; canEdit: boolean; send: (what: "take" | "release", key: string) => Promise<void> } {
  const [state, setState] = useState<{ locks: SceneLock[]; you?: string; canEdit?: boolean }>({ locks: [] });
  const load = useCallback(() => (base ? api<{ locks: SceneLock[]; you?: string; canEdit?: boolean }>(base).then(setState, () => setState({ locks: [] })) : Promise.resolve()), [base]);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (!document.hidden) void load(); }, 15_000);
    return () => clearInterval(t);
  }, [load]);
  const send = async (what: "take" | "release", key: string) => {
    try { await api(`${base}/${what}`, { method: "POST", body: { key } }); } catch (e) { toast((e as Error).message); }
    await load();
  };
  return { locks: state.locks, you: state.you ?? "Owner", canEdit: state.canEdit ?? true, send };
}

/**
 * Who holds the lock on one scene, with what the viewer may do: take it, release their own, or (the owner) take over.
 * A soft lock is only a note: it never writes to the scene.
 * @param props.lockKey - The scene's lock key (see sceneLockKey).
 * @param props.isOwner - The owner's list (take over allowed, label "Owner").
 */
export function SceneLockChip({ lockKey, locks, you, canEdit, isOwner, send }: { lockKey: string; locks: SceneLock[]; you: string; canEdit: boolean; isOwner: boolean; send: (what: "take" | "release", key: string) => Promise<void> }) {
  const st = chipState(locks, lockKey, you, canEdit, isOwner);
  return (
    <span className="scene-lock" role="group" aria-label={L("נעילת סצנה", "Scene lock")}>
      {st.kind === "free" ? (
        <>
          <span className="pill small muted">{L("פנויה", "Free")}</span>
          {st.canTake && <Button type="button" className="small" onClick={() => void send("take", lockKey)}>🔒 {L("נעל לעריכה", "Lock to edit")}</Button>}
        </>
      ) : st.kind === "mine" ? (
        <>
          <span className="pill small guest-live">🔒 {L("נעול על ידך", "Locked by you")} · {secondsLeft(st.lock)}s</span>
          <Button type="button" className="small" onClick={() => void send("release", lockKey)}>{L("שחרר", "Release")}</Button>
        </>
      ) : (
        <>
          <span className="pill small" dir="auto">🔒 {st.lock.owner}</span>
          {st.canTakeOver && <Button type="button" className="small" onClick={() => void send("take", lockKey)}>{L("קח שליטה", "Take over")}</Button>}
          {st.canTakeOver && <Button type="button" className="small" onClick={() => void send("release", lockKey)}>{L("שחרר", "Release")}</Button>}
        </>
      )}
    </span>
  );
}
