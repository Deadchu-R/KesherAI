import { useEffect, useRef, useState } from "react";
import { isRemote, withToken } from "../api";
import { getLocale, he$ } from "../i18n";
import { GameInspector } from "./GameInspector";
import { GameSource } from "./GameSource";
import { OpenInChat } from "./OpenInChat";
import { nextWorkspaceTab, workspaceChatLine, WORKSPACE_TABS, type WorkspaceEngine, type WorkspaceTab } from "./workspace-line";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const TAB_LABEL: Record<WorkspaceTab, [string, string]> = { scene: ["סצנה", "Scene"], view: ["תצוגה", "View"], code: ["קוד", "Code"] };
/** Remote and phone pictures are fetched smaller (the server resizes with ?w=). */
const REMOTE_W = 640;

/** The engine's own picture of the game or scene: one frame, refreshed on a tap (never polled, to spare the phone). */
function ViewPane({ engine, project }: { engine: WorkspaceEngine; project: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<"scene" | "game">("scene");
  const last = useRef<string | null>(null);
  useEffect(() => () => { if (last.current) URL.revokeObjectURL(last.current); }, []);
  const refresh = async () => {
    setBusy(true);
    setErr("");
    try {
      // engineOnly: never fall back to the whole screen (a workspace shows the engine, nothing else on the desktop).
      const res = await fetch(withToken(`/api/games/screenshot${isRemote() ? `?w=${REMOTE_W}` : ""}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ engine, project, view: kind, engineOnly: true }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      const next = URL.createObjectURL(await res.blob());
      if (last.current) URL.revokeObjectURL(last.current);
      last.current = next;
      setUrl(next);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ws-view">
      <div className="row wrap">
        <button type="button" className="primary" disabled={busy} onClick={() => void refresh()}>{busy ? L("מצלם…", "Capturing…") : L("רענן תמונה", "Refresh picture")}</button>
        <button type="button" aria-pressed={kind === "scene"} className={kind === "scene" ? "on" : ""} onClick={() => setKind("scene")}>{L("עורך", "Editor")}</button>
        <button type="button" aria-pressed={kind === "game"} className={kind === "game" ? "on" : ""} onClick={() => setKind("game")}>{L("משחק", "Game")}</button>
      </div>
      {err && <p className="small games-problem" role="alert">{err}</p>}
      {url ? <img className="ws-shot" src={url} alt={L("תמונה מהעורך", "A picture from the editor")} /> : !err && <p className="small muted">{L("לחץ על ״רענן תמונה״. העורך צריך להיות פתוח עם הגשר של KesherAI.", "Tap Refresh picture. The editor must be open with the KesherAI bridge.")}</p>}
    </div>
  );
}

/**
 * A Unity-like workspace for one game project (research: gemini-2026-11-30-game-engines-a-unity-like-work): the scene
 * tree and its properties, the engine's picture, and the code, as tabs that fit a 390 px phone and remote, with
 * "Open in chat" always at hand. It reuses the existing inspector and source views (no new engine API), so it
 * works with the engine closed where they do.
 *
 * @param p.engine - The project's engine.
 * @param p.name - Its name (shown, and named in the chat line).
 * @param p.project - Its folder.
 */
export function EngineWorkspace({ engine, name, project }: { engine: WorkspaceEngine; name: string; project: string }) {
  const [tab, setTab] = useState<WorkspaceTab>("scene");
  const rtl = getLocale() === "he";
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    setTab((t) => nextWorkspaceTab(t, (e.key === "ArrowRight") === !rtl ? 1 : -1));
  };
  return (
    <div className="ws">
      <div className="ws-bar row wrap">
        <div className="ws-tabs" role="tablist" aria-label={L("חלוניות סביבת העבודה", "Workspace panes")} onKeyDown={onKey}>
          {WORKSPACE_TABS.map((k) => (
            <button key={k} type="button" role="tab" id={`ws-tab-${k}`} aria-selected={tab === k} aria-controls={`ws-pane-${k}`} tabIndex={tab === k ? 0 : -1} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{L(...TAB_LABEL[k])}</button>
          ))}
        </div>
        <OpenInChat line={workspaceChatLine(engine, name, project, tab)} />
      </div>
      <div className="ws-pane" role="tabpanel" id={`ws-pane-${tab}`} aria-labelledby={`ws-tab-${tab}`}>
        {tab === "scene" && <GameInspector engine={engine} project={project} />}
        {tab === "view" && <ViewPane engine={engine} project={project} />}
        {tab === "code" && <GameSource engine={engine} project={project} />}
      </div>
    </div>
  );
}
