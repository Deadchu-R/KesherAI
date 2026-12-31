import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type LazyExoticComponent, type PointerEvent as ReactPointerEvent } from "react";
import { isEditShortcut, type TextSpan } from "@kesher/shared";
import { CodeView } from "./ide/CodeView";
import { findSurface, type SurfaceItem, type SurfacePanelProps } from "./surfaces";
import type { CanvasItem } from "./chat/canvas-items";
import { getLocale, he$ } from "./i18n";
import { noteShown, timedLoader } from "./surface-timing";
import { Segmented } from "./ui/Segmented";
import { Select } from "./ui/Select";
import { Button } from "./ui/Button";
import { IconButton } from "./ui/IconButton";

import { closePanel, framed } from "./ArtifactPanel";
import "./artifact-panel.css";

const DesignBoard = lazy(() => import("./DesignBoard").then((m) => ({ default: m.DesignBoard })));
// A surface's panel (documents, sheets, decks, editors…; surfaces.ts), loaded the first time that surface opens.
const panels = new Map<string, LazyExoticComponent<ComponentType<SurfacePanelProps>>>();
function surfacePanel(id: string): { Panel: LazyExoticComponent<ComponentType<SurfacePanelProps>>; className: string } | undefined {
  const s = findSurface(id);
  if (!s) return undefined;
  if (!panels.has(id)) panels.set(id, lazy(timedLoader(id, s.panel)));
  return { Panel: panels.get(id)!, className: s.panelClass ?? "" };
}
// Pictures, PBR map sets and code diffs (CanvasPanel.tsx, design ChatCanvas), loaded when first opened.
const CanvasPanel = lazy(() => import("./CanvasPanel").then((m) => ({ default: m.CanvasPanel })));
// "Edit with AI" on a selection in the code (SpanEdit.tsx), loaded when first used.
const SpanEdit = lazy(() => import("./SpanEdit").then((m) => ({ default: m.SpanEdit })));

/** Renders nothing; mounts together with a surface's panel (same Suspense), so its time to open is noted then (surface-timing.ts). */
function ShownMark({ id }: { id: string }) {
  useEffect(() => {
    noteShown(id);
  }, [id]);
  return null;
}

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Artifacts (design ArtifactPanel, like Claude's): a page the model wrote in a ```html block opens live in a panel
 * beside the chat, with preview and code, its versions in this chat, reload, full screen and download. Selecting part
 * of the code shows "Edit with AI" (SpanEdit.tsx): the model rewrites only that part, and the accepted change becomes
 * the panel's newest version (kept while the panel is open, like the other versions it lists).
 *
 * It runs in a sandboxed frame with no same-origin access (it cannot reach KesherAI, its files or the app key) and a
 * content policy that blocks the network: scripts and styles inside the page only, pictures from data: and blob:.
 *
 * The same panel shows a document, sheet or slide deck a tool wrote (DocPanel.tsx, design DocPanel). On a wide
 * screen it sits beside the chat and its edge drags to resize it; under 1100 px it is a full-screen sheet with
 * "Back to chat".
 */

const WIDTH_KEY = "kesher.artifactWidth";

/** Sets the panel's width (a wide screen only), kept for next time; the chat beside it moves over with it. */
function setWidth(px: number | null): void {
  const root = document.documentElement.style;
  if (px === null) root.removeProperty("--artifact-w");
  else root.setProperty("--artifact-w", `${Math.round(px)}px`);
}

/** The panel's edge: dragging it resizes the panel (between 320 px and 85% of the window); a double click resets. */
function ResizeEdge() {
  useEffect(() => {
    const saved = Number(localStorage.getItem(WIDTH_KEY));
    if (saved > 0) setWidth(Math.min(saved, innerWidth * 0.85));
  }, []);
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const edge = e.currentTarget;
    edge.setPointerCapture(e.pointerId);
    // The panel sits at the inline end: on the right in English, on the left in Hebrew.
    const rtl = getComputedStyle(edge).direction === "rtl";
    let w = 0;
    const move = (ev: PointerEvent) => {
      w = Math.max(320, Math.min(innerWidth * 0.85, (rtl ? ev.clientX : innerWidth - ev.clientX) - 8));
      setWidth(w);
    };
    const end = () => {
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("pointerup", end);
      edge.removeEventListener("pointercancel", end);
      if (w) localStorage.setItem(WIDTH_KEY, String(Math.round(w)));
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("pointerup", end);
    edge.addEventListener("pointercancel", end);
  };
  const reset = () => {
    localStorage.removeItem(WIDTH_KEY);
    setWidth(null);
  };
  return <div className="artifact-resize" role="separator" aria-orientation="vertical" aria-label={L("גרירה לשינוי הרוחב", "Drag to resize")} onPointerDown={start} onDoubleClick={reset} />;
}

interface ArtifactPanelProps {
  item: SurfaceItem | null;
  media: CanvasItem | null;
  versions: string[];
  current: number;
  accepted: { at: number; from: number } | null;
  selectVersion: (index: number) => void;
  acceptVersion: (code: string) => void;
}

/** Renders the active chat artifact, canvas or surface. */
export function ArtifactPanelView({ item, media, versions, current, accepted, selectVersion, acceptVersion }: ArtifactPanelProps) {
  const [tab, setTab] = useState<"preview" | "code" | "canvas">("preview");
  const [full, setFull] = useState(false);
  const [reload, setReload] = useState(0);
  if (media) {
    return (
      <aside className={`artifact-panel canvas-panel${full ? " full" : ""}`} aria-label={L("קנבס צד", "Side canvas")}>
        <ResizeEdge />
        <Suspense fallback={<p className="muted small">…</p>}><CanvasPanel item={media} full={full} onFull={() => setFull((f) => !f)} onClose={() => { setFull(false); closePanel(); }} /></Suspense>
      </aside>
    );
  }
  const surface = item ? surfacePanel(item.surface) : undefined;
  if (item && surface) {
    const { Panel, className } = surface;
    return (
      <aside className={`artifact-panel ${className}${full ? " full" : ""}`} aria-label={item.title || L("פריט מהצ'אט", "An item from the chat")}>
        <ResizeEdge />
        <Suspense fallback={<p className="muted small">…</p>}><Panel key={`${item.surface}:${item.id}`} item={item} full={full} onFull={() => setFull((f) => !f)} /><ShownMark id={item.surface} /></Suspense>
      </aside>
    );
  }
  if (current < 0 || !versions[current]) return null;
  const code = versions[current]!;
  const title = /<title>([^<]{1,80})<\/title>/i.exec(code)?.[1]?.trim() || L("דף מהצ'אט", "A page from the chat");
  const close = () => {
    setFull(false);
    closePanel();
  };
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([code], { type: "text/html" }));
    a.download = `${title.replace(/[\\/:*?"<>|]+/g, "").slice(0, 60) || "page"}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <aside className={`artifact-panel${full ? " full" : ""}`} aria-label={title}>
      <ResizeEdge />
      <div className="artifact-bar">
        <Button variant="quiet" className="artifact-back" onClick={close}>‹ {L("חזרה לצ'אט", "Back to chat")}</Button>
        <strong className="grow" dir="auto">{title}</strong>
        {versions.length > 1 && (
          <Select className="ksel-field" value={current} onChange={(e) => selectVersion(Number(e.target.value))} aria-label={L("גרסה", "Version")}>
            {versions.map((_, i) => <option key={i} value={i}>{L(`גרסה ${i + 1}`, `Version ${i + 1}`)}</option>)}
          </Select>
        )}
        <Segmented className="inline" repick aria-label={L("מה להציג", "What to show")} value={tab}
          onChange={(id) => { setTab(id); if (id === "canvas") setFull(true); }}
          options={[{ id: "preview", label: L("תצוגה", "Preview") }, { id: "code", label: L("קוד", "Code") }, { id: "canvas", label: `🎨 ${L("קנבס", "Canvas")}` }]} />
        <IconButton title={L("טען מחדש", "Reload")} aria-label={L("טען מחדש", "Reload")} onClick={() => setReload((n) => n + 1)}>↻</IconButton>
        <IconButton title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} onClick={() => setFull((f) => !f)}>⛶</IconButton>
        <IconButton title={L("הורד HTML", "Download HTML")} aria-label={L("הורד HTML", "Download HTML")} onClick={download}>⬇</IconButton>
        <IconButton className="artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={close}>✕</IconButton>
      </div>
      {tab === "canvas" ? (
        <Suspense fallback={<p className="muted small">…</p>}><DesignBoard screens={versions} onPick={selectVersion} /></Suspense>
      ) : tab === "preview" ? (
        <iframe key={`${current}-${reload}`} className="artifact-frame" title={title} sandbox="allow-scripts allow-forms allow-modals" srcDoc={framed(code)} />
      ) : (
        <CodeTab key={accepted && current === accepted.at ? accepted.from : current} code={code} title={title} accept={acceptVersion} />
      )}
      <p className="muted small artifact-note">{L("רץ בתיבה סגורה: בלי גישה לקבצים, לחשבונות או לרשת.", "Runs in a closed box: no access to files, accounts or the network.")}</p>
    </aside>
  );
}

/**
 * The Code tab: the page's code, and "Edit with AI" on a selection in it. On the computer a mouse up shows the bubble,
 * on the phone the selection handles do (selectionchange). An accepted change is added as the newest version.
 */
function CodeTab({ code, title, accept }: { code: string; title: string; accept: (code: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<TextSpan | null>(null);
  const pick = () => {
    const s = getSelection();
    const el = box.current?.querySelector("code");
    if (!s || s.isCollapsed || !el || !s.rangeCount) return;
    const r = s.getRangeAt(0);
    if (!el.contains(r.startContainer) || !el.contains(r.endContainer)) return;
    void import("./SpanEdit").then(({ textOffset }) => {
      const start = textOffset(el, r.startContainer, r.startOffset);
      const end = textOffset(el, r.endContainer, r.endOffset);
      if (end > start && code.slice(start, end).trim()) setSpan({ start, end });
    });
  };
  useEffect(() => {
    const onChange = () => {
      if (matchMedia("(pointer: coarse)").matches) pick();
    };
    document.addEventListener("selectionchange", onChange);
    return () => document.removeEventListener("selectionchange", onChange);
  });
  // Ctrl/Cmd+K on a selection in the code opens "Edit this" (the bubble mounts, then opens its box at once).
  const [askAt, setAskAt] = useState(0);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const a = getSelection()?.anchorNode;
      if (!isEditShortcut(e) || !a || !box.current?.contains(a)) return;
      e.preventDefault();
      pick();
      setAskAt(Date.now());
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  return (
    <>
      <div className="artifact-code" ref={box} onMouseUp={pick} onTouchEnd={pick}><CodeView code={code} language="html" /></div>
      {span && (
        <Suspense fallback={null}>
          <SpanEdit key={`${span.start}-${span.end}`} source={code} span={span} kind="code" language="html" title={title} askAt={askAt} onAccept={accept} onClose={() => { setSpan(null); getSelection()?.removeAllRanges(); }} />
        </Suspense>
      )}
    </>
  );
}
