import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { replaceFile } from "../replace-file.js";

/**
 * Saved places (a restaurant, a sight, a hotel to remember), kept on the PC in `travel-places.json`. Every field is
 * checked here, whatever the page sends. Nothing here books or looks anything up.
 */

/** Most saved places. */
export const MAX_PLACES = 500;

/** One saved place. */
export interface Place {
  id: string;
  name: string;
  kind: string;
  city: string;
  country: string;
  note: string;
  /** http(s) link to where it was found. */
  link: string;
  lat?: number;
  lng?: number;
  savedAt: number;
}

/** The editable fields of a {@link Place}. */
export type PlaceFields = Omit<Place, "id" | "savedAt">;

const LIMITS = { name: 120, kind: 40, city: 80, country: 80, note: 1000, link: 2000 } as const;

function str(v: unknown, max: number): string | undefined {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t.length <= max ? t : undefined;
}

/**
 * Checks the fields of a place.
 *
 * @param body - What the page sent.
 * @param base - The place being edited: fields missing from `body` keep its values.
 * @returns The clean fields, or why not.
 */
export function cleanPlace(body: unknown, base?: PlaceFields): PlaceFields | string {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Send the place as an object.";
  const b = body as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of ["name", "kind", "city", "country", "note", "link"] as const) {
    const v = b[k] === undefined && base ? base[k] : b[k];
    const s = str(v, LIMITS[k]);
    if (s === undefined) return `"${k}" must be text of at most ${LIMITS[k]} characters.`;
    out[k] = s;
  }
  if (!out.name) return "A place needs a name.";
  if (!out.kind) return "A place needs a kind.";
  if (out.link) {
    let u: URL | undefined;
    try {
      u = new URL(out.link);
    } catch {
      u = undefined;
    }
    if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return "The link must be an http or https address.";
  }
  const lat = b.lat === undefined && base ? base.lat : b.lat;
  const lng = b.lng === undefined && base ? base.lng : b.lng;
  const latSet = lat !== undefined && lat !== null;
  const lngSet = lng !== undefined && lng !== null;
  if (latSet !== lngSet) return "Send both lat and lng, or neither.";
  const res: PlaceFields = { name: out.name!, kind: out.kind!, city: out.city!, country: out.country!, note: out.note!, link: out.link! };
  if (latSet && lngSet) {
    if (typeof lat !== "number" || !Number.isFinite(lat) || lat < -90 || lat > 90) return "lat must be a number from -90 to 90.";
    if (typeof lng !== "number" || !Number.isFinite(lng) || lng < -180 || lng > 180) return "lng must be a number from -180 to 180.";
    res.lat = lat;
    res.lng = lng;
  }
  return res;
}

/** The saved places, on disk. */
export class TravelPlaces {
  private list: Place[] = [];
  private ready: Promise<void> | undefined;

  /**
   * @param file - `travel-places.json`.
   * @param now - The clock (tests).
   */
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  private load(): Promise<void> {
    this.ready ??= readFile(this.file, "utf8").then(
      (t) => {
        const j = JSON.parse(t) as { places?: Place[] };
        this.list = Array.isArray(j.places) ? j.places.filter((x) => x && typeof x.id === "string" && typeof x.name === "string") : [];
      },
      () => undefined,
    );
    return this.ready;
  }

  private async save(): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ places: this.list }, null, 1), { mode: 0o600 });
    await replaceFile(tmp, this.file);
  }

  /** @returns Every place, newest first (a copy). */
  async all(): Promise<Place[]> {
    await this.load();
    return [...this.list].sort((a, b) => b.savedAt - a.savedAt).map((x) => ({ ...x }));
  }

  /**
   * @param body - What the page sent.
   * @returns The new place, or why not.
   */
  async add(body: unknown): Promise<Place | string> {
    const c = cleanPlace(body);
    if (typeof c === "string") return c;
    await this.load();
    if (this.list.length >= MAX_PLACES) return `At most ${MAX_PLACES} places can be saved.`;
    const p: Place = { id: randomUUID(), ...c, savedAt: this.now() };
    this.list.push(p);
    await this.save();
    return { ...p };
  }

  /**
   * @param id - The place.
   * @param body - The fields to change (the rest stay).
   * @returns The place, why not (a string), or undefined when it is gone.
   */
  async update(id: string, body: unknown): Promise<Place | string | undefined> {
    await this.load();
    const i = this.list.findIndex((x) => x.id === id);
    if (i < 0) return undefined;
    const old = this.list[i]!;
    const { id: _id, savedAt: _at, ...fields } = old;
    const c = cleanPlace(body, fields);
    if (typeof c === "string") return c;
    const p: Place = { id: old.id, ...c, savedAt: old.savedAt };
    this.list[i] = p;
    await this.save();
    return { ...p };
  }

  /** @returns Whether the place existed. */
  async remove(id: string): Promise<boolean> {
    await this.load();
    const n = this.list.length;
    this.list = this.list.filter((x) => x.id !== id);
    if (this.list.length === n) return false;
    await this.save();
    return true;
  }
}
