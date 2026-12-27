import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type PointerEvent as RPointerEvent } from "react";
import { L } from "./travel-ui";
import {
  NOT_SAME_KEY, PINS_KEY, cleanTags, distanceM, filterPins, findDuplicates, fitView, fromWorld, mergePins, pairKey, parseLatLon, parsePins, tagCounts, tilesInView, toWorld,
  type MapView, type PinFilter, type PinStatus, type PlacePin,
} from "./place-map";
import { blobReader, decodeMvt, openPmtiles, type PmArchive, type VtLayer } from "./pmtiles-lite";
import { Segmented } from "./ui/Segmented";
import "./place-map.css";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { IconButton } from "./ui/IconButton";

/** The view before any pin or map file: Israel. */
const HOME: MapView = { lon: 34.9, lat: 31.6, zoom: 7 };
/** The map box's height, px. */
const HEIGHT = 360;

/** The IndexedDB that keeps the regional map file on this device (it can be hundreds of MB: not localStorage). */
function mapDb(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const r = indexedDB.open("kesher-place-map", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("files");
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

/** Read (`blob` undefined) or keep the regional file. */
async function mapFile(blob?: Blob): Promise<Blob | undefined> {
  const db = await mapDb();
  return new Promise((res, rej) => {
    const tx = db.transaction("files", blob ? "readwrite" : "readonly");
    const st = tx.objectStore("files");
    const r = blob ? st.put(blob, "region") : st.get("region");
    r.onsuccess = () => res(blob ? blob : (r.result as Blob | undefined));
    r.onerror = () => rej(r.error);
  });
}

/** Fill and line colors by layer name (Protomaps and OpenMapTiles names). */
function layerStyle(name: string): { fill?: string; line?: string; width: number; order: number } | null {
  const n = name.toLowerCase();
  if (n === "earth") return { fill: "#f3f1ea", width: 0, order: 0 };
  if (/landuse|landcover|park|natural/.test(n)) return { fill: "#dfeccf", width: 0, order: 1 };
  if (/water/.test(n)) return { fill: "#b5d4ee", line: "#9cc3e6", width: 1, order: 2 };
  if (/building/.test(n)) return { fill: "#e2ddd3", width: 0, order: 3 };
  if (/boundar/.test(n)) return { line: "#a99bbf", width: 1, order: 4 };
  if (/road|transport/.test(n)) return { line: "#ffffff", width: 1.6, order: 5 };
  return null;
}

/** Draw one tile's layers on the canvas at `left, top` scaled to `size`; labels of places are gathered for later. */
function drawTile(ctx: CanvasRenderingContext2D, layers: VtLayer[], left: number, top: number, size: number, labels: Array<[string, number, number]>): void {
  const styled = layers.map((l) => [l, layerStyle(l.name)] as const).sort((a, b) => (a[1]?.order ?? 9) - (b[1]?.order ?? 9));
  for (const [l, s] of styled) {
    const k = size / l.extent;
    if (/place/.test(l.name.toLowerCase())) {
      for (const f of l.features) if (f.type === 1 && typeof f.props.name === "string" && f.parts[0]?.[0]) labels.push([f.props.name, left + f.parts[0][0][0] * k, top + f.parts[0][0][1] * k]);
      continue;
    }
    if (!s) continue;
    for (const f of l.features) {
      if (f.type === 1) continue;
      ctx.beginPath();
      for (const part of f.parts) part.forEach(([x, y], i) => (i ? ctx.lineTo(left + x * k, top + y * k) : ctx.moveTo(left + x * k, top + y * k)));
      if (f.type === 3 && s.fill) { ctx.fillStyle = s.fill; ctx.fill("evenodd"); }
      if (s.line && s.width) { ctx.strokeStyle = s.line; ctx.lineWidth = s.width; ctx.stroke(); }
    }
  }
}

/** Make a pin id. */
const newId = () => `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** One pin's card: status, tags, why it was saved, where it came from, remove. */
function PinCard({ pin, onChange, onRemove }: { pin: PlacePin; onChange: (p: PlacePin) => void; onRemove: () => void }) {
  const [tags, setTags] = useState(pin.tags.join(", "));
  const [why, setWhy] = useState(pin.why ?? "");
  useEffect(() => { setTags(pin.tags.join(", ")); setWhy(pin.why ?? ""); }, [pin]);
  const save = () => onChange({ ...pin, tags: cleanTags(tags.split(",")), ...(why.trim() ? { why: why.trim() } : { why: undefined }) });
  return (
    <Card variant="bare" className="pm-card">
      <div className="fl-row">
        <b className="fl-grow"><bdi dir="auto">{pin.name}</bdi></b>
        <Segmented kind="pressed" className="inline" repick aria-label={L("מצב", "Status")} value={pin.status} onChange={(status) => onChange({ ...pin, status })}
          options={(["to-try", "tried"] as const).map((s) => ({ id: s, label: s === "to-try" ? L("לנסות", "To try") : L("ניסיתי", "Tried") }))} />
      </div>
      <label className="travel-field">{L("תגיות (בפסיקים)", "Tags (comma separated)")}<input dir="auto" value={tags} onChange={(e) => setTags(e.target.value)} onBlur={save} /></label>
      <label className="travel-field">{L("למה שמרתי", "Why I saved it")}<textarea dir="auto" rows={2} value={why} onChange={(e) => setWhy(e.target.value)} onBlur={save} /></label>
      {!!pin.sources?.length && <ul className="small pm-sources">{pin.sources.map((s) => <li key={s}><a href={s} target="_blank" rel="noreferrer"><bdi>{s}</bdi></a></li>)}</ul>}
      <div className="fl-row small muted">
        <span className="fl-grow"><bdi>{pin.lat.toFixed(5)}, {pin.lon.toFixed(5)}</bdi></span>
        <Button type="button" className="ghost" onClick={onRemove}>{L("מחק", "Remove")}</Button>
      </div>
    </Card>
  );
}

/** Review of pins that look like one place: choose which stays, merge, or say they are not the same. */
function MergeReview({ pins, groups, onMerge, onNotSame }: { pins: PlacePin[]; groups: string[][]; onMerge: (ids: string[], keep: string) => void; onNotSame: (ids: string[]) => void }) {
  const [keep, setKeep] = useState<Record<string, string>>({});
  if (!groups.length) return null;
  const byId = new Map(pins.map((p) => [p.id, p]));
  return (
    <section className="pm-merge">
      <h3>{L(`אולי כפולים (${groups.length})`, `Maybe duplicates (${groups.length})`)}</h3>
      {groups.map((g) => {
        const lead = g[0] ?? "", k = g.join(","), chosen = keep[k] ?? lead, first = byId.get(lead)!;
        return (
          <Card variant="bare" key={k} className="pm-card">
            {g.map((id) => {
              const p = byId.get(id)!;
              return (
                <label key={id} className="pm-merge-row">
                  <input type="radio" name={`keep-${k}`} checked={chosen === id} onChange={() => setKeep({ ...keep, [k]: id })} />
                  <span><b><bdi dir="auto">{p.name}</bdi></b>{id !== lead && <span className="muted small"> · {Math.round(distanceM(first, p))} {L("מ'", "m")}</span>}
                    {!!p.tags.length && <span className="muted small"> · <bdi dir="auto">{p.tags.map((t) => `#${t}`).join(" ")}</bdi></span>}
                    {p.why && <span className="small"> · <bdi dir="auto">{p.why}</bdi></span>}</span>
                </label>
              );
            })}
            <div className="fl-row">
              <Button variant="primary" type="button" onClick={() => onMerge(g, chosen)}>{L("אחד לסיכה אחת", "Merge into one pin")}</Button>
              <Button type="button" className="ghost" onClick={() => onNotSame(g)}>{L("לא אותו מקום", "Not the same place")}</Button>
            </div>
          </Card>
        );
      })}
      <p className="small muted">{L("האיחוד שומר את השם והמיקום של הסיכה שבחרת, ומצרף את התגיות, ההערות והקישורים של כולן.", "Merging keeps the chosen pin's name and place and joins the tags, notes and links of all of them.")}</p>
    </section>
  );
}

/**
 * The personal place map (Travel page › Map): saved places as pins over a regional vector map kept on this device
 * (a PMTiles file, read by pmtiles-lite.ts, so it works with no connection), filtered by tags and to-try/tried, each
 * with why it was saved, and a review that merges pins found twice (the same place from a Reel and a post). Pins are
 * kept in this browser (localStorage); nothing here needs the chat or the network.
 */
export function PlaceMap() {
  const [pins, setPins] = useState<PlacePin[]>(() => parsePins(localStorage.getItem(PINS_KEY)));
  const [notSame, setNotSame] = useState<Set<string>>(() => { try { return new Set(JSON.parse(localStorage.getItem(NOT_SAME_KEY) ?? "[]") as string[]); } catch { return new Set(); } });
  const [filter, setFilter] = useState<PinFilter>({ tags: [], status: "all", text: "" });
  const [sel, setSel] = useState<string | null>(null);
  const [archive, setArchive] = useState<PmArchive | null>(null);
  const [mapErr, setMapErr] = useState("");
  const [width, setWidth] = useState(600);
  const [view, setView] = useState<MapView>(() => fitView(pins, 600, HEIGHT, HOME));
  const [form, setForm] = useState({ name: "", where: "", tags: "", why: "", source: "" });
  const [formErr, setFormErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tiles = useRef(new Map<string, Promise<VtLayer[] | null>>());
  const drag = useRef<{ x: number; y: number; v: MapView } | null>(null);

  const keep = useCallback((next: PlacePin[]) => { setPins(next); localStorage.setItem(PINS_KEY, JSON.stringify(next)); }, []);
  const shown = useMemo(() => filterPins(pins, filter), [pins, filter]);
  const tags = useMemo(() => tagCounts(pins), [pins]);
  const groups = useMemo(() => findDuplicates(pins, notSame), [pins, notSame]);

  const openFile = useCallback(async (b: Blob) => {
    setMapErr("");
    try {
      const a = await openPmtiles(blobReader(b));
      if (a.header.tileType !== 1) throw new Error(L("הקובץ אינו מפה וקטורית (MVT)", "The file is not a vector (MVT) map"));
      tiles.current.clear();
      setArchive(a);
      return a;
    } catch (e) {
      setMapErr((e as Error).message);
      return null;
    }
  }, []);

  useEffect(() => { void mapFile().then((b) => b && openFile(b)).catch(() => undefined); }, [openFile]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw the tiles of the view (each decoded once, kept while the file is open); a newer view cancels an older draw.
  const drawn = useRef(0);
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(width * dpr); c.height = Math.round(HEIGHT * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const run = ++drawn.current;
    const paint = (got: Array<[ReturnType<typeof tilesInView>[number], VtLayer[] | null]>) => {
      if (run !== drawn.current) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = archive ? "#b5d4ee" : "#eef1f4";
      ctx.fillRect(0, 0, width, HEIGHT);
      const labels: Array<[string, number, number]> = [];
      for (const [t, layers] of got) {
        if (!layers) continue;
        ctx.save(); ctx.beginPath(); ctx.rect(t.left, t.top, t.size, t.size); ctx.clip();
        drawTile(ctx, layers, t.left, t.top, t.size, labels);
        ctx.restore();
      }
      ctx.font = "12px sans-serif"; ctx.fillStyle = "#333"; ctx.textAlign = "center";
      for (const [text, x, y] of labels.slice(0, 80)) ctx.fillText(text, x, y);
    };
    if (!archive) { paint([]); return; }
    const spots = tilesInView(view, width, HEIGHT, archive.header.minZoom, archive.header.maxZoom);
    void Promise.all(spots.map(async (t) => {
      const k = `${t.z}/${t.x}/${t.y}`;
      let p = tiles.current.get(k);
      if (!p) {
        p = archive.tile(t.z, t.x, t.y).then((b) => (b ? decodeMvt(b) : null)).catch(() => null);
        if (tiles.current.size > 256) tiles.current.clear();
        tiles.current.set(k, p);
      }
      return [t, await p] as [typeof t, VtLayer[] | null];
    })).then(paint);
  }, [archive, view, width]);

  const at = (p: { lat: number; lon: number }) => {
    const c = toWorld(view.lon, view.lat, view.zoom), w = toWorld(p.lon, p.lat, view.zoom);
    return { left: w.x - c.x + width / 2, top: w.y - c.y + HEIGHT / 2 };
  };
  const zoomBy = (d: number) => setView((v) => ({ ...v, zoom: Math.max(1, Math.min(19, v.zoom + d)) }));
  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    drag.current = { x: e.clientX, y: e.clientY, v: view };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const c = toWorld(d.v.lon, d.v.lat, d.v.zoom);
    const p = fromWorld(c.x - (e.clientX - d.x), c.y - (e.clientY - d.y), d.v.zoom);
    setView({ ...d.v, lon: p.lon, lat: p.lat });
  };

  const add = (e: FormEvent) => {
    e.preventDefault();
    const name = form.name.trim();
    if (!name) return setFormErr(L("חסר שם למקום", "The place needs a name"));
    const ll = form.where.trim() ? parseLatLon(form.where) : { lat: view.lat, lon: view.lon };
    if (!ll) return setFormErr(L("לא מצאתי קואורדינטות. הדבק \"32.08, 34.78\" או קישור מפה עם @lat,lon", "No coordinates found. Paste \"32.08, 34.78\" or a maps link with @lat,lon"));
    const src = form.source.trim();
    const pin: PlacePin = { id: newId(), name, ...ll, tags: cleanTags(form.tags.split(",")), status: "to-try", ...(form.why.trim() ? { why: form.why.trim() } : {}), ...(/^https?:\/\//.test(src) ? { sources: [src] } : {}), savedAt: Date.now() };
    keep([...pins, pin]);
    setForm({ name: "", where: "", tags: "", why: "", source: "" });
    setFormErr("");
    setSel(pin.id);
  };
  const merge = (ids: string[], keepId: string) => { keep(mergePins(pins, ids, keepId)); setSel(keepId); };
  const markNotSame = (ids: string[]) => {
    const next = new Set(notSame);
    for (const a of ids) for (const b of ids) if (a !== b) next.add(pairKey(a, b));
    setNotSame(next);
    localStorage.setItem(NOT_SAME_KEY, JSON.stringify([...next]));
  };
  const toggleTag = (t: string) => setFilter((f) => ({ ...f, tags: f.tags.includes(t) ? f.tags.filter((x) => x !== t) : [...f.tags, t] }));
  const selected = pins.find((p) => p.id === sel);

  return (
    <section className="place-map">
      <div className="fl-row pm-file">
        <span className="fl-grow small muted">{archive
          ? L(`מפה אזורית לא מקוונת · זום ${archive.header.minZoom}–${archive.header.maxZoom}`, `Offline regional map · zoom ${archive.header.minZoom}–${archive.header.maxZoom}`)
          : L("בחר קובץ מפה אזורי (.pmtiles וקטורי, למשל חיתוך עיר של Protomaps) כדי לראות רחובות בלי חיבור.", "Choose a regional map file (vector .pmtiles, e.g. a city cut of Protomaps) to see streets with no connection.")}</span>
        <label className="ghost pm-pick">{archive ? L("החלף קובץ", "Change file") : L("בחר קובץ", "Choose file")}
          <input type="file" accept=".pmtiles" hidden onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFile(f).then((a) => {
              if (!a) return;
              void mapFile(f).catch(() => undefined);
              if (!pins.length) setView({ lon: a.header.center.lon, lat: a.header.center.lat, zoom: Math.max(a.header.minZoom, a.header.center.zoom) });
            });
          }} />
        </label>
      </div>
      {mapErr && <p className="small pm-err" role="alert">⚠ {mapErr}</p>}
      <div ref={box} className="pm-box" style={{ height: HEIGHT }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}
        onWheel={(e) => zoomBy(e.deltaY < 0 ? 0.5 : -0.5)}>
        <canvas ref={canvas} style={{ width, height: HEIGHT }} aria-hidden="true" />
        {shown.map((p) => {
          const { left, top } = at(p);
          if (left < -20 || top < -20 || left > width + 20 || top > HEIGHT + 20) return null;
          return <IconButton key={p.id} className={`pm-pin ${p.status}${sel === p.id ? " on" : ""}`} style={{ left, top }} title={p.name} aria-label={p.name} onClick={() => setSel(p.id)}>{p.status === "tried" ? "✓" : "★"}</IconButton>;
        })}
        <div className="pm-zoom">
          <IconButton aria-label={L("התקרב", "Zoom in")} onClick={() => zoomBy(1)}>+</IconButton>
          <IconButton aria-label={L("התרחק", "Zoom out")} onClick={() => zoomBy(-1)}>−</IconButton>
          <IconButton aria-label={L("הצג את כל הסיכות", "Show all pins")} onClick={() => setView(fitView(shown, width, HEIGHT, view))}>⤢</IconButton>
        </div>
      </div>

      <div className="fl-row pm-filters">
        <Segmented kind="pressed" className="inline" aria-label={L("מצב", "Status")} value={filter.status} onChange={(status) => setFilter({ ...filter, status })}
          options={(["all", "to-try", "tried"] as Array<PinStatus | "all">).map((s) => ({ id: s, label: s === "all" ? L("הכל", "All") : s === "to-try" ? L("לנסות", "To try") : L("ניסיתי", "Tried") }))} />
        <input className="fl-grow" dir="auto" type="search" value={filter.text} placeholder={L("חיפוש בשם או בהערה", "Search name or note")} aria-label={L("חיפוש", "Search")} onChange={(e) => setFilter({ ...filter, text: e.target.value })} />
      </div>
      {!!tags.length && (
        <div className="pm-tags" role="group" aria-label={L("תגיות", "Tags")}>
          {tags.map(([t, n]) => <Button key={t} className={`pm-tag${filter.tags.includes(t) ? " on" : ""}`} aria-pressed={filter.tags.includes(t)} onClick={() => toggleTag(t)}><span><bdi dir="auto">#{t}</bdi> <span className="muted">{n}</span></span></Button>)}
        </div>
      )}
      <p className="small muted">{L(`${shown.length} מתוך ${pins.length} מקומות`, `${shown.length} of ${pins.length} places`)}</p>

      {selected && <PinCard pin={selected} onChange={(p) => keep(pins.map((x) => (x.id === p.id ? p : x)))} onRemove={() => { keep(pins.filter((x) => x.id !== selected.id)); setSel(null); }} />}

      <MergeReview pins={pins} groups={groups} onMerge={merge} onNotSame={markNotSame} />

      <Card as="form" variant="bare" className="pm-card" onSubmit={add}>
        <h3>{L("הוסף מקום", "Add a place")}</h3>
        <div className="travel-grid">
          <label className="travel-field">{L("שם", "Name")}<input dir="auto" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="travel-field">{L("מיקום (ריק = מרכז המפה)", "Where (empty = map center)")}<input dir="ltr" value={form.where} placeholder="32.08, 34.78" onChange={(e) => setForm({ ...form, where: e.target.value })} /></label>
          <label className="travel-field">{L("תגיות", "Tags")}<input dir="auto" value={form.tags} placeholder={L("קפה, מאפה", "coffee, bakery")} onChange={(e) => setForm({ ...form, tags: e.target.value })} /></label>
          <label className="travel-field">{L("קישור לפוסט או לרילס", "Link to the post or Reel")}<input dir="ltr" type="url" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} /></label>
        </div>
        <label className="travel-field">{L("למה שמרתי", "Why I saved it")}<textarea dir="auto" rows={2} value={form.why} onChange={(e) => setForm({ ...form, why: e.target.value })} /></label>
        {formErr && <p className="small pm-err" role="alert">{formErr}</p>}
        <Button variant="primary" type="submit">{L("הוסף סיכה", "Add pin")}</Button>
      </Card>
    </section>
  );
}
