import { isRecord, readJsonOr, writeJsonAtomic } from "../safe-json.js";

/**
 * The places the user saved from shared links, captions and screenshots, kept on this computer only
 * (`travel-places.json`). Every field is checked here, whoever sends it.
 */

export const PLACE_KINDS = ["food", "cafe", "sight", "nature", "stay", "shop", "nightlife", "other"] as const;
/** One of {@link PLACE_KINDS}. */
export type PlaceKind = (typeof PLACE_KINDS)[number];

/** Most places kept. */
export const PLACES_MAX = 500;

/** A saved place. */
export interface SavedPlace {
  id: string;
  name: string;
  kind: PlaceKind;
  city: string;
  country: string;
  note: string;
  /** The link it came from (http or https), or "". */
  source: string;
  lat?: number;
  lon?: number;
  savedAt: number;
}

/** The fields a caller may set. */
export type PlaceInput = Omit<SavedPlace, "id" | "savedAt">;

const text = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** @returns An http(s) link, or "". */
function link(v: unknown): string {
  const s = text(v, 600);
  try {
    const p = new URL(s).protocol;
    return p === "https:" || p === "http:" ? s : "";
  } catch {
    return "";
  }
}

/**
 * Checks one place as sent. A bad kind becomes "other", a bad link is dropped, coordinates are kept only as a pair in
 * range.
 *
 * @param raw - `{ name, kind, city, country, note, source, lat, lon }`.
 * @returns The clean fields, or why it is refused.
 */
export function cleanPlace(raw: unknown): PlaceInput | { error: string } {
  const o = isRecord(raw) ? raw : {};
  const name = text(o.name, 120);
  if (!name) return { error: "A place needs a name." };
  const kind = PLACE_KINDS.includes(o.kind as PlaceKind) ? (o.kind as PlaceKind) : "other";
  const lat = o.lat;
  const lon = o.lon;
  const coords = typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : {};
  return { name, kind, city: text(o.city, 80), country: text(o.country, 80), note: text(o.note, 500), source: link(o.source), ...coords };
}

/** The store. Writes run one after another. */
export class SavedPlaces {
  private queue: Promise<unknown> = Promise.resolve();
  private memory: SavedPlace[] = [];

  /**
   * @param file - The JSON file (none: memory only).
   * @param now - The clock (tests).
   */
  constructor(private readonly file?: string, private readonly now: () => number = Date.now) {}

  private async read(): Promise<SavedPlace[]> {
    if (!this.file) return this.memory;
    const list = await readJsonOr<unknown[]>(this.file, [], (v): v is unknown[] => Array.isArray(v));
    return list.filter((p): p is SavedPlace => isRecord(p) && typeof p.id === "string" && typeof p.name === "string");
  }

  private change<T>(edit: (list: SavedPlace[]) => { list: SavedPlace[]; result: T }): Promise<T> {
    const run = this.queue.then(async () => {
      const { list, result } = edit(await this.read());
      if (this.file) await writeJsonAtomic(this.file, list);
      else this.memory = list;
      return result;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** @returns The places, newest first. */
  async all(): Promise<SavedPlace[]> {
    await this.queue;
    return [...(await this.read())].sort((a, b) => b.savedAt - a.savedAt);
  }

  /** @returns A promise that settles once the currently queued changes have finished. */
  pendingWrites(): Promise<unknown> {
    return this.queue;
  }

  /**
   * Saves places; one with the same name and city as a saved one is not saved twice.
   *
   * @param places - Checked fields.
   * @returns What was added, and how many did not fit under {@link PLACES_MAX}.
   */
  add(places: readonly PlaceInput[]): Promise<{ added: SavedPlace[]; full: number }> {
    return this.change((list) => {
      const key = (p: Pick<SavedPlace, "name" | "city">) => `${p.name}|${p.city}`.toLowerCase();
      const have = new Set(list.map(key));
      const added: SavedPlace[] = [];
      let full = 0;
      for (const p of places) {
        if (have.has(key(p))) continue;
        if (list.length + added.length >= PLACES_MAX) {
          full++;
          continue;
        }
        have.add(key(p));
        added.push({ ...p, id: `p${this.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, savedAt: this.now() });
      }
      return { list: [...list, ...added], result: { added, full } };
    });
  }

  /**
   * Changes some fields of a place.
   *
   * @param id - The place.
   * @param patch - The fields to change; the result is checked like a new place.
   * @returns The changed place, undefined when there is none, or why it is refused.
   */
  edit(id: string, patch: unknown): Promise<SavedPlace | { error: string } | undefined> {
    return this.change<SavedPlace | { error: string } | undefined>((list) => {
      const old = list.find((p) => p.id === id);
      if (!old) return { list, result: undefined };
      const clean = cleanPlace({ ...old, ...(isRecord(patch) ? patch : {}) });
      if ("error" in clean) return { list, result: clean };
      const next: SavedPlace = { ...clean, id, savedAt: old.savedAt };
      return { list: list.map((p) => (p.id === id ? next : p)), result: next };
    });
  }

  /** @returns Whether a place was removed. */
  remove(id: string): Promise<boolean> {
    return this.change((list) => {
      const next = list.filter((p) => p.id !== id);
      return { list: next, result: next.length !== list.length };
    });
  }
}
