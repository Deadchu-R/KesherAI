import { useEffect, useRef, useState } from "react";
import { UnityCliPanel } from "./UnityCliPanel";
import { StandInLevels, StandInScenes } from "../StandInScenes";
import { BlueprintCanvas, type GNode } from "../BlueprintCanvas";
import { Fullscreen } from "../Fullscreen";
import { BlueprintCode, type Lang } from "../BlueprintCode";
import { ScriptNodes } from "../ScriptNodes";
import { FoundUnityProjects } from "../FoundUnityProjects";
import { WidgetDesigner } from "../WidgetDesigner";
import { api, withToken } from "../api";
import { getLocale, he$ } from "../i18n";
import { createConversation, toast, useLibrary } from "../library";
import { AddUnityPackage } from "../engine/AddUnityPackage";
import { BlueprintVariables, type BpVar } from "../engine/BlueprintVariables";
import { ConnectSteps } from "../engine/ConnectSteps";
import { ConvertedCopy } from "../engine/ConvertedCopy";
import { UnityCompileFailed } from "../engine/UnityCompileFailed";
import { ConnectUnityAssistant } from "../engine/ConnectUnityAssistant";
import { NewBlueprint } from "../engine/NewBlueprint";
import { OpenInChat } from "../engine/OpenInChat";
import { PluginUpdate } from "../engine/PluginUpdate";
import { CloseEditor } from "../engine/CloseEditor";
import { GameSource } from "../engine/GameSource";
import { PlayTests } from "../engine/PlayTests";
import { Select } from "../ui/Select";
import type { BpCompileMessage } from "@kesher/shared";
import { startPolling } from "../poll";
import "../code-ai-bubble.page.css";
import "./unreal-page.page.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Status {
  connected: boolean;
  editor?: { project: string; engine: string; bridge: string; projectFile?: string };
  projects: string[];
  queued: number;
  /** Unity: whether Unity's CLI is installed, and the project shown. */
  cli?: boolean;
  active?: string;
  latestBridge: string;
  download: string;
  /** Unreal: when a Blueprint last compiled in the editor. */
  changedAt?: number;
  /** Unreal: the editor is closed and commands run in a headless editor (plugin 0.1.13+). */
  offline?: boolean;
}
/** An entry of the Unity project menu (GET /api/unity/projects). */
interface UnityMenuItem { name: string; path: string; engine?: string; added: boolean; active: boolean; parent?: string }
interface BpItem { path: string; name: string; parent?: string; saved?: boolean }
interface Blueprint { path: string; name: string; parent?: string; variables: BpVar[]; graphs: Array<{ name: string; kind: string; nodes: GNode[] }> }
interface Queued { id: string; path: string; graph: string; request?: string; at: string; ops: unknown[] }

/**
 * Unreal: your project's Blueprints, seen and changed in words, through the
 * KesherAI Bridge plugin. With Unreal closed, the copy saved here is shown
 * and changes wait until the editor connects.
 */
export function UnrealPage({ kind = "unreal" }: { kind?: "unreal" | "unity" }) {
  const base = `/api/${kind}`;
  const unity = kind === "unity";
  const app = unity ? "Unity" : "Unreal";
  const [st, setSt] = useState<Status | null>(null);
  const [list, setList] = useState<{ blueprints: BpItem[]; offline: boolean; project?: string } | null>(null);
  // A link can open one graph at once (#/unity?graph=Assets/Graphs/Door.asset), e.g. from a notification.
  const [path, setPath] = useState(() => new URLSearchParams(location.hash.split("?")[1] ?? "").get("graph")?.slice(0, 1000) ?? "");
  const [bp, setBp] = useState<{ graph: Blueprint; offline: boolean; savedAt?: string; pending?: number; compile?: { ok: boolean; at: string; messages: BpCompileMessage[] } } | null>(null);
  const [graphName, setGraphName] = useState("");
  const [filter, setFilter] = useState("");
  const [request, setRequest] = useState("");
  // Which model makes the change (remembered here): a big model can be slow or stuck, a small one is often enough.
  const [models, setModels] = useState<Array<{ id: string; name: string }>>([]);
  const [model, setModel] = useState(() => {
    try {
      return localStorage.getItem("kesher.graphModel") ?? "";
    } catch {
      return "";
    }
  });
  useEffect(() => {
    void api<{ models: Array<{ id: string; name: string; category: string }> }>("/api/models").then((r) => setModels(r.models.filter((m) => m.category === "chat")), () => undefined);
  }, []);
  const chooseModel = (id: string) => {
    setModel(id);
    try {
      localStorage.setItem("kesher.graphModel", id);
    } catch {
      // private window: not remembered
    }
  };
  const [busy, setBusy] = useState(false);
  // The last Compile / Check: each line, with the node it is about when known (tap: shows the node).
  const [report, setReport] = useState<Array<{ text: string; node?: string; graph?: string }>>([]);
  // The AI bubble over the node view: a short chat about the Blueprint shown (follow-ups know what came before).
  const [bubble, setBubble] = useState(false);
  // Graph, code, or both side by side (remembered); a line clicked in the code flashes its node.
  // Unity: Visual Scripting graphs, or C# scripts shown as nodes.
  const [source, setSource] = useState<"graphs" | "scripts" | "code">("graphs");
  const [view, setView] = useState<"graph" | "code" | "both" | "design">(() => {
    try {
      const v = localStorage.getItem("kesher.bpView");
      return v === "code" || v === "both" ? v : "graph";
    } catch {
      return "graph";
    }
  });
  const chooseView = (v: "graph" | "code" | "both" | "design") => {
    setView(v);
    try {
      localStorage.setItem("kesher.bpView", v);
    } catch {
      // private window: not remembered
    }
  };
  const [flash, setFlash] = useState<{ id: string; n: number }>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [chat, setChat] = useState<Array<{ who: "you" | "ai"; lines: string[]; picture?: string; log?: string[]; link?: string }>>([]);
  // The bubble can be connected to a regular chat: then its messages go there (the chat's agent and tools, kept in the chat list).
  const { conversations } = useLibrary();
  const [linked, setLinked] = useState(() => {
    try {
      return localStorage.getItem("kesher.ue.chat") ?? "";
    } catch {
      return "";
    }
  });
  const link = (id: string) => {
    setLinked(id);
    try {
      localStorage.setItem("kesher.ue.chat", id);
    } catch {
      // private window: not remembered
    }
  };
  const linkedTitle = conversations.find((c) => c.id === linked)?.title;
  const [testing, setTesting] = useState(false);
  const chatEnd = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chatEnd.current?.scrollIntoView({ block: "nearest" });
  }, [chat, busy]);
  const [queue, setQueue] = useState<Queued[]>([]);
  // Unreal closed: changes wait and sync in the background (a headless editor), no open editor needed.
  const [sync, setSync] = useState<{ waiting: number; clashes?: number; running: boolean; lastAt?: string; lastError?: string } | null>(null);
  const loadSync = () => void (api<NonNullable<typeof sync>>(`${base}/sync`).then((n) => setSync((was) => {
    if (was && (was.waiting > 0 || was.running) && n.waiting === 0 && !n.running && path) { loadBp(path); loadQueue(); }
    return n;
  }), () => undefined));
  useEffect(() => {
    loadSync();
    const t = setInterval(() => { if (sync && (sync.waiting > 0 || sync.running)) loadSync(); }, 3000);
    return () => clearInterval(t);
  }, [sync?.waiting, sync?.running, path]);

  const loadStatus = () => void api<Status>(base).then(setSt, () => undefined);
  const loadList = () => void api<typeof list>(`${base}/blueprints`).then(setList, () => undefined);
  // Unity: the project menu lists every project found on the computer; reloaded when the added ones or the active one change (not on every poll: it scans folders).
  const [menu, setMenu] = useState<UnityMenuItem[]>([]);
  const menuKey = `${st?.projects.join("|") ?? ""}#${st?.active ?? ""}`;
  useEffect(() => {
    if (unity && st) void api<{ projects: UnityMenuItem[] }>(`${base}/projects`).then((r) => setMenu(r.projects), () => undefined);
  }, [unity, base, menuKey]);
  const loadQueue = () => void api<Queued[]>(`${base}/queue`).then(setQueue, () => undefined);
  const loadBp = (p: string) =>
    void api<NonNullable<typeof bp>>(`${base}/graph?path=${encodeURIComponent(p)}`).then(
      (r) => {
        // Opening another Blueprint: a Widget Blueprint starts in the Designer.
        setBp((was) => {
          if (was?.graph.path !== r.graph.path && /UserWidget|Widget$/.test(r.graph.parent ?? "")) setView("design");
          return r;
        });
        setGraphName((g) => (r.graph.graphs.some((x) => x.name === g) ? g : r.graph.graphs[0]?.name ?? ""));
      },
      (e: Error) => {
        setBp(null);
        toast(e.message);
      },
    );

  useEffect(() => {
    loadStatus();
    loadList();
    loadQueue();
    const added = () => { loadStatus(); loadList(); };
    addEventListener("kesher-unity-added", added);
    const stopPoll = startPolling(loadStatus, unity ? 8000 : 5000, { whenHidden: "pause", skipFirst: true });
    return () => {
      stopPoll();
      removeEventListener("kesher-unity-added", added);
    };
  }, []);
  // "Sync on open" (Unity): is the copy shown still Unity's graph? Unity open: Unity is asked; closed: whether Unity
  // saved the file since. When they differ the page says what changed and offers Refresh instead of jumping.
  const [check, setCheck] = useState<GraphCheck | null>(null);
  const runCheck = (p: string, thenLoad: boolean) =>
    void api<GraphCheck>(`${base}/graph/check?path=${encodeURIComponent(p)}`).then(
      (c) => {
        setCheck(c.same ? null : c);
        if (c.same && thenLoad) loadBp(p);
      },
      () => thenLoad && loadBp(p),
    );
  // When the editor connects or leaves, read again (live or the saved copy).
  const connected = st?.connected ?? false;
  useEffect(() => {
    loadList();
    loadQueue();
    if (!path) return;
    // Unity just opened while the offline copy was shown: compare first, so nothing changes under the user's hands.
    if (connected && bp?.offline) runCheck(path, true);
    else loadBp(path);
  }, [connected]);
  useEffect(() => {
    setCheck(null);
    if (path) loadBp(path);
    if (path) runCheck(path, false);
    setChat([]);
  }, [path]);
  // When the graph was last read (shown under the canvas), and an immediate read when the editor compiles.
  const [readAt, setReadAt] = useState(0);
  useEffect(() => {
    if (bp) setReadAt(Date.now());
  }, [bp]);
  // Live sync: a change made in the editor itself (a node added in Unreal or Unity) shows here too.
  // Every 5 seconds the page asks when the editor last changed (Unity package 0.2.5: any edit or save; Unreal:
  // a compile) and reads the graph only then; with an older Unity package, the whole graph every 10 seconds.
  // Skipped right after a click or key here, so nothing jumps under the mouse.
  const touched = useRef(0);
  useEffect(() => {
    if (!connected || !path) return;
    const mark = () => { touched.current = Date.now(); };
    addEventListener("pointerdown", mark, true);
    addEventListener("keydown", mark, true);
    let last = 0;
    let tick = 0;
    const read = () =>
      void api<NonNullable<typeof bp>>(`${base}/graph?path=${encodeURIComponent(path)}`).then(
        (r) => {
          setReadAt(Date.now());
          setBp((was) => (was && was.graph.path === r.graph.path && JSON.stringify(was) !== JSON.stringify(r) ? r : was));
        },
        () => undefined,
      );
    const tm = setInterval(() => {
      tick++;
      if (document.hidden || Date.now() - touched.current < 6000) return;
      void api<{ changedAt: number }>(`${base}/changed`).then(
        ({ changedAt }) => {
          if (changedAt) {
            if (last && changedAt !== last) read();
            else setReadAt(Date.now());
            last = changedAt;
          } else if (tick % 2 === 0) read();
        },
        () => undefined,
      );
    }, 5000);
    return () => {
      clearInterval(tm);
      removeEventListener("pointerdown", mark, true);
      removeEventListener("keydown", mark, true);
    };
  }, [connected, path]);

  if (!st) return <div className="page"><p className="muted">{L("בודק…", "Checking…")}</p></div>;

  const call = async (cmd: "open" | "compile" | "save") => {
    try {
      const r = await api<{ ok?: boolean; messages?: Array<{ severity: string; text: string; node?: string; graph?: string }> }>(`${base}/${cmd}`, { method: "POST", body: { path } });
      if (cmd === "compile") {
        setReport(r.messages?.length ? r.messages.map((m) => ({ text: `${m.severity === "error" ? "⛔" : "⚠"} ${m.text}`, ...(m.node ? { node: m.node } : {}), ...(m.graph ? { graph: m.graph } : {}) })) : [{ text: L("✅ קומפל בלי שגיאות.", "✅ Compiled with no errors.") }]);
        // The nodes are marked from the kept result (Unreal).
        if (!unity) loadBp(path);
      }
      else toast(cmd === "save" ? L("נשמר.", "Saved.") : L(`נפתח ב-${app}.`, `Opened in ${app}.`));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  /** A change in words (the bubble), or a full request from the code view (shown in the bubble by its short name). */
  const edit = async (given?: string, shown?: string) => {
    const asked = (given ?? request).trim();
    if (!asked) return;
    setBusy(true);
    setReport([]);
    if (given) setBubble(true);
    // Earlier requests in this bubble, so "now make it red" knows what "it" is (they are already applied).
    const earlier = chat.filter((c) => c.who === "you").slice(-4).map((c) => c.lines[0]);
    const full = !given && earlier.length ? `${asked}\n\n(Earlier in this conversation, already applied: ${earlier.map((e, i) => `${i + 1}) ${e}`).join(" ")})` : asked;
    setChat((c) => [...c, { who: "you", lines: [shown ?? asked] }]);
    if (!given) setRequest("");
    if (linked && !unity) {
      try {
        await viaChat(asked);
      } catch (e) {
        setChat((c) => [...c, { who: "ai", lines: [`⛔ ${(e as Error).message}`] }]);
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      const r = await api<{ note: string; applied: boolean; queued?: string; result?: { results: Array<{ ok: boolean; error?: string; op: string }>; failed: number }; compile?: { ok: boolean; messages: Array<{ severity: string; text: string }> } }>(`${base}/edit`, { method: "POST", body: { path, graph: graphName, request: full, ...(model ? { model } : {}) } });
      const lines = [r.note || L("בוצע.", "Done.")];
      if (r.queued) lines.push(L(`⏳ ${app} סגור: השינוי ממתין ויוחל כשתפתח את הפרויקט.`, `⏳ ${app} is closed: the change waits and is applied when you open the project.`));
      r.result?.results.filter((x) => !x.ok).forEach((x) => lines.push(`⚠ ${x.error ?? x.op}`));
      if (r.applied) lines.push(L(`Ctrl+Z ב-${app} מבטל את השינוי. לא נשמר לדיסק עד שתלחץ שמור.`, `Ctrl+Z in ${app} undoes it. Not saved to disk until you press Save.`));
      r.compile?.messages.forEach((m) => lines.push(`${m.severity === "error" ? "⛔" : "⚠"} ${m.text}`));
      setChat((c) => [...c, { who: "ai", lines }]);
      loadQueue();
      if (r.applied) loadBp(path);
    } catch (e) {
      setChat((c) => [...c, { who: "ai", lines: [`⛔ ${(e as Error).message}`] }]);
    } finally {
      setBusy(false);
    }
  };

  /** Sends the request to the connected chat, with what is shown here, and shows the chat's answer in the bubble. */
  const viaChat = async (asked: string) => {
    type Conv = { session: { status: string }; events: Array<{ type: string; text?: string; seq?: number }> };
    const before = await api<Conv>(`/api/conversations/${linked}`);
    const last = before.events.at(-1)?.seq ?? 0;
    const context = `[From the Unreal Blueprints page: the user is looking at the Blueprint ${path}${graphName ? `, graph ${graphName}` : ""}. Use unreal_read_graph, unreal_change_graph and unreal_test_blueprint on it.]`;
    await api(`/api/conversations/${linked}/messages`, { method: "POST", body: { text: `${asked}\n\n${context}` } });
    const open = `#/c/${linked}`;
    for (let i = 0; i < 900; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const c = await api<Conv>(`/api/conversations/${linked}`);
      const fresh = c.events.filter((e) => (e.seq ?? 0) > last);
      const said = fresh.filter((e) => e.type === "assistant" && e.text).map((e) => e.text!);
      if (c.session.status === "waiting") {
        setChat((x) => [...x, { who: "ai", lines: [...said, L("⏸ הצ'אט מחכה לאישור שלך — פתחו אותו לאשר.", "⏸ The chat is waiting for your approval — open it to approve.")], link: open }]);
        return;
      }
      if (fresh.length && c.session.status !== "running") {
        setChat((x) => [...x, { who: "ai", lines: said.length ? said : [L("בוצע.", "Done.")], link: open }]);
        loadBp(path);
        return;
      }
    }
  };

  /** "Test": plays the game in Unreal (or the scene in Unity's Play Mode) for a few seconds and a model says whether the Blueprint does what it should. */
  const test = async () => {
    if (!path || testing) return;
    const goal = request.trim();
    setBubble(true);
    setTesting(true);
    setRequest("");
    setChat((c) => [...c, { who: "you", lines: [goal ? `🧪 ${L("בדיקה", "Test")}: ${goal}` : `🧪 ${L("בדיקה", "Test")}`] }]);
    try {
      const r = await api<{ played: boolean; reason?: string; compile: string[]; log: Array<{ kind: string; category: string; text: string }>; pictureId?: string; placed?: string; seconds: number; verdict: string; summary: string }>(`${base}/test`, { method: "POST", body: { path, seconds: 6, goal, lang: getLocale(), ...(model ? { model } : {}) } });
      const lines = r.verdict ? r.verdict.split("\n").filter((l) => l.trim()) : [r.summary];
      if (!r.played && r.reason) lines.unshift(`⛔ ${r.reason}`);
      setChat((c) => [...c, { who: "ai", lines, ...(r.pictureId ? { picture: r.pictureId } : {}), log: [...r.compile.map((x) => `⚠ ${x}`), ...r.log.map((l) => `${l.kind === "error" ? "⛔ " : l.kind === "warning" ? "⚠ " : ""}${l.text}`)] }]);
    } catch (e) {
      setChat((c) => [...c, { who: "ai", lines: [`⛔ ${(e as Error).message}`] }]);
    } finally {
      setTesting(false);
    }
  };

  // Only an older plugin is offered the update (a newer one, from a newer KesherAI on another computer, is left alone).
  // A converted copy's version "0.1.33-ue4.27" counts as 0.1.33 (it is never offered the UE5 plugin).
  const older = (a: string, b: string) => {
    const x = a.replace(/-ue\d+\.\d+.*$/i, "").split(".").map(Number);
    const y = b.replace(/-ue\d+\.\d+.*$/i, "").split(".").map(Number);
    for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
    return false;
  };
  const outdated = st.editor && st.editor.bridge && older(st.editor.bridge, st.latestBridge);
  const graph = bp?.graph.graphs.find((g) => g.name === graphName) ?? bp?.graph.graphs[0];
  // A Widget Blueprint (UMG) opens in the Designer; "design" means graph for any other Blueprint.
  const isWidget = /UserWidget|Widget$/.test(bp?.graph.parent ?? "");
  // Unreal: the last compile's messages by node (the canvas marks them), and Blueprint classes' parents (pin checks).
  const errors = new Map<string, BpCompileMessage[]>();
  for (const m of unity ? [] : bp?.compile?.messages ?? []) if (m.node) errors.set(m.node, [...(errors.get(m.node) ?? []), m]);
  // The last Compile pressed here, else the kept result of the last compile (e.g. the one after a sync).
  const shownReport = report.length ? report : (bp?.compile?.messages ?? []).map((m) => ({ text: `${m.severity === "error" ? "⛔" : "⚠"} ${m.text}`, ...(m.node ? { node: m.node } : {}), ...(m.graph ? { graph: m.graph } : {}) }));
  const parents = Object.fromEntries((list?.blueprints ?? []).filter((b) => b.parent).map((b) => [b.name, b.parent!]));
  const shownView = view === "design" && !(isWidget && !unity) ? "graph" : view;
  const shown = (list?.blueprints ?? []).filter((b) => !filter || b.name.toLowerCase().includes(filter.toLowerCase()));
  const neverConnected = !st.connected && !st.projects.length;
  // The editor is closed but the work still runs: Unreal in a headless editor, Unity through its CLI (both slower).
  const ready = st.connected || (unity ? !!st.cli : !!st.offline);

  return (
    <div className="page ue-page">
      <div className="row ue-head">
        <h1 className="grow">{unity ? "Unity" : "Unreal Blueprints"}</h1>
        <OpenInChat line={unity ? (st.active ? `[Unity project: ${st.active.split(/[\\/]/).pop()} — ${st.active}] ` : "") : list?.project ? `[Unreal project: ${list.project}${st.editor?.projectFile ? ` — ${st.editor.projectFile}${st.connected ? "; the editor is connected" : ""}` : st.connected ? " — the editor is connected" : ""}] ` : ""} />
        <span className={`pill ${st.connected ? "good" : ""}`}>
          {st.connected ? `🟢 ${L("מחובר", "Connected")} · ${st.editor!.project} · ${unity ? "Unity" : "UE"} ${st.editor!.engine}` : ready ? `🟡 ${L(`${app} סגור · עובד ברקע (איטי יותר)`, `${app} is closed · works in the background (slower)`)}${list?.project ? ` · ${list.project}` : ""}` : `⚪ ${L(`${app} לא מחובר`, `${app} not connected`)}${list?.project ? ` · ${L("מציג עותק שמור של", "showing the saved copy of")} ${list.project}` : ""}`}
        </span>
        {/* The project's editor log in the Logs page (search, patterns, Explain), also with Unreal closed. */}
        {unity ? <a className="button" href="#/logs?source=unity-editor">📜 {L("יומן", "Log")}</a> : list?.project ? <a className="button" href={`#/logs?unreal=${encodeURIComponent(list.project)}`}>📜 {L("יומן", "Log")}</a> : null}
        {st.connected && <CloseEditor kind={unity ? "unity" : "unreal"} onClosed={() => { loadStatus(); loadList(); }} />}
      </div>
      {unity && <UnityCliPanel hasProject={st.projects.length > 0} onMade={() => { loadStatus(); loadList(); }} />}
      {unity ? <StandInScenes engine="unity" /> : <StandInLevels />}
      {!unity && <PlayTests ready={ready} />}
      {unity && <FoundUnityProjects onAdded={() => { loadStatus(); loadList(); }} />}
      {unity && (st.projects.length > 0 || menu.length > 0) && (
        <div className="row ue-projects">
          <Select value={menu.find((m) => m.active)?.path ?? st.active ?? ""} onChange={(e) => void api("/api/unity/project", { method: "PUT", body: { project: e.target.value } }).then(() => { loadStatus(); loadList(); }, (err: Error) => toast(err.message))} aria-label={L("פרויקט", "Project")}>
            {/* Every Unity project on the computer; picking one that is not added yet adds it (the phone may only pick found ones). */}
            {!menu.length && st.projects.map((p) => <option key={p} value={p}>{p.split(/[\\/]/).pop()}</option>)}
            {menu.map((m) => <option key={m.path} value={m.path}>{`${m.added ? "" : "＋ "}${m.name}${m.parent ? ` · ${m.parent}` : ""}${m.engine ? ` · Unity ${m.engine}` : ""}${m.added ? "" : ` · ${L("לא נוסף", "not added")}`}`}</option>)}
          </Select>
          {st.projects.length > 0 && (
            <>
              <AddUnityPackage compact {...(st.active ? { project: st.active } : {})} />
              <ConnectUnityAssistant />
              <span className="row bp-code-lang" role="tablist" aria-label={L("מה להציג", "What to show")}>
                <button type="button" role="tab" aria-selected={source === "graphs"} className={source === "graphs" ? "on" : ""} onClick={() => setSource("graphs")}>{L("גרפים", "Graphs")}</button>
                <button type="button" role="tab" aria-selected={source === "scripts"} className={source === "scripts" ? "on" : ""} onClick={() => setSource("scripts")} title={L("סקריפטי C# כנודים, לעבודה בלי קוד", "C# scripts as nodes, to work without code")}>{L("סקריפטים C#", "C# scripts")}</button>
                <button type="button" role="tab" aria-selected={source === "code"} className={source === "code" ? "on" : ""} onClick={() => setSource("code")} title={L("קוד ה-C# של הפרויקט, גם כש-Unity סגור", "The project's C# code, also with Unity closed")}>{L("קוד", "Code")}</button>
              </span>
              {!st.connected && <span className="muted small">{L("Unity סגור: כל פעולה תריץ את Unity ברקע (איטי יותר).", "Unity is closed: each action runs Unity in the background (slower).")}</span>}
            </>
          )}
        </div>
      )}
      {unity && st.projects.length > 0 && <UnityCompileFailed {...(st.active ? { project: st.active } : {})} />}
      {unity && menu.length > 0 && <ConvertedCopy engine="unity" projects={menu.filter((m) => m.path === (st.active ?? "")).map((m) => ({ name: m.name, path: m.path, engine: m.engine }))} />}
      {outdated && !unity && <PluginUpdate latest={st.latestBridge} now={st.editor!.bridge} download={st.download} />}

      {(neverConnected || (!st.connected && !unity)) && (
        <ConnectSteps unity={unity} download={st.download} />
      )}

      {!unity && (
        <div className="row ue-projects">
          <span className="row bp-code-lang" role="tablist" aria-label={L("מה להציג", "What to show")}>
            <button type="button" role="tab" aria-selected={source !== "code"} className={source !== "code" ? "on" : ""} onClick={() => setSource("graphs")}>Blueprints</button>
            <button type="button" role="tab" aria-selected={source === "code"} className={source === "code" ? "on" : ""} onClick={() => setSource("code")} title={L("קוד ה-C++ וה-Verse של הפרויקט, גם כש-Unreal סגור", "The project's C++ and Verse code, also with Unreal closed")}>{L("קוד", "Code")}</button>
          </span>
        </div>
      )}
      {source === "code" && (unity ? st.active && <GameSource key={st.active} engine="unity" project={st.active} /> : <GameSource engine="unreal" />)}
      {unity && source === "scripts" && st.active && <ScriptNodes key={st.active} />}
      {!neverConnected && !(unity && source === "scripts") && source !== "code" && (
        <div className={`ue-body${view === "both" || view === "design" ? " wide" : ""}`}>
          <aside className="ue-list card">
            <input dir="auto" placeholder={unity ? L("חיפוש גרף…", "Find a graph…") : L("חיפוש Blueprint…", "Find a Blueprint…")} value={filter} onChange={(e) => setFilter(e.target.value)} />
            <Select className="ue-select" value={path} onChange={(e) => setPath(e.target.value)} aria-label={unity ? "Script Graph" : "Blueprint"}>
              <option value="">{unity ? L("בחר Script Graph או State Graph", "Choose a Script Graph or State Graph") : L("בחר Blueprint", "Choose a Blueprint")}</option>
              {shown.map((b) => <option key={b.path} value={b.path} disabled={!ready && !b.saved}>{b.name}</option>)}
            </Select>
            <ul>
              {shown.map((b) => (
                <li key={b.path}>
                  <button type="button" className={b.path === path ? "on" : ""} disabled={!ready && !b.saved} onClick={() => setPath(b.path)} title={b.path}>
                    <span className="grow">{b.name}</span>
                    {b.parent && <span className="muted small">{b.parent}</span>}
                  </button>
                </li>
              ))}
              {!shown.length && <li className="muted small">{unity ? L("אין עדיין Script Graphs או State Graphs.", "No Script Graphs or State Graphs yet.") : L("אין Blueprints עדיין.", "No Blueprints yet.")}</li>}
            </ul>
            {!unity && (st.connected || st.projects.length > 0) && <NewBlueprint connected={ready} onMade={(p) => { loadList(); loadQueue(); setPath(p); }} />}
          </aside>

          <section className="ue-main card stack">
            {!bp ? (
              <p className="muted">{unity ? L("בחר גרף (Script Graph או State Graph) מהרשימה.", "Choose a graph (Script Graph or State Graph) from the list.") : L("בחר Blueprint מהרשימה.", "Choose a Blueprint from the list.")}</p>
            ) : (
              <>
                <div className="row ue-tools">
                  <strong className="grow">{bp.graph.name}{bp.graph.parent ? <span className="muted small"> · {bp.graph.parent}</span> : null}</strong>
                  {bp.offline && bp.savedAt && <span className="muted small ue-offline-copy" title={L(`${app} סגור: עריכות ממתינות ומסונכרנות יחד`, `${app} is closed: edits wait and sync together`)}>{L("עותק לא מקוון, נשמר ", "Offline copy, saved ")}{new Date(bp.savedAt).toLocaleString()}</span>}
                  <button type="button" disabled={!st.connected} onClick={() => void call("open")}>{L(`פתח ב-${app}`, `Open in ${app}`)}</button>
                  <button type="button" disabled={!ready} onClick={() => void call("compile")}>{unity ? L("בדוק", "Check") : L("קמפל", "Compile")}</button>
                  <button type="button" disabled={!ready} onClick={() => void call("save")}>{L("שמור", "Save")}</button>
                  <button type="button" className="primary" disabled={!st.connected || testing} onClick={() => void test()} title={unity ? L("מריץ את הסצנה ב-Play Mode כמה שניות, אוסף את ה-Console ותמונה, והמודל בודק אם הגרף עובד", "Plays the scene in Play Mode for a few seconds, collects the Console and a picture, and the model checks whether the graph works") : L("מריץ את המשחק ב-Unreal כמה שניות, אוסף את הלוג ותמונה, והמודל בודק אם ה-Blueprint עובד", "Plays the game in Unreal for a few seconds, collects the log and a picture, and the model checks whether the Blueprint works")}>{testing ? L("בודק…", "Testing…") : `🧪 ${L("בדיקה", "Test")}`}</button>
                </div>
                <div className="ue-tabs" role="tablist">
                  {bp.graph.graphs.map((g) => (
                    <button key={g.name} type="button" role="tab" aria-selected={g.name === graph?.name} className={g.name === graph?.name ? "on" : ""} onClick={() => setGraphName(g.name)}>
                      {g.kind === "function" ? "ƒ " : g.kind === "macro" ? "⧉ " : ""}{g.name}{bp.compile?.messages.some((m) => m.graph === g.name && m.severity === "error") ? " ⛔" : ""}
                    </button>
                  ))}
                </div>
                <div className="ue-views" role="tablist" aria-label={L("תצוגה", "View")}>
                  {(isWidget && !unity ? (["design", "graph", "code", "both"] as const) : (["graph", "code", "both"] as const)).map((v) => (
                    <button key={v} type="button" role="tab" aria-selected={shownView === v} className={shownView === v ? "on" : ""} onClick={() => chooseView(v)}>
                      {v === "design" ? L("עיצוב", "Designer") : v === "graph" ? L("גרף", "Graph") : v === "code" ? L("קוד", "Code") : L("זה לצד זה", "Side by side")}
                    </button>
                  ))}
                </div>
                {shownView === "design" && <WidgetDesigner path={path} editable={st.connected && !bp.offline} {...(model ? { model } : {})} />}
                <div className={`ue-split${shownView === "both" ? " both" : ""}`} hidden={shownView === "design"}>
                {shownView !== "graph" && shownView !== "design" && graph && (
                  <BlueprintCode
                    nodes={graph.nodes}
                    selected={picked}
                    editable={st.connected || unity}
                    busy={busy}
                    onPick={(id) => {
                      if (shownView === "code") chooseView("both");
                      setFlash((f) => ({ id, n: (f?.n ?? 0) + 1 }));
                    }}
                    {...(bp ? { translate: { name: bp.graph.name, unity, run: (lang: Lang, draft: string) => api<{ code: string }>(`${base}/translate`, { method: "POST", body: { path, graph: graph.name, lang, draft, ...(model ? { model } : {}) } }).then((r) => r.code, (e: Error) => { toast(e.message); throw e; }) } } : {})}
                    onApply={(code, before) => void edit(`Change this graph so it does exactly what this code says. The code is the graph written as text (one line per node, in the order the exec wires run; "x = Node(...)" names a node's outputs; indented blocks under "then:" / "else:" are those exec outputs). Make only the differences.\n\nBEFORE:\n${before.slice(0, 3000)}\n\nAFTER:\n${code.slice(0, 3000)}`, L("עדכון הגרף לפי הקוד", "Update the graph from the code"))}
                  />
                )}
                {check && !check.same && (
                  <div className="ue-check small" role="status">
                    <span dir="auto">
                      {check.editor
                        ? L(`הגרף ב-${app} שונה מהעותק השמור: ${checkWords(check, "he")}.`, `${app}'s graph differs from the saved copy: ${checkWords(check, "en")}.`)
                        : L(`${app} שמר את הגרף אחרי שהעותק הזה נקרא. רענון קורא אותו שוב (${app} ברקע, כדקה).`, `${app} saved this graph after this copy was read. Refresh reads it again (${app} in the background, about a minute).`)}
                      {check.pending > 0 ? ` ${L(`${check.pending} שינויים שלך מחכים ויבדקו מול הגרף החדש.`, `${check.pending} of your changes are waiting and are checked against the new graph.`)}` : ""}
                    </span>
                    <button type="button" className="primary small" onClick={() => { setCheck(null); loadBp(path); }}>{L("רענן", "Refresh")}</button>
                    <button type="button" className="ghost small" onClick={() => setCheck(null)}>{L("השאר את העותק", "Keep this copy")}</button>
                  </div>
                )}
                <Fullscreen hidden={shownView === "code"} label={L("הגרף במסך מלא", "The graph, full screen")}>
                <div className="ue-graph-row">
                <div className="ue-stage">
                  <div className="ue-canvas">{graph && <BlueprintCanvas unity={unity} nodes={graph.nodes} path={path} graph={graph.name} editable={(st.connected && !bp.offline) || (!st.connected && (!!st.offline || !unity))} {...(errors.size ? { errors } : {})} {...(!unity ? { parents } : {})} readOnlyWhy={!st.connected ? L(`${app} לא מחובר ל-KesherAI כרגע, ולכן הגרף לקריאה בלבד. פתחו את הפרויקט ב-${app} (עם התוסף של KesherAI) והוא יתחבר לבד.`, `${app} is not connected to KesherAI now, so the graph is read-only. Open the project in ${app} (with the KesherAI plugin) and it connects by itself.`) : L("זה עותק שנשמר מהפעם האחרונה שהפרויקט היה פתוח. פתחו את הפרויקט בעורך כדי לערוך.", "This is the copy saved the last time the project was open. Open the project in the editor to edit.")} onChanged={() => { loadBp(path); loadSync(); }} flash={flash} onSelect={setPicked} />}</div>
                  {!st.connected && sync && (sync.waiting > 0 || sync.running || sync.lastError) && (
                    <div className="row small ue-sync" role="status">
                      <span className="grow">{sync.running ? L(`מסנכרן ${sync.waiting} שינויים… (${app} ברקע, כדקה)`, `Syncing ${sync.waiting} changes… (${app} in the background, about a minute)`) : sync.waiting > 0 ? L(`${sync.waiting} שינויים מחכים לסנכרון. הם יסונכרנו לבד בעוד רגע, או כשתפתח את הפרויקט ב-${app}.`, `${sync.waiting} changes waiting to sync. They sync by themselves in a moment, or when you open the project in ${app}.`) : sync.lastError}</span>
                      {!sync.running && sync.waiting > 0 && <button type="button" className="ghost small" onClick={() => void api(`${base}/sync`, { method: "POST" }).then(loadSync, (e: Error) => toast(e.message))}>{L("סנכרן עכשיו", "Sync now")}</button>}
                      {!!sync.clashes && <a className="button ghost small" href="#/games?sync=1">{L(`${sync.clashes} התנגשויות: בחר`, `${sync.clashes} clash(es): choose`)}</a>}
                    </div>
                  )}
                  {st.connected && readAt > 0 && (
                    <p className="muted small ue-read-at" title={unity ? L("נבדק כל 5 שניות, ונקרא שוב כשמשהו משתנה ב-Unity", "Checked every 5 seconds, and read again when something changes in Unity") : L("נבדק כל 5 שניות, ונקרא שוב כש-Unreal מקמפל", "Checked every 5 seconds, and read again when Unreal compiles")}>
                      {L("נקרא מהעורך ב-", "Read from the editor at ")}
                      <bdi dir="ltr">{new Date(readAt).toLocaleTimeString()}</bdi>
                    </p>
                  )}
                  {!bubble && (
                    <button type="button" className="ue-ai-fab primary" onClick={() => setBubble(true)} aria-label={L("עריכה עם AI", "Edit with AI")} title={L("עריכה עם AI", "Edit with AI")}>✨</button>
                  )}
                  {bubble && (
                    <div className="ue-bubble" role="dialog" aria-label={L("עריכה עם AI", "Edit with AI")}>
                      <div className="row ue-bubble-head">
                        <strong className="grow" dir="auto">✨ {bp?.graph.name ?? ""}{graph ? ` · ${graph.name}` : ""}</strong>
                        {models.length > 1 && (
                          <Select value={model} onChange={(e) => chooseModel(e.target.value)} aria-label={L("המודל שעושה את השינוי", "The model that makes the change")} title={L("המודל שעושה את השינוי", "The model that makes the change")}>
                            <option value="">{L("מודל הצ'אט הפעיל", "Active chat model")}</option>
                            {models.map((m) => <option key={m.id} value={m.id}>{models.filter((x) => x.name === m.name).length > 1 ? `${m.name} · ${m.id.split("/")[0]}` : m.name}</option>)}
                          </Select>
                        )}
                        <button type="button" className="icon-btn" onClick={() => setBubble(false)} aria-label={L("סגור", "Close")}>✕</button>
                      </div>
                      {!unity && (
                        <div className="row ue-bubble-link">
                          <Select value={linked} onChange={(e) => (e.target.value === "+" ? void createConversation({ kind: "chat" }).then((id) => id && link(id), (er: Error) => toast(er.message)) : link(e.target.value))} aria-label={L("לאן הבקשות הולכות", "Where requests go")} title={L("חיבור לצ'אט רגיל: הבקשות הולכות לצ'אט (עם כל הכלים שלו) ונשמרות ברשימת הצ'אטים", "Connect to a regular chat: requests go to that chat (with all its tools) and are kept in the chat list")}>
                            <option value="">{L("✨ עריכה מהירה (בלי צ'אט)", "✨ Quick edit (no chat)")}</option>
                            {linked && !linkedTitle && <option value={linked}>{L("💬 הצ'אט המחובר", "💬 The connected chat")}</option>}
                            {conversations.slice(0, 15).map((c) => <option key={c.id} value={c.id}>💬 {c.title}</option>)}
                            <option value="+">＋ {L("צ'אט חדש מחובר", "New connected chat")}</option>
                          </Select>
                          {linked && <a className="small" href={`#/c/${linked}`}>{L("פתח", "Open")}</a>}
                        </div>
                      )}
                      <div className="ue-bubble-log" aria-live="polite">
                        {chat.length === 0 && <p className="muted small" dir="auto">{L("כתבו מה לשנות ב-Blueprint שמוצג. השינוי מוחל בעורך כצעד אחד (Ctrl+Z מבטל) ומקומפל; אפשר להמשיך: \"עכשיו גם…\".", "Say what to change in the Blueprint shown. It is applied in the editor as one step (Ctrl+Z undoes it) and compiled; you can follow up: \"now also…\".")}</p>}
                        {chat.map((c, i) => (
                          <div key={i} className={`ue-msg ${c.who}`} dir="auto">
                            {c.lines.map((l, k) => <div key={k}>{l}</div>)}
                            {c.picture && <a href={withToken(`/api/assets/${c.picture}`)} target="_blank" rel="noreferrer"><img className="ue-test-pic" src={withToken(`/api/assets/${c.picture}`)} alt={L("המשחק בסוף הבדיקה", "The game at the end of the test")} /></a>}
                            {c.log && c.log.length > 0 && (
                              <details className="ue-test-log">
                                <summary>{L(`הלוג (${c.log.length} שורות)`, `The log (${c.log.length} lines)`)}</summary>
                                <pre dir="ltr">{c.log.join("\n")}</pre>
                              </details>
                            )}
                            {c.link && <a className="small" href={c.link}>{L("פתח את הצ'אט", "Open the chat")}</a>}
                          </div>
                        ))}
                        {busy && <div className="ue-msg ai muted">{linked && !unity ? L("הצ'אט עובד…", "The chat is working…") : L("המודל עובד…", "Working…")}</div>}
                        {testing && <div className="ue-msg ai muted">{unity ? L("🧪 מריץ את הסצנה ב-Unity ובודק…", "🧪 Playing the scene in Unity and checking…") : L("🧪 מריץ את המשחק ב-Unreal ובודק…", "🧪 Playing the game in Unreal and checking…")}</div>}
                        <div ref={chatEnd} />
                      </div>
                      <form className="row ue-ask" onSubmit={(e) => { e.preventDefault(); void edit(); }}>
                        <input className="grow" dir="auto" autoFocus value={request} onChange={(e) => setRequest(e.target.value)} placeholder={unity ? L("למשל: ב-Start תדפיס Hello ללוג", "e.g. on Start log Hello") : L("למשל: ב-BeginPlay תדפיס Hello", "e.g. on BeginPlay print Hello")} />
                        <button type="button" disabled={!st.connected || testing || busy} onClick={() => void test()} aria-label={L("בדיקה: הטקסט (אם יש) הוא מה שאמור לקרות", "Test: the text (if any) is what should happen")} title={L("בדיקה: הטקסט (אם יש) הוא מה שאמור לקרות", "Test: the text (if any) is what should happen")}>🧪</button>
                        <button type="submit" className="primary" disabled={busy || !request.trim()} aria-label={st.connected || unity ? L("שנה", "Change") : L("שנה כשיתחבר", "Change when it connects")}>{busy ? "…" : "↑"}</button>
                      </form>
                    </div>
                  )}
                </div>
                {(!unity || bp.graph.parent === "Script Graph" || bp.graph.parent === "State Graph") && (
                  <aside className="ue-vars card">
                    <BlueprintVariables unity={unity} base={base} path={path} vars={bp.graph.variables ?? []} blueprints={list?.blueprints ?? []} connected={st.connected && !bp.offline} onGraph={(g) => setBp((was) => (was ? { ...was, graph: g as Blueprint } : was))} />
                  </aside>
                )}
                </div>
                </Fullscreen>
                </div>
                {shownReport.length > 0 && (
                  <ul className="ue-report">
                    {shownReport.map((l, i) => (
                      <li key={i} dir="auto">
                        {l.node ? (
                          <button type="button" className="link-btn" style={{ height: "auto", padding: 0, whiteSpace: "normal" }} onClick={() => { if (l.graph) setGraphName(l.graph); setFlash((f) => ({ id: l.node!, n: (f?.n ?? 0) + 1 })); }} title={L("הצג את הצומת", "Show the node")}>{l.text}</button>
                        ) : l.text}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {queue.length > 0 && (
        <section className="card stack">
          <h2>{L(`ממתין ל-${app}`, `Waiting for ${app}`)} ({queue.length})</h2>
          <p className="muted small">{L("יוחלו לבד כשהפרויקט ייפתח עם הפלאגין.", "Applied by themselves when the project opens with the plugin.")}</p>
          <ul className="ue-queue">
            {queue.map((q) => (
              <li key={q.id} className="row">
                <span className="grow" dir="auto">{q.path.split(".").pop()} · {q.request ?? `${q.ops.length} ${L("פעולות", "operations")}`}</span>
                <span className="muted small">{new Date(q.at).toLocaleString()}</span>
                <button type="button" onClick={() => void api(`${base}/queue/${q.id}`, { method: "DELETE" }).then(loadQueue)}>{L("בטל", "Cancel")}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** The answer of /api/unity/graph/check and /api/unreal/graph/check ("sync on open"). */
interface GraphCheck { editor: boolean; same: boolean; stale?: boolean; savedAt?: string; pending: number; diff?: { added: string[]; removed: string[]; moved: number; rewired: number; values: number; tabs: { added: string[]; removed: string[] } } }

/**
 * What the editor (Unity or Unreal) changed, in a few words for the sync-on-open note.
 *
 * @param c - The check.
 * @param lang - he or en.
 * @returns e.g. "2 nodes added (On Update, If), 1 removed, 3 moved".
 */
function checkWords(c: GraphCheck, lang: "he" | "en"): string {
  const d = c.diff;
  if (!d) return "";
  const he = lang === "he";
  // Each English node name is isolated (FSI … PDI), so a Hebrew sentence does not scramble its brackets and commas.
  const names = (l: string[]) => (l.length ? ` (${l.slice(0, 3).map((t) => `\u2068${t}\u2069`).join(", ")}${l.length > 3 ? "…" : ""})` : "");
  const parts = [
    d.added.length ? (he ? `${d.added.length} צמתים נוספו${names(d.added)}` : `${d.added.length} node(s) added${names(d.added)}`) : "",
    d.removed.length ? (he ? `${d.removed.length} נמחקו${names(d.removed)}` : `${d.removed.length} removed${names(d.removed)}`) : "",
    d.moved ? (he ? `${d.moved} זזו` : `${d.moved} moved`) : "",
    d.rewired ? (he ? `${d.rewired} חוברו אחרת` : `${d.rewired} rewired`) : "",
    d.values ? (he ? `${d.values} ערכים השתנו` : `${d.values} value(s) changed`) : "",
    d.tabs.added.length ? (he ? `${d.tabs.added.length} לשוניות חדשות` : `${d.tabs.added.length} new tab(s)`) : "",
  ].filter(Boolean);
  return parts.join(", ") || (he ? "המשתנים השתנו" : "the variables changed");
}
