/**
 * The personal place map (Travel page › Map, pure: no React, no network, tested alone): the saved pins and their check,
 * the tag and to-try/tried filter, coordinates from text or a maps link, the duplicate finder and the merge of two or
 * more pins that are one place (the same place shared from a Reel and from a post), and the Web Mercator math the map
 * view draws with (PlaceMap.tsx). Research: "Share a place from social media to KesherAI" (gemini-2026-12-14).
 */

/** Whether the user still wants to go there or already went. */
export type PinStatus = "to-try" | "tried";

/** One saved place on the personal map. */
export interface PlacePin {
  id: string;
  name: string;
  lat: number;
  lon: number;
  tags: string[];
  status: PinStatus;
  /** Why it was saved, the user's own words ("the pistachio croissant from the Reel"). */
  why?: string;
  /** Where it came from: the links of the Reels or posts it was found in. */
  sources?: string[];
  savedAt: number;
}

/** What the map shows: pins with all these tags, one status or both, and a text in the name or note. */
export interface PinFilter {
  tags: string[];
  status: PinStatus | "all";
  text?: string;
}

/** The localStorage key of the pins. */
export const PINS_KEY = "kesher.placeMap.pins";
/** The localStorage key of the pairs the user said are not the same place. */
export const NOT_SAME_KEY = "kesher.placeMap.notSame";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Clean tags: trimmed, lower case, without `#`, without repeats, in their first order.
 * @param tags - The raw tags.
 * @returns The clean tags.
 */
export function cleanTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const c = t.trim().replace(/^#+/, "").toLowerCase();
    if (c && !out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * Read the saved pins from storage text; a broken or foreign entry is dropped, never thrown.
 * @param raw - The stored JSON (or null).
 * @returns The valid pins.
 */
export function parsePins(raw: string | null): PlacePin[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const out: PlacePin[] = [];
  for (const d of data as Array<Record<string, unknown>>) {
    if (!d || typeof d.id !== "string" || typeof d.name !== "string" || !isNum(d.lat) || !isNum(d.lon)) continue;
    if (Math.abs(d.lat) > 90 || Math.abs(d.lon) > 180) continue;
    out.push({
      id: d.id,
      name: d.name,
      lat: d.lat,
      lon: d.lon,
      tags: Array.isArray(d.tags) ? cleanTags(d.tags.filter((t): t is string => typeof t === "string")) : [],
      status: d.status === "tried" ? "tried" : "to-try",
      ...(typeof d.why === "string" && d.why ? { why: d.why } : {}),
      ...(Array.isArray(d.sources) ? { sources: d.sources.filter((s): s is string => typeof s === "string") } : {}),
      savedAt: isNum(d.savedAt) ? d.savedAt : 0,
    });
  }
  return out;
}

/**
 * Coordinates from what the user pasted: "32.08, 34.78", or a maps link with `@lat,lon`, `q=lat,lon`, `ll=` or
 * `query=`, or a `geo:` link.
 * @param text - The pasted text.
 * @returns `{lat, lon}`, or null when there are none (or they are out of range).
 */
export function parseLatLon(text: string): { lat: number; lon: number } | null {
  const t = decodeURIComponent(text.trim());
  const pats = [/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/, /[?&](?:q|ll|query|center)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/, /^geo:(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/, /^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/];
  for (const p of pats) {
    const m = p.exec(t);
    if (!m) continue;
    const lat = Number(m[1]), lon = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
  }
  return null;
}

/**
 * The tags of all pins with how many pins have each, most used first (then by name).
 * @param pins - The pins.
 * @returns `[tag, count]` pairs.
 */
export function tagCounts(pins: readonly PlacePin[]): Array<[string, number]> {
  const m = new Map<string, number>();
  for (const p of pins) for (const t of p.tags) m.set(t, (m.get(t) ?? 0) + 1);
  return [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

/**
 * The pins the filter shows: every chosen tag, the chosen status, and the text in the name, a tag or the note.
 * @param pins - The pins.
 * @param f - The filter.
 * @returns The pins shown, in their order.
 */
export function filterPins(pins: readonly PlacePin[], f: PinFilter): PlacePin[] {
  const q = normName(f.text ?? "");
  return pins.filter((p) =>
    (f.status === "all" || p.status === f.status)
    && f.tags.every((t) => p.tags.includes(t))
    && (!q || normName(`${p.name} ${p.tags.join(" ")} ${p.why ?? ""}`).includes(q)));
}

/**
 * Distance between two points on the earth, meters (haversine).
 * @param a - The first point.
 * @param b - The second point.
 * @returns Meters.
 */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * A name for comparing: lower case, without Hebrew points, accents, punctuation and the words "the", "cafe" and "ה".
 * @param s - The name.
 * @returns The compared form.
 */
export function normName(s: string): string {
  return s.normalize("NFKD").replace(/[̀-֑ͯ-ׇ]/g, "").toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ").replace(/\b(the|cafe|café|restaurant)\b/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * How alike two names are, 0..1 (Dice of letter pairs; one name inside the other counts 0.9).
 * @param a - The first name.
 * @param b - The second name.
 * @returns The likeness.
 */
export function nameLikeness(a: string, b: string): number {
  const x = normName(a).replace(/ /g, ""), y = normName(b).replace(/ /g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;
  if (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x))) return 0.9;
  const pairs = (s: string) => { const m = new Map<string, number>(); for (let i = 0; i < s.length - 1; i++) { const k = s.slice(i, i + 2); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  const px = pairs(x), py = pairs(y);
  let both = 0;
  for (const [k, n] of px) both += Math.min(n, py.get(k) ?? 0);
  const all = x.length - 1 + y.length - 1;
  return all > 0 ? (2 * both) / all : 0;
}

/** The key of a pair the user said is not one place (order does not matter). */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Whether two pins look like the same place: close and with a like name, very close with a somewhat like name, or the
 * same name from the same link.
 * @param a - One pin.
 * @param b - The other.
 * @returns True when they look like one place.
 */
export function looksSame(a: PlacePin, b: PlacePin): boolean {
  const d = distanceM(a, b), n = nameLikeness(a.name, b.name);
  if (d <= 40 && n >= 0.35) return true;
  if (d <= 250 && n >= 0.7) return true;
  const shared = (a.sources ?? []).some((s) => (b.sources ?? []).includes(s));
  return shared && n >= 0.9 && d <= 2000;
}

/**
 * The groups of pins that look like one place (each group 2 or more, linked through pairs), without the pairs the user
 * already said are not the same.
 * @param pins - The pins.
 * @param notSame - Pair keys ({@link pairKey}) to leave alone.
 * @returns The groups of pin ids, the oldest pin first in each.
 */
export function findDuplicates(pins: readonly PlacePin[], notSame: ReadonlySet<string> = new Set()): string[][] {
  const parent = pins.map((_, i) => i);
  const root = (i: number): number => { const p = parent[i] ?? i; return p === i ? i : (parent[i] = root(p)); };
  pins.forEach((a, i) => {
    for (let j = i + 1; j < pins.length; j++) {
      const b = pins[j]!;
      if (notSame.has(pairKey(a.id, b.id)) || !looksSame(a, b)) continue;
      parent[root(j)] = root(i);
    }
  });
  const groups = new Map<number, PlacePin[]>();
  pins.forEach((p, i) => { const r = root(i); groups.set(r, [...(groups.get(r) ?? []), p]); });
  return [...groups.values()].filter((g) => g.length > 1).map((g) => [...g].sort((a, b) => a.savedAt - b.savedAt).map((p) => p.id));
}

/**
 * Merge pins that are one place into the kept one: its name and place stay, the tags and links are joined, the notes
 * are joined (each once), "tried" wins over "to-try", and the earliest save time stays.
 * @param pins - All pins.
 * @param ids - The pins that are one place.
 * @param keepId - The pin whose name and place stay (one of `ids`).
 * @returns The pins after the merge (the merged pin where the kept one was).
 */
export function mergePins(pins: readonly PlacePin[], ids: readonly string[], keepId: string): PlacePin[] {
  const group = pins.filter((p) => ids.includes(p.id));
  const keep = group.find((p) => p.id === keepId);
  if (!keep || group.length < 2) return [...pins];
  const ordered = [keep, ...group.filter((p) => p !== keep)];
  const notes: string[] = [];
  for (const p of ordered) {
    const w = p.why?.trim();
    if (w && !notes.some((n) => normName(n) === normName(w))) notes.push(w);
  }
  const sources = [...new Set(ordered.flatMap((p) => p.sources ?? []))];
  const merged: PlacePin = {
    id: keep.id,
    name: keep.name,
    lat: keep.lat,
    lon: keep.lon,
    tags: cleanTags(ordered.flatMap((p) => p.tags)),
    status: group.some((p) => p.status === "tried") ? "tried" : "to-try",
    ...(notes.length ? { why: notes.join("\n") } : {}),
    ...(sources.length ? { sources } : {}),
    savedAt: Math.min(...group.map((p) => p.savedAt)),
  };
  return pins.flatMap((p) => (p.id === keepId ? [merged] : ids.includes(p.id) ? [] : [p]));
}

/** Size of one map tile on the screen at a whole zoom, px. */
export const TILE = 256;
/** The furthest north and south Web Mercator draws. */
const MAX_LAT = 85.05112878;

/**
 * A point to world pixels at a zoom (Web Mercator, 256 px tiles).
 * @param lon - Longitude.
 * @param lat - Latitude.
 * @param zoom - The zoom (may be fractional).
 * @returns `{x, y}` world pixels.
 */
export function toWorld(lon: number, lat: number, zoom: number): { x: number; y: number } {
  const size = TILE * 2 ** zoom;
  const s = Math.sin((Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180);
  return { x: ((lon + 180) / 360) * size, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * size };
}

/**
 * World pixels back to a point.
 * @param x - World x.
 * @param y - World y.
 * @param zoom - The zoom.
 * @returns `{lon, lat}`.
 */
export function fromWorld(x: number, y: number, zoom: number): { lon: number; lat: number } {
  const size = TILE * 2 ** zoom;
  const lon = (x / size) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * y) / size;
  return { lon, lat: (180 / Math.PI) * Math.atan(Math.sinh(n)) };
}

/** Where the map looks: its center and zoom. */
export interface MapView {
  lon: number;
  lat: number;
  zoom: number;
}

/**
 * The view that shows all pins in a box of `w`×`h` px (a margin of 40 px), at most zoom 16.
 * @param pins - The points.
 * @param w - Box width.
 * @param h - Box height.
 * @param fallback - The view when there are no pins.
 * @returns The view.
 */
export function fitView(pins: ReadonlyArray<{ lat: number; lon: number }>, w: number, h: number, fallback: MapView): MapView {
  if (!pins.length) return fallback;
  const lats = pins.map((p) => p.lat), lons = pins.map((p) => p.lon);
  const a = toWorld(Math.min(...lons), Math.max(...lats), 0), b = toWorld(Math.max(...lons), Math.min(...lats), 0);
  const c = fromWorld((a.x + b.x) / 2, (a.y + b.y) / 2, 0);
  const dx = Math.max(b.x - a.x, 1e-9), dy = Math.max(b.y - a.y, 1e-9);
  const zoom = Math.min(16, Math.log2(Math.min(Math.max(w - 80, 40) / dx, Math.max(h - 80, 40) / dy)));
  return { lon: c.lon, lat: c.lat, zoom: Math.max(1, zoom) };
}

/** One tile to draw: its z/x/y and where its top-left corner goes on the screen. */
export interface TileSpot {
  z: number;
  x: number;
  y: number;
  left: number;
  top: number;
  /** Its size on the screen, px. */
  size: number;
}

/**
 * The tiles that cover a `w`×`h` view, at the file's zoom nearest the view's (a deeper view stretches the deepest tile).
 * @param v - The view.
 * @param w - View width.
 * @param h - View height.
 * @param minZoom - The file's least zoom.
 * @param maxZoom - The file's deepest zoom.
 * @returns The tiles.
 */
export function tilesInView(v: MapView, w: number, h: number, minZoom: number, maxZoom: number): TileSpot[] {
  const z = Math.max(minZoom, Math.min(maxZoom, Math.round(v.zoom)));
  const size = TILE * 2 ** (v.zoom - z);
  const c = toWorld(v.lon, v.lat, v.zoom);
  const left0 = c.x - w / 2, top0 = c.y - h / 2;
  const n = 2 ** z;
  const out: TileSpot[] = [];
  const x0 = Math.floor(left0 / size), x1 = Math.floor((left0 + w) / size);
  const y0 = Math.max(0, Math.floor(top0 / size)), y1 = Math.min(n - 1, Math.floor((top0 + h) / size));
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1 && tx - x0 < n; tx++) {
      out.push({ z, x: ((tx % n) + n) % n, y: ty, left: tx * size - left0, top: ty * size - top0, size });
    }
  }
  return out;
}
