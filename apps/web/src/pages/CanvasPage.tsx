import { lazy, Suspense, useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { EmptyState } from "../ui/StateViews";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Summary { id: string; title: string; convId?: string; shapes: number; updatedAt: string }

let editorModule: Promise<typeof import("./CanvasEditor")> | undefined;
const loadCanvasEditor = () => (editorModule ??= import("./CanvasEditor").catch((error: unknown) => {
  editorModule = undefined;
  throw error;
}));
const CanvasEditor = lazy(loadCanvasEditor);
const preloadCanvasEditor = () => void loadCanvasEditor().catch(() => undefined);

/** The Canvas page: every canvas (`#/canvas`), or one open (`#/canvas/<id>`). */
export function CanvasPage({ id }: { id?: string }) {
  if (!id) return <CanvasList />;
  return (
    <Suspense fallback={<div className="page"><p className="muted">{L("טוען…", "Loading…")}</p></div>}>
      <CanvasEditor id={id} />
    </Suspense>
  );
}

/** The list of canvases, newest first, and a new one. */
function CanvasList() {
  const [list, setList] = useState<Summary[] | null>(null);
  const load = () => void api<{ canvases: Summary[] }>("/api/canvases").then((r) => setList(r.canvases), (e: Error) => toast(e.message));
  useEffect(load, []);
  const make = () => void api<{ id: string }>("/api/canvases", { method: "POST", body: { title: L("קנבס חדש", "New canvas") } }).then((d) => (location.hash = `#/canvas/${d.id}`), (e: Error) => toast(e.message));
  return (
    <div className="page stack">
      <div className="row">
        <h1 className="grow">{L("קנבס", "Canvas")}</h1>
        <Button variant="primary" type="button" onClick={make}>{L("קנבס חדש", "New canvas")}</Button>
      </div>
      <p className="muted small">{L("לוח ציור שאתה והמודל עורכים יחד: תרשימים, זרימות, ארכיטקטורה. בכל שיחה, בקש מהמודל לצייר ופתח את הקנבס מהכותרת.", "A board you and the model draw on together: diagrams, flows, architecture. In any chat, ask the model to draw and open the canvas from the header.")}</p>
      {list && list.length === 0 && <EmptyState icon="box" text={L("אין עדיין קנבסים.", "No canvases yet.")} />}
      <ul className="stack canvas-list">
        {list?.map((c) => (
          <Card as="li" variant="card" key={c.id} className="row" onMouseEnter={preloadCanvasEditor} onFocus={preloadCanvasEditor} onTouchStart={preloadCanvasEditor}>
            <a className="grow" href={`#/canvas/${c.id}`} dir="auto">{c.title}</a>
            <span className="muted small">{L(`${c.shapes} צורות`, `${c.shapes} shapes`)}{c.convId ? ` · ${L("משיחה", "from a chat")}` : ""}</span>
            <Button type="button" className="ghost small" onClick={() => void api(`/api/canvases/${c.id}`, { method: "DELETE" }).then(load, (e: Error) => toast(e.message))} aria-label={L(`מחיקת ${c.title}`, `Delete ${c.title}`)}>✕</Button>
          </Card>
        ))}
      </ul>
    </div>
  );
}
