export interface Place {
  name: string;
  lat: number;
  lon: number;
  tags: string[];
  tried: boolean;
  note: string;
}

const key = (s: string) => s.trim().normalize("NFKC").toLowerCase();
const unique = (values: string[]) => [...new Map(values.map(s => [key(s), s.trim()])).values()].filter(Boolean);

/** Validate a local extraction or saved record before displaying it. */
export function place(value: unknown): Place {
  const p = value as Place;
  if (!p || typeof p.name !== "string" || !p.name.trim() ||
      !Number.isFinite(p.lat) || Math.abs(p.lat) > 90 || !Number.isFinite(p.lon) || Math.abs(p.lon) > 180 ||
      !Array.isArray(p.tags ?? []) || typeof (p.note ?? "") !== "string" || typeof (p.tried ?? false) !== "boolean") {
    throw new Error("Invalid place");
  }
  return { name: p.name.trim(), lat: p.lat, lon: p.lon, tags: unique(p.tags ?? []), note: p.note?.trim() ?? "", tried: p.tried ?? false };
}

/** Match both selected filters, with empty values meaning all. */
export function matches(p: Place, tag: string, status: string) {
  return (!tag || p.tags.some(t => key(t) === key(tag))) && (!status || status === (p.tried ? "tried" : "new"));
}

/** Suggest nearby extractions for review, allowing more GPS drift for matching names. */
export function nearby(a: Place, b: Place) {
  const dx = ((a.lon - b.lon + 540) % 360 - 180) * Math.cos((a.lat + b.lat) * Math.PI / 360);
  return Math.hypot(dx, a.lat - b.lat) * 111320 <= (key(a.name) === key(b.name) ? 150 : 30);
}

/** Keep the selected location and combine tags, history and distinct reasons. */
export function mergePlaces(a: Place, b: Place): Place {
  return { ...a, tags: unique([...a.tags, ...b.tags]), tried: a.tried || b.tried,
    note: [...new Set([...a.note.split("\n"), ...b.note.split("\n")].filter(Boolean))].join("\n") };
}
