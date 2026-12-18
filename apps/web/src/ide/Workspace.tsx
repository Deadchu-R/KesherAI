/**
 * The IDE panel beside a code chat: the project's files, the changes the agent made (with diffs), and a
 * terminal in the project folder. On a phone it opens on demand at half the screen.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent } from "@kesher/shared";
import { api, withToken } from "../api";
import { getLocale, he$, t } from "../i18n";
import { EditorPane } from "./Editor";
import { FilePreview, PREVIEW_FIRST, PREVIEW_OR_TEXT } from "../chat/Attachments";
import { TerminalPane } from "./Terminal";
import { useSessionEnv } from "../CodeEnvironment";
import { GitPanel } from "./GitPanel";
import { AgentCliBar } from "./AgentCliBar";
import { Segmented } from "../ui/Segmented";
import { desktop, toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface FileItem { path: string; size: number }
interface Node { name: string; path: string; children?: Map<string, Node> }

function buildTree(files: FileItem[]): Node {
  const root: Node = { name: "", path: "", children: new Map() };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      if (!node.children!.has(part)) node.children!.set(part, { name: part, path, ...(i < parts.length - 1 ? { children: new Map() } : {}) });
      node = node.children!.get(part)!;
    });
  }
  return root;
}

function Tree({ node, depth, open, toggle, onOpen, current }: { node: Node; depth: number; open: Set<string>; toggle: (p: string) => void; onOpen: (p: string) => void; current: string }) {
  const kids = [...(node.children?.values() ?? [])].sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name));
  return (
    <>
      {kids.map((k) =>
        k.children ? (
          <div key={k.path}>
            <button type="button" className="tree-row" style={{ paddingInlineStart: 8 + depth * 14 }} aria-expanded={open.has(k.path)} onClick={() => toggle(k.path)}>
              <span className={`chev ${open.has(k.path) ? "down" : ""}`} aria-hidden /> {k.name}
            </button>
            {open.has(k.path) && <Tree node={k} depth={depth + 1} open={open} toggle={toggle} onOpen={onOpen} current={current} />}
          </div>
        ) : (
          <button key={k.path} type="button" className={`tree-row file ${current === k.path ? "on" : ""}`} style={{ paddingInlineStart: 22 + depth * 14 }} onClick={() => onOpen(k.path)}>
            {k.name}
          </button>
        ),
      )}
    </>
  );
}

/**
 * The IDE side of a conversation: the folder's files with an editor, the
 * changes the agent made (and git's view of them), and a terminal.
 *
 * @param props.convId - Conversation id.
 * @param props.events - The conversation's events, for the Changes tab.
 * @param props.refresh - Changes whenever a tool finished.
 * @param props.onFixInChat - Puts text into the chat's message box (a failed git step).
 */
export function Workspace({ convId, events, refresh, onFixInChat }: { convId: string; events: AgentEvent[]; refresh: number; onFixInChat?: (text: string) => void }) {
  const [tab, setTab] = useState<"files" | "changes" | "terminal">("files");
  const [files, setFiles] = useState<FileItem[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState("");
  /** CSV, TSV and HTML: shown as a table or page, or as text to edit. */
  const [asText, setAsText] = useState(false);
  // Keep the terminal alive while other tabs are shown.
  const [terminalStarted, setTerminalStarted] = useState(false);
  // A fresh terminal (n) that may start a known command (Antigravity CLI, or its install).
  const [termRun, setTermRun] = useState<{ run?: string; n: number }>({ n: 0 });
  const env = useSessionEnv(convId);
  // Follow the agent (like Cursor and Zed): the file it writes opens in the editor as it works. On by default; her own
  // choice is remembered on this device.
  const [follow, setFollow] = useState(() => {
    try {
      return localStorage.getItem("kesher-follow-agent") !== "0";
    } catch {
      return true;
    }
  });
  const lastSeen = useRef(events.at(-1)?.seq ?? 0);
  useEffect(() => {
    const fresh = events.filter((e) => (e.seq ?? 0) > lastSeen.current);
    if (!fresh.length) return;
    lastSeen.current = fresh.at(-1)!.seq ?? lastSeen.current;
    if (!follow || tab !== "files") return;
    const wrote = [...fresh].reverse().find((e): e is Extract<AgentEvent, { type: "tool_call" }> => e.type === "tool_call" && /^(write_file|edit_file|multi_edit|apply_patch|create_file)$/.test(e.name));
    const given = typeof wrote?.input?.path === "string" ? wrote.input.path.replace(/\\/g, "/") : "";
    if (!given) return;
    const hit = files.find((f) => given === f.path || given.endsWith(`/${f.path}`))?.path ?? (given.includes(":") || given.startsWith("/") ? "" : given);
    if (!hit) return;
    setCurrent(hit);
    // Its folders open in the tree.
    setOpen((o) => {
      const n = new Set(o);
      const parts = hit.split("/");
      for (let i = 1; i < parts.length; i++) n.add(parts.slice(0, i).join("/"));
      return n;
    });
  }, [events.length]);

  useEffect(() => {
    void api<{ files: FileItem[] }>(`/api/conversations/${convId}/files`).then((d) => setFiles(d.files)).catch(() => undefined);
  }, [convId, refresh]);
  useEffect(() => {
    if (tab === "terminal") setTerminalStarted(true);
  }, [tab]);

  const tree = useMemo(() => buildTree(files), [files]);
  const changes = events.filter((e): e is Extract<AgentEvent, { type: "tool_result" }> => e.type === "tool_result" && !!e.diff);
  const toggle = (p: string) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(p)) n.delete(p);
    else n.add(p);
    return n;
  });

  return (
    <aside className="workspace" aria-label={t("workspace")}>
      <nav className="tabs ws-tabs" role="tablist">
        {(["files", "changes", "terminal"] as const).map((x) => (
          <button key={x} type="button" role="tab" aria-selected={tab === x} className={tab === x ? "on" : ""} onClick={() => setTab(x)}>
            {t(`ws-${x}`)}
            {x === "changes" && changes.length > 0 && <span className="tab-count">{changes.length}</span>}
          </button>
        ))}
        <button type="button" className={`ghost small ws-follow${follow ? " on" : ""}`} aria-pressed={follow} title={L("הקובץ שהסוכן כותב נפתח בעורך", "The file the agent writes opens in the editor")} onClick={() => { const v = !follow; setFollow(v); try { localStorage.setItem("kesher-follow-agent", v ? "1" : "0"); } catch { /* this visit only */ } }}>👁 {L("עקוב", "Follow")}</button>
      </nav>

      {tab === "files" && (
        <div className="ws-files">
          <div className="tree" dir="ltr">
            {files.length === 0 ? <p className="muted small">{t("noFiles")}</p> : <Tree node={tree} depth={0} open={open} toggle={toggle} onOpen={setCurrent} current={current} />}
          </div>
          <div className="ws-editor">
            {current ? (
              <>
                {PREVIEW_OR_TEXT.test(current) && (
                  <Segmented className="ws-view" aria-label={L("תצוגה", "View")} value={asText ? "text" : "preview"} onChange={(id) => setAsText(id === "text")}
                    options={[{ id: "preview", label: L("תצוגה", "Preview") }, { id: "text", label: L("טקסט", "Text") }]} />
                )}
                {PREVIEW_FIRST.test(current) || (PREVIEW_OR_TEXT.test(current) && !asText)
                  ? <FilePreview convId={convId} path={current} reloadKey={refresh} />
                  : <EditorPane convId={convId} path={current} reloadKey={refresh} />}
                <a className="muted small ws-download" href={withToken(`/api/conversations/${convId}/files/download?path=${encodeURIComponent(current)}`)} download>{t("download")}</a>
              </>
            ) : (
              <p className="muted ws-empty">{t("pickFile")}</p>
            )}
          </div>
        </div>
      )}

      {tab === "changes" && (
        <div className="ws-changes">
          <GitPanel convId={convId} refresh={refresh} {...(onFixInChat ? { onFixInChat } : {})} />
          {changes.length > 0 && <strong className="small muted">{t("ws-agentEdits")}</strong>}
          {changes.map((c) => (
            <details key={c.seq} open={changes.length < 4}>
              <summary className="mono" dir="ltr">{c.diff!.split("\n")[0]?.replace(/^---\s+(a\/)?/, "")}</summary>
              <pre className="code diff" dir="ltr">
                {c.diff!.split("\n").map((l, i) => (
                  <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : l.startsWith("@@") ? "hunk" : ""}>
                    {l}
                    {"\n"}
                  </span>
                ))}
              </pre>
            </details>
          ))}
        </div>
      )}

      {terminalStarted && (
        <div className="ws-terminal" hidden={tab !== "terminal"}>
          <AgentCliBar convId={convId} onRun={(r) => setTermRun({ run: r, n: termRun.n + 1 })} />
          {/* kesher-code: the same session in its own window, in its own Git worktree with undo points (desktop app). */}
          {desktop()?.openCodeApp && (
            <div className="row ws-actions small">
              <button type="button" onClick={() => void desktop()?.openCodeApp?.(convId).then((r) => r.error && toast(r.error))}>⧉ {L("kesher-code בחלון נפרד", "kesher-code in its own window")}</button>
            </div>
          )}
          {/* The folder's environment actions (Dev server, Tests): each starts in a fresh terminal. */}
          {(env?.actions.length ?? 0) > 0 && (
            <div className="row ws-actions small">
              {env!.actions.map((name, i) => (
                <button key={i} type="button" onClick={() => setTermRun({ run: `action:${i}`, n: termRun.n + 1 })}>▶ {name}</button>
              ))}
            </div>
          )}
          <TerminalPane key={termRun.n} convId={convId} {...(termRun.run ? { run: termRun.run } : {})} />
        </div>
      )}
    </aside>
  );
}
