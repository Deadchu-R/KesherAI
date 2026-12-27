import { useEffect, useRef, useState } from "react";
import { isRemote, withToken } from "../api";
import { getLocale, he$ } from "../i18n";
import { GameInspector } from "./GameInspector";
import { GameSource } from "./GameSource";
import { OpenInChat } from "./OpenInChat";
import { graphPage, liveIntervalMs, nextWorkspaceTab, workspaceChatLine, WORKSPACE_TABS, type WorkspaceEngine, type WorkspaceTab } from "./workspace-line";
import { Segmented } from "../ui/Segmented";
import "./engine-workspace.page.css";
import { Button } from "../ui/Button.js";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const TAB_LABEL: Record<WorkspaceTab, [string, string]> = { scene: ["סצנה", "Scene"], view: ["תצוגה", "View"], console: ["קונסולה", "Console"], materials: ["חומרים", "Materials"], animation: ["אנימציה", "Animation"], graphs: ["גרפים", "Graphs"], code: ["קוד", "Code"] };
/** Remote and phone pictures are fetched smaller (the server resizes with ?w=). */
const REMOTE_W = 640;

/** The engine's own picture of the game or scene: one frame on a tap, or "Live" (a slow loop that stops when hidden). */
function ViewPane({ engine, project }: { engine: WorkspaceEngine; project: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState(false);
  const [kind, setKind] = useState<"scene" | "game">("scene");
  const last = useRef<string | null>(null);
  useEffect(() => () => { if (last.current) URL.revokeObjectURL(last.current); }, []);
  /** One frame; returns false when it failed (the live loop backs off). */
  const grab = async (): Promise<boolean> => {
    try {
      // engineOnly: never fall back to the whole screen (a workspace shows the engine, nothing else on the desktop).
      const res = await fetch(withToken(`/api/games/screenshot${isRemote() ? `?w=${REMOTE_W}` : ""}`), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ engine, project, view: kind, engineOnly: true }) });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
      const next = URL.createObjectURL(await res.blob());
      if (last.current) URL.revokeObjectURL(last.current);
      last.current = next;
      setUrl(next);
      setErr("");
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    }
  };
  const refresh = async () => { setBusy(true); await grab(); setBusy(false); };
  // Live: one frame, then a pause (longer on a phone and after failures), only while the page is visible.
  useEffect(() => {
    if (!live) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fails = 0;
    const tick = async () => {
      if (stop) return;
      if (!document.hidden) fails = (await grab()) ? 0 : fails + 1;
      if (!stop) timer = setTimeout(() => void tick(), liveIntervalMs(isRemote(), fails));
    };
    void tick();
    return () => { stop = true; if (timer) clearTimeout(timer); };
     
  }, [live, kind, engine, project]);
  return (
    <div className="ws-view">
      <div className="row wrap">
        <Button variant="primary" type="button" disabled={busy || live} onClick={() => void refresh()}>{busy ? L("מצלם…", "Capturing…") : L("רענן תמונה", "Refresh picture")}</Button>
        <Button type="button" aria-pressed={live} className={live ? "on" : ""} onClick={() => setLive((v) => !v)}>{live ? L("עצור חי", "Stop live") : L("חי", "Live")}</Button>
        <Segmented kind="pressed" className="inline" aria-label={L("מקור התמונה", "Picture source")} value={kind} onChange={setKind}
          options={[{ id: "scene", label: L("עורך", "Editor") }, { id: "game", label: L("משחק", "Game") }]} />
      </div>
      {err && <p className="small games-problem" role="alert">{err}</p>}
      {url ? <img className="ws-shot" src={url} alt={L("תמונה מהעורך", "A picture from the editor")} /> : !err && <p className="small muted">{L("לחץ על ״רענן תמונה״. העורך צריך להיות פתוח עם הגשר של KesherAI.", "Tap Refresh picture. The editor must be open with the KesherAI bridge.")}</p>}
    </div>
  );
}

type ConsoleLevel = "info" | "warn" | "error";
const LEVELS: ConsoleLevel[] = ["error", "warn", "info"];
const LEVEL_LABEL: Record<ConsoleLevel, [string, string]> = { error: ["שגיאות", "Errors"], warn: ["אזהרות+", "Warnings+"], info: ["הכול", "All"] };

/** The engine's console: recent errors, warnings and prints, filtered by level, refreshed on a tap (read-only). */
function ConsolePane({ engine, project }: { engine: WorkspaceEngine; project: string }) {
  const [level, setLevel] = useState<ConsoleLevel>("warn");
  const [lines, setLines] = useState<Array<{ level: ConsoleLevel; text: string }> | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const load = async (lv: ConsoleLevel) => {
    setBusy(true);
    setErr("");
    try {
      const res = await fetch(withToken(`/api/games/console?${new URLSearchParams({ engine, project, level: lv, count: "80" })}`));
      const j = (await res.json().catch(() => ({}))) as { lines?: Array<{ level: ConsoleLevel; text: string }>; error?: string };
      if (!res.ok) throw new Error(j.error ?? `HTTP ${res.status}`);
      setLines(j.lines ?? []);
    } catch (e) {
      setLines(null);
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void load(level);   }, [level, engine, project]);
  return (
    <div className="ws-console">
      <div className="row wrap">
        <Button variant="primary" type="button" disabled={busy} onClick={() => void load(level)}>{busy ? L("טוען…", "Loading…") : L("רענן", "Refresh")}</Button>
        <Segmented kind="pressed" className="inline" aria-label={L("רמה", "Level")} value={level} onChange={setLevel}
          options={LEVELS.map((lv) => ({ id: lv, label: L(...LEVEL_LABEL[lv]) }))} />
      </div>
      {err && <p className="small games-problem" role="alert">{err}</p>}
      {lines && (lines.length ? (
        <ul className="ws-log" aria-live="polite">
          {lines.map((l, i) => <li key={i} className={`ws-log-${l.level}`} dir="auto">{l.text}</li>)}
        </ul>
      ) : <p className="small muted">{L("אין שורות ברמה הזו.", "No lines at this level.")}</p>)}
    </div>
  );
}

/**
 * The graphs pane: the node editors (Unity's Visual Scripting and C# nodes, Unreal's Blueprints) are pages of their
 * own that work with the engine closed; this links to the engine's page (Godot has none yet, and says so).
 *
 * @param p.engine - The project's engine.
 */
function GraphsPane({ engine }: { engine: WorkspaceEngine }) {
  const page = graphPage(engine);
  return (
    <Card variant="card" className="stack ws-graphs">
      <p className="small" dir="auto">{page
        ? L("עורך הצמתים של המנוע (גרפים, Visual Scripting ו-Blueprints) הוא עמוד נפרד. הוא עובד גם כשהמנוע סגור, ובשלט מהטלפון.", "The engine's node editor (graphs, Visual Scripting and Blueprints) is a page of its own. It works with the engine closed, and from the phone in remote.")
        : L("ל-Godot אין עדיין עורך צמתים ב-KesherAI. הקוד (GDScript) זמין בלשונית ״קוד״.", "Godot has no node editor in KesherAI yet. Its code (GDScript) is in the Code tab.")}</p>
      {page && <a className="button primary" href={page}>{L("פתיחת עורך הצמתים", "Open the node editor")}</a>}
    </Card>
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
  // A wide desktop window shows the picture beside the scene tree; a phone keeps one pane at a time.
  const [wide, setWide] = useState(() => matchMedia("(min-width: 1000px)").matches);
  useEffect(() => {
    const mq = matchMedia("(min-width: 1000px)");
    const on = () => setWide(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  // With seven tabs the strip scrolls on a phone: keep the chosen one in view.
  useEffect(() => { document.getElementById(`ws-tab-${tab}`)?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [tab]);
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
            <Button key={k} type="button" role="tab" id={`ws-tab-${k}`} aria-selected={tab === k} aria-controls={`ws-pane-${k}`} tabIndex={tab === k ? 0 : -1} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{L(...TAB_LABEL[k])}</Button>
          ))}
        </div>
        <OpenInChat line={workspaceChatLine(engine, name, project, tab)} />
      </div>
      <div className="ws-pane" role="tabpanel" id={`ws-pane-${tab}`} aria-labelledby={`ws-tab-${tab}`}>
        {tab === "scene" && (wide && !isRemote()
          ? <div className="ws-split"><GameInspector engine={engine} project={project} /><ViewPane engine={engine} project={project} /></div>
          : <GameInspector engine={engine} project={project} />)}
        {tab === "view" && <ViewPane engine={engine} project={project} />}
        {tab === "console" && <ConsolePane engine={engine} project={project} />}
        {(tab === "materials" || tab === "animation") && <GameInspector key={tab} engine={engine} project={project} only={tab} />}
        {tab === "graphs" && <GraphsPane engine={engine} />}
        {tab === "code" && <GameSource engine={engine} project={project} />}
      </div>
    </div>
  );
}
