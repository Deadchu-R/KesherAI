import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { TerminalPane } from "../ide/Terminal";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Snapshot {
  n: number;
  commit: string;
  label: string;
}

interface Session {
  id: string;
  dir: string;
  snapshots: Snapshot[];
}

/**
 * kesher-code, the Coding Agent side app (`#/kesher-code/<conversation>`, its own window from the desktop app): a
 * terminal in the session's own Git worktree (WebGL-drawn when it can) and its undo points. Undo only touches this
 * session's worktree, so two kesher-code windows on one repo never undo each other's work. Works by its own API calls
 * (no chat turn needed); in the chat, the same terminal is the code session's Terminal tab.
 *
 * @param props.convId - The conversation (code session) id.
 */
export function KesherCode({ convId }: { convId: string }) {
  const [session, setSession] = useState<Session>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    setSession(undefined);
    setError(undefined);
    api<Session>(`/api/kesher-code/sessions/${encodeURIComponent(convId)}`, { method: "POST" }).then(
      (s) => live && setSession(s),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [convId]);

  const act = useCallback(
    async (path: "snapshot" | "undo", body: Record<string, unknown>) => {
      setBusy(true);
      try {
        const r = await api<Session>(`/api/kesher-code/sessions/${encodeURIComponent(convId)}/${path}`, { method: "POST", body });
        setSession(r);
        toast(path === "undo" ? L("חזרתי לנקודה", "Restored the undo point") : L("נשמרה נקודת חזרה", "Undo point saved"));
      } catch (e) {
        toast((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [convId],
  );

  if (error) return <div className="kesher-code kesher-code-error" role="alert">{error}</div>;
  if (!session) return <div className="kesher-code" aria-busy="true">{L("פותח עותק עבודה…", "Opening the worktree…")}</div>;
  const last = session.snapshots.at(-1);
  return (
    <div className="kesher-code">
      <header className="kesher-code-bar">
        <strong>kesher-code</strong>
        <span className="kesher-code-dir" dir="ltr" title={session.dir}>{session.dir}</span>
        <button type="button" disabled={busy} onClick={() => void act("snapshot", { label: new Date().toLocaleTimeString() })}>
          {L("נקודת חזרה", "Undo point")}
        </button>
        <button type="button" disabled={busy || !last} onClick={() => last && void act("undo", { to: last.n })} title={last?.label}>
          {L("בטל עד הנקודה", "Undo to point")}
          {last ? ` #${last.n}` : ""}
        </button>
      </header>
      <TerminalPane convId={convId} session />
    </div>
  );
}
