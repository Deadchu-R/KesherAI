/** The "Saved places" tab's pure parts: what the server sends, the grouping and the Maps link. */

export interface PlaceFields {
  name: string;
  kind: string;
  city: string;
  country: string;
  note: string;
  source: string;
}

export interface SavedPlaceRow extends PlaceFields {
  id: string;
  lat?: number;
  lon?: number;
}

export interface FoundPlaceRow {
  name: string;
  kind: string;
  city: string;
  country: string;
  sure: boolean;
}

export type FindStatus = "ok" | "none" | "screenshot" | "no-model" | "no-vision" | "unreadable";

/** What `POST /api/travel/places/find` answers. */
export interface FindAnswer {
  status: FindStatus;
  places: FoundPlaceRow[];
  source: string;
}

/** One country, with its cities, each with its kinds. */
export interface CountryGroup {
  country: string;
  cities: Array<{ city: string; kinds: Array<{ kind: string; places: SavedPlaceRow[] }> }>;
}

const by = <T>(list: readonly T[], key: (x: T) => string): Array<[string, T[]]> => {
  const m = new Map<string, T[]>();
  for (const x of list) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
  // Names in order; the unnamed group last.
  return [...m].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
};

/** @returns The places grouped by country, then city, then kind. */
export function groupPlaces(places: readonly SavedPlaceRow[]): CountryGroup[] {
  return by(places, (p) => p.country).map(([country, inCountry]) => ({
    country,
    cities: by(inCountry, (p) => p.city).map(([city, inCity]) => ({ city, kinds: by(inCity, (p) => p.kind).map(([kind, list]) => ({ kind, places: list })) })),
  }));
}

/** @returns A Google Maps search for a place (its coordinates when it has them). */
export function mapsUrl(p: Pick<SavedPlaceRow, "name" | "city" | "country" | "lat" | "lon">): string {
  const q = p.lat !== undefined && p.lon !== undefined ? `${p.lat},${p.lon}` : [p.name, p.city, p.country].filter(Boolean).join(", ");
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

/** @returns The fields to save for the ticked places. */
export function toSave(found: readonly FoundPlaceRow[], ticked: ReadonlySet<number>, source: string): PlaceFields[] {
  return found.filter((_, i) => ticked.has(i)).map((p) => ({ name: p.name, kind: p.kind, city: p.city, country: p.country, note: "", source }));
}
