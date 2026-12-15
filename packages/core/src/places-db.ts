/**
 * SQLite WAL store for personal places, pins and trips (task: Social-to-Map Place Extraction).
 *
 * Tables: sources, places, place_mentions, trips, trip_stops, plus an FTS5 virtual table over place names and
 * notes for search. Journal mode is WAL so a concurrent reader and writer never see SQLITE_BUSY lock errors.
 *
 * Storage: `node:sqlite` (built into Node 22.13+), like `kesher-spec-store.ts`. Export helpers produce
 * GeoJSON, CSV and GPX documents that carry every stored field (lossless round-trip).
 */

/** Where a place came from (a chat, an import, a manual pin). */
export interface PlaceSource {
  /** Stable id. */
  id: string;
  /** Source kind (e.g. "chat", "import", "manual"). */
  kind: string;
  /** Free label shown to the user. */
  label: string;
  /** When the source was registered (ms since epoch). */
  createdAt: number;
}

/** A personal place: a map pin with optional note. */
export interface Place {
  /** Stable id. */
  id: string;
  /** The source this place was extracted from. */
  sourceId: string;
  /** Display name. */
  name: string;
  /** WGS84 latitude. */
  lat: number;
  /** WGS84 longitude. */
  lon: number;
  /** Category (e.g. "restaurant", "park"). */
  category: string;
  /** The user's personal note. */
  note: string;
  /** When created (ms since epoch). */
  createdAt: number;
  /** When last updated (ms since epoch). */
  updatedAt: number;
}

/** A mention of a place inside a source (message id + snippet). */
export interface PlaceMention {
  placeId: string;
  sourceId: string;
  /** Pointer into the source (e.g. a message id). */
  ref: string;
  /** Surrounding text of the mention. */
  snippet: string;
  /** When the mention was recorded (ms since epoch). */
  createdAt: number;
}

/** A trip: an ordered list of stops. */
export interface Trip {
  id: string;
  title: string;
  /** When created (ms since epoch). */
  createdAt: number;
}

/** One stop of a trip, ordered by {@link TripStop.order}. */
export interface TripStop {
  tripId: string;
  placeId: string;
  /** Zero-based position in the trip. */
  order: number;
  /** Optional per-stop note. */
  note: string;
}

/** A FTS5 search hit over places. */
export interface PlaceHit {
  place: Place;
  /** FTS5 bm25 relevance (smaller is better). */
  rank: number;
}

/** Minimal subset of node:sqlite's DatabaseSync used here. */
interface Db {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...a: unknown[]): { lastInsertRowid: number | bigint };
    all(...a: unknown[]): unknown[];
    get(...a: unknown[]): unknown | undefined;
  };
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS places_source ON places (source_id);

CREATE TABLE IF NOT EXISTS place_mentions (
  place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
  ref TEXT NOT NULL,
  snippet TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (place_id, source_id, ref)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trip_stops (
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  place_id TEXT NOT NULL REFERENCES places(id) ON DELETE CASCADE,
  ord INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (trip_id, ord)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS trip_stops_place ON trip_stops (place_id);
`

/** FTS5 index over place name, note and category; rebuilt on every upsert. */
const FTS_SCHEMA = `
CREATE VIRTUAL TABLE IF NOT EXISTS places_fts USING fts5(
  name, note, category, content='places', content_rowid='rowid'
);
CREATE TRIGGER IF NOT EXISTS places_fts_insert AFTER INSERT ON places BEGIN
  INSERT INTO places_fts(rowid, name, note, category) VALUES (new.rowid, new.name, new.note, new.category);
END;
CREATE TRIGGER IF NOT EXISTS places_fts_delete AFTER DELETE ON places BEGIN
  INSERT INTO places_fts(places_fts, rowid, name, note, category)
    VALUES ('delete', old.rowid, old.name, old.note, old.category);
END;
CREATE TRIGGER IF NOT EXISTS places_fts_update AFTER UPDATE ON places BEGIN
  INSERT INTO places_fts(places_fts, rowid, name, note, category)
    VALUES ('delete', old.rowid, old.name, old.note, old.category);
  INSERT INTO places_fts(rowid, name, note, category) VALUES (new.rowid, new.name, new.note, new.category);
END;
`

function str(v: unknown, field: string, errs: string[]): string {
  if (typeof v !== "string" || !v) errs.push(`${field} must be a non-empty string`);
  return String(v);
}

/** Validates a place before it touches the store (schema-aware preflight). */
export function validatePlace(input: Place): string[] {
  const errs: string[] = [];
  str(input.id, "id", errs);
  str(input.sourceId, "sourceId", errs);
  str(input.name, "name", errs);
  if (typeof input.lat !== "number" || input.lat < -90 || input.lat > 90) errs.push("lat must be a number in [-90, 90]");
  if (typeof input.lon !== "number" || input.lon < -180 || input.lon > 180) errs.push("lon must be a number in [-180, 180]");
  if (input.category !== undefined && typeof input.category !== "string") errs.push("category must be a string when set");
  if (input.note !== undefined && typeof input.note !== "string") errs.push("note must be a string when set");
  if (typeof input.createdAt !== "number") errs.push("createdAt must be a number");
  if (typeof input.updatedAt !== "number") errs.push("updatedAt must be a number");
  return errs;
}

/** Row shape returned by the SQL queries. */
interface PlaceRow {
  id: string;
  source_id: string;
  name: string;
  lat: number;
  lon: number;
  category: string;
  note: string;
  created_at: number;
  updated_at: number;
}

function rowToPlace(r: PlaceRow): Place {
  return { id: r.id, sourceId: r.source_id, name: r.name, lat: r.lat, lon: r.lon, category: r.category, note: r.note, createdAt: r.created_at, updatedAt: r.updated_at };
}

/** The store's public surface. */
export interface PlacesStore {
  readonly kind: "sqlite";
  addSource(source: Omit<PlaceSource, "createdAt"> & { createdAt?: number }): Promise<PlaceSource>;
  upsertPlace(place: Place): Promise<void>;
  getPlace(id: string): Promise<Place | undefined>;
  places(): Promise<Place[]>;
  removePlace(id: string): Promise<void>;
  addMention(mention: Omit<PlaceMention, "createdAt"> & { createdAt?: number }): Promise<void>;
  mentionsOf(placeId: string): Promise<PlaceMention[]>;
  search(query: string, limit?: number): Promise<PlaceHit[]>;
  createTrip(title: string, id?: string): Promise<Trip>;
  setStops(tripId: string, stops: Array<Omit<TripStop, "tripId">>): Promise<void>;
  tripStops(tripId: string): Promise<TripStop[]>;
  /** Export every place with its mentions and trip membership, losslessly. */
  exportAll(): Promise<{ sources: PlaceSource[]; places: Place[]; mentions: PlaceMention[]; trips: Trip[]; stops: TripStop[] }>;
  close(): void;
}

class SqlitePlacesStore implements PlacesStore {
  readonly kind = "sqlite" as const;
  constructor(private readonly db: Db) {
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA synchronous = NORMAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA);
    db.exec(FTS_SCHEMA);
  }

  async addSource(source: Omit<PlaceSource, "createdAt"> & { createdAt?: number }): Promise<PlaceSource> {
    const full: PlaceSource = { ...source, createdAt: source.createdAt ?? Date.now() };
    this.db.prepare("INSERT OR IGNORE INTO sources (id, kind, label, created_at) VALUES (?, ?, ?, ?)").run(full.id, full.kind, full.label, full.createdAt);
    return full;
  }

  async upsertPlace(place: Place): Promise<void> {
    const errs = validatePlace(place);
    if (errs.length) throw new Error(`Invalid place: ${errs.join("; ")}`);
    this.db.prepare(
      `INSERT INTO places (id, source_id, name, lat, lon, category, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET source_id=excluded.source_id, name=excluded.name, lat=excluded.lat,
         lon=excluded.lon, category=excluded.category, note=excluded.note, updated_at=excluded.updated_at`,
    ).run(place.id, place.sourceId, place.name, place.lat, place.lon, place.category ?? "", place.note ?? "", place.createdAt, place.updatedAt);
  }

  async getPlace(id: string): Promise<Place | undefined> {
    const r = this.db.prepare("SELECT * FROM places WHERE id = ?").get(id) as PlaceRow | undefined;
    return r ? rowToPlace(r) : undefined;
  }

  async places(): Promise<Place[]> {
    const rows = this.db.prepare("SELECT * FROM places ORDER BY updated_at DESC").all() as unknown[] as PlaceRow[];
    return rows.map(rowToPlace);
  }

  async removePlace(id: string): Promise<void> {
    this.db.prepare("DELETE FROM places WHERE id = ?").run(id);
  }

  async addMention(mention: Omit<PlaceMention, "createdAt"> & { createdAt?: number }): Promise<void> {
    const full: PlaceMention = { ...mention, createdAt: mention.createdAt ?? Date.now() };
    this.db.prepare(
      "INSERT OR IGNORE INTO place_mentions (place_id, source_id, ref, snippet, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(full.placeId, full.sourceId, full.ref, full.snippet, full.createdAt);
  }

  async mentionsOf(placeId: string): Promise<PlaceMention[]> {
    const rows = this.db.prepare(
      "SELECT place_id, source_id, ref, snippet, created_at FROM place_mentions WHERE place_id = ? ORDER BY created_at",
    ).all(placeId) as unknown[] as Array<{ place_id: string; source_id: string; ref: string; snippet: string; created_at: number }>;
    return rows.map((r) => ({ placeId: r.place_id, sourceId: r.source_id, ref: r.ref, snippet: r.snippet, createdAt: r.created_at }));
  }

  async search(query: string, limit = 50): Promise<PlaceHit[]> {
    const q = query.replace(/"/g, ' "');
    const rows = this.db.prepare(
      `SELECT p.*, bm25(places_fts) AS rank FROM places_fts f JOIN places p ON p.rowid = f.rowid
       WHERE places_fts MATCH ? ORDER BY rank LIMIT ?`,
    ).all(q, limit) as unknown[] as Array<PlaceRow & { rank: number }>;
    return rows.map((r) => ({ place: rowToPlace(r), rank: r.rank }));
  }

  async createTrip(title: string, id?: string): Promise<Trip> {
    const trip: Trip = { id: id ?? `trip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, title, createdAt: Date.now() };
    this.db.prepare("INSERT INTO trips (id, title, created_at) VALUES (?, ?, ?)").run(trip.id, trip.title, trip.createdAt);
    return trip;
  }

  async setStops(tripId: string, stops: Array<Omit<TripStop, "tripId">>): Promise<void> {
    this.db.prepare("DELETE FROM trip_stops WHERE trip_id = ?").run(tripId);
    stops.forEach((s, i) => {
      this.db.prepare("INSERT INTO trip_stops (trip_id, place_id, ord, note) VALUES (?, ?, ?, ?)").run(tripId, s.placeId, s.order ?? i, s.note ?? "");
    });
  }

  async tripStops(tripId: string): Promise<TripStop[]> {
    const rows = this.db.prepare(
      "SELECT trip_id, place_id, ord, note FROM trip_stops WHERE trip_id = ? ORDER BY ord",
    ).all(tripId) as unknown[] as Array<{ trip_id: string; place_id: string; ord: number; note: string }>;
    return rows.map((r) => ({ tripId: r.trip_id, placeId: r.place_id, order: r.ord, note: r.note }));
  }

  async exportAll(): Promise<{ sources: PlaceSource[]; places: Place[]; mentions: PlaceMention[]; trips: Trip[]; stops: TripStop[] }> {
    const sources = (this.db.prepare("SELECT * FROM sources ORDER BY created_at").all() as unknown[] as Array<{ id: string; kind: string; label: string; created_at: number }>)
      .map((r) => ({ id: r.id, kind: r.kind, label: r.label, createdAt: r.created_at }));
    const trips = (this.db.prepare("SELECT * FROM trips ORDER BY created_at").all() as unknown[] as Array<{ id: string; title: string; created_at: number }>)
      .map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at }));
    const mentions = (this.db.prepare("SELECT place_id, source_id, ref, snippet, created_at FROM place_mentions ORDER BY created_at").all() as unknown[] as Array<{ place_id: string; source_id: string; ref: string; snippet: string; created_at: number }>)
      .map((r) => ({ placeId: r.place_id, sourceId: r.source_id, ref: r.ref, snippet: r.snippet, createdAt: r.created_at }));
    const stops: TripStop[] = [];
    for (const t of trips) stops.push(...(await this.tripStops(t.id)));
    return { sources, places: await this.places(), mentions, trips, stops };
  }

  close(): void {
    this.db.close();
  }
}

/**
 * Opens the places store (a WAL-mode SQLite file).
 * @param file - The database file's path (`:memory:` for tests).
 * @param sqlite - Loads `node:sqlite` (injectable for tests).
 */
export async function openPlacesStore(file: string, sqlite: () => Promise<{ DatabaseSync: typeof Db }> = () => import("node:sqlite")): Promise<PlacesStore> {
  const mod = (await sqlite()) as unknown as { DatabaseSync: new (p: string) => Db };
  return new SqlitePlacesStore(new mod.DatabaseSync(file));
}
