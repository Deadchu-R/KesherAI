import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw, convertToExcalidrawElements, exportToBlob, exportToSvg, serializeAsJSON } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { api, withToken } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Menu, MenuItem } from "../ui/Menu";
import { mergeElements, sceneKey, type Versioned } from "../canvas-merge";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Doc {
  id: string;
  title: string;
  convId?: string;
  elements: Array<Versioned & Record<string, unknown>>;
  pending: Array<{ id: string } & Record<string, unknown>>;
  rev: number;
}
type El = Versioned & Record<string, unknown>;

/** Whether the interface is dark now (from the page's own background). */
function dark(): boolean {
  const m = /(\d+)\D+(\d+)\D+(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
  return !m || Number(m[1]) + Number(m[2]) + Number(m[3]) < 3 * 128;
}

/** The model's skeletons as Excalidraw elements (our ids kept, so arrows stay bound to the right shapes). */
function draw(pending: Doc["pending"]): El[] {
  if (!pending.length) return [];
  return convertToExcalidrawElements(pending as never, { regenerateIds: false }) as unknown as El[];
}

/** Saves a blob as a file. */
function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * One canvas: Excalidraw with the saved elements, the model's additions drawn as they come (a live stream), and the
 * user's own drawing saved a moment after it stops. When both changed, each element keeps its newer version.
 */
export default function CanvasEditor({ id }: { id: string }) {
  const [doc, setDoc] = useState<Doc | null>(null);
  const [initial, setInitial] = useState<El[] | null>(null);
  const [error, setError] = useState("");
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const rev = useRef(0);
  const savedKey = useRef("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saving = useRef(false);

  /** Saves the scene (with the model's skeletons just drawn); on a conflict, merges the server's and tries again. */
  const save = useCallback(async (elements: readonly El[], drawn: string[] = [], tries = 2): Promise<void> => {
    saving.current = true;
    try {
      const d = await api<Doc>(`/api/canvases/${id}`, { method: "PUT", body: { elements, rev: rev.current, drawn } });
      rev.current = d.rev;
      savedKey.current = sceneKey(elements);
    } catch (e) {
      if (tries > 0 && /changed/.test((e as Error).message)) {
        const remote = await api<Doc>(`/api/canvases/${id}`);
        rev.current = remote.rev;
        const merged = mergeElements(elements, [...remote.elements, ...draw(remote.pending)]);
        apiRef.current?.updateScene({ elements: merged as never });
        await save(merged, [...drawn, ...remote.pending.map((p) => p.id)], tries - 1);
      } else toast((e as Error).message);
    } finally {
      saving.current = false;
    }
  }, [id]);

  // Open: the saved elements plus the model's additions, drawn now and saved.
  useEffect(() => {
    let gone = false;
    api<Doc>(`/api/canvases/${id}`).then(
      (d) => {
        if (gone) return;
        rev.current = d.rev;
        const els = [...d.elements, ...draw(d.pending)];
        setDoc(d);
        setInitial(els);
        savedKey.current = sceneKey(d.elements);
        if (d.pending.length) void save(els, d.pending.map((p) => p.id));
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      gone = true;
    };
  }, [id, save]);

  // Live: when the model changes the canvas, merge its version in.
  useEffect(() => {
    if (!initial) return;
    const es = new EventSource(withToken(`/api/canvases/${id}/events`));
    es.onmessage = (m) => {
      const r = JSON.parse(m.data as string) as { rev?: number };
      if (typeof r.rev !== "number" || r.rev <= rev.current || saving.current) return;
      if (r.rev < 0) return void (location.hash = "#/canvas");
      void api<Doc>(`/api/canvases/${id}`).then((remote) => {
        const x = apiRef.current;
        if (!x || remote.rev <= rev.current) return;
        rev.current = remote.rev;
        const drawn = draw(remote.pending);
        const merged = mergeElements(x.getSceneElementsIncludingDeleted() as unknown as El[], [...remote.elements, ...drawn]);
        x.updateScene({ elements: merged as never });
        if (remote.pending.length) void save(merged, remote.pending.map((p) => p.id));
      });
    };
    return () => es.close();
  }, [id, initial, save]);

  const onChange = (elements: readonly unknown[]) => {
    const els = elements as readonly El[];
    if (sceneKey(els) === savedKey.current) return;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void save(els), 1200);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  const exportAs = async (kind: "png" | "svg" | "excalidraw") => {
    const x = apiRef.current;
    if (!x || !doc) return;
    const elements = x.getSceneElements();
    const appState = x.getAppState();
    const files = x.getFiles();
    const name = doc.title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "canvas";
    if (kind === "png") saveFile(await exportToBlob({ elements, appState, files, mimeType: "image/png" }), `${name}.png`);
    else if (kind === "svg") saveFile(new Blob([(await exportToSvg({ elements, appState, files })).outerHTML], { type: "image/svg+xml" }), `${name}.svg`);
    else saveFile(new Blob([serializeAsJSON(elements, appState, files, "local")], { type: "application/json" }), `${name}.excalidraw`);
  };

  const rename = () => {
    if (!doc) return;
    const title = prompt(L("שם הקנבס", "Canvas name"), doc.title)?.trim();
    if (title) void api<Doc>(`/api/canvases/${id}`, { method: "PUT", body: { title } }).then((d) => setDoc({ ...doc, title: d.title }), (e: Error) => toast(e.message));
  };

  if (error) return <div className="page"><p className="error">{error}</p><a href="#/canvas">{L("לכל הקנבסים", "All canvases")}</a></div>;
  if (!doc || !initial) return <div className="page"><p className="muted">{L("טוען…", "Loading…")}</p></div>;
  return (
    <div className="canvas-page">
      <div className="row canvas-head">
        {doc.convId ? <a href={`#/c/${doc.convId}`} className="chip text-chip">{L("→ לשיחה", "← Chat")}</a> : <a href="#/canvas" className="chip text-chip">{L("→ קנבסים", "← Canvases")}</a>}
        <Button variant="quiet" className="grow canvas-title" dir="auto" onClick={rename} title={L("שינוי שם", "Rename")}>{doc.title}</Button>
        <Menu trigger={L("ייצוא", "Export")} triggerClassName="chip text-chip" popClassName="bar-pop" aria-label={L("ייצוא", "Export")}>
          <MenuItem onSelect={() => void exportAs("png")}>PNG</MenuItem>
          <MenuItem onSelect={() => void exportAs("svg")}>SVG</MenuItem>
          <MenuItem onSelect={() => void exportAs("excalidraw")}>{L("קובץ Excalidraw", "Excalidraw file")}</MenuItem>
        </Menu>
      </div>
      <div className="canvas-board" dir="ltr">
        <Excalidraw
          excalidrawAPI={(x) => {
            const first = !apiRef.current;
            apiRef.current = x;
            // Open with the whole drawing in view (on a phone, the default 100% shows only the first shape).
            if (first && initial.length) setTimeout(() => x.scrollToContent(undefined, { fitToContent: true, animate: false }), 50);
          }}
          initialData={{ elements: initial as never, appState: { theme: dark() ? "dark" : "light" }, scrollToContent: true }}
          onChange={onChange}
          langCode={getLocale() === "he" ? "he-IL" : "en"}
          UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false } }}
        />
      </div>
    </div>
  );
}
