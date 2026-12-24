import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { cleanChildAges } from "./service.js";
import type { Cabin, FlightQuery, StayQuery } from "./types.js";
import { replaceFile } from "../replace-file.js";
import { TravelDiskRead } from "./disk-read.js";

/**
 * Saved travel options ("☆ Save" on a flight or stay card): a copy of what the card showed, with the search it came
 * from, kept on the PC in `travel-saved.json` (the phone reads and changes it through the same routes). The Saved tab
 * lists them, compares 2-4 side by side, and starts a scheduled price tracking on one (watches.ts). Nothing here books.
 */

/** Most saved options. */
export const MAX_SAVED = 50;

/** One connection of a saved flight. */
export interface SavedLayover {
  at: string;
  minutes?: number;
}

/** One direction of a saved flight. */
export interface SavedLeg {
  depart?: string;
  arrive?: string;
  stops: number;
  minutes?: number;
  layovers?: SavedLayover[];
}

/** What the card showed. */
export interface SavedCard {
  /** Airline (flight) or the place's name (stay). */
  name: string;
  source: string;
  /** The price as the source gave it, and for how many people (`perPerson`: per passenger / guest). */
  price: number;
  currency: string;
  ils?: number;
  perPerson?: boolean;
  people: number;
  out?: SavedLeg;
  back?: SavedLeg;
  /** Checked bag included (flights). */
  bags?: boolean;
  /** Stays: nights and the rating out of 10 (tours: their sites' 0-5 stars, doubled to the same scale). */
  nights?: number;
  rating?: number;
  /** Tours: how long it lasts, hours. */
  hours?: number;
  /** A weather score 0-100 when the page knew one (best option). */
  weather?: number;
  url?: string;
}

/** The search of a saved tour (tours are saved and compared, not price-tracked). */
export interface SavedTourQuery {
  city: string;
  /** "YYYY-MM-DD", when the search had a day. */
  date?: string;
}

/** The longest name the user can give a saved option. */
export const MAX_LABEL = 60;

/** One saved option. */
export interface SavedItem {
  id: string;
  kind: "flight" | "stay" | "tour";
  savedAt: number;
  /** "TLV → FCO · 2027-03-10 – 2027-03-17", "Rome · 2027-03-10 – 2027-03-14" or "Rome · 2027-03-11". */
  title: string;
  /** The user's own name for it ("Rome with the kids"), shown instead of the airline / place. */
  label?: string;
  /** The search, so a price tracking can look again. */
  query: FlightQuery | StayQuery | SavedTourQuery;
  card: SavedCard;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, lo = 0, hi = 1e9): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : undefined);
/** @returns The text without control characters, trimmed and cut to `max`. */
const text = (v: unknown, max: number): string => (typeof v === "string" ? [...v].filter((ch) => ch.charCodeAt(0) >= 32).join("").trim().slice(0, max) : "");
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const CODE = /^[A-Z]{3}$/;
const TIME = /^\d{2}:\d{2}$/;
const CABINS: readonly Cabin[] = ["economy", "premium_economy", "business", "first"];

/**
 * The children's ages of a saved flight, checked like a search's; ages that do not pass are dropped (the card still
 * saves, as a search with adults only).
 *
 * @param raw - The ages the page sent.
 * @param adults - The saved adults.
 * @returns `{ childAges }` when there are good ages, else nothing to spread.
 */
function savedChildAges(raw: unknown, adults: number): { childAges?: number[] } {
  try {
    const ages = cleanChildAges(raw, adults);
    return ages.length ? { childAges: ages } : {};
  } catch {
    return {};
  }
}

/** @returns A checked leg, or undefined. */
function cleanLeg(v: unknown): SavedLeg | undefined {
  if (!isObj(v)) return undefined;
  const stops = num(v.stops, 0, 5);
  if (stops === undefined) return undefined;
  const lays = Array.isArray(v.layovers) ? v.layovers.filter((l): l is Record<string, unknown> => isObj(l) && typeof l.at === "string" && CODE.test(l.at)).slice(0, 4).map((l): SavedLayover => ({ at: l.at as string, ...(num(l.minutes, 0, 7 * 1440) !== undefined ? { minutes: Math.round(l.minutes as number) } : {}) })) : [];
  return {
    stops: Math.round(stops),
    ...(typeof v.depart === "string" && TIME.test(v.depart) ? { depart: v.depart } : {}),
    ...(typeof v.arrive === "string" && TIME.test(v.arrive) ? { arrive: v.arrive } : {}),
    ...(num(v.minutes, 1, 7 * 1440) !== undefined ? { minutes: Math.round(v.minutes as number) } : {}),
    ...(lays.length ? { layovers: lays } : {}),
  };
}

/**
 * Checks what the page sends to save: the kind, the search and the card. Only https links are kept.
 *
 * @param body - `{ kind, query, card }`.
 * @returns The parts of a saved item, or why it is refused.
 */
export function cleanSaved(body: unknown): Omit<SavedItem, "id" | "savedAt"> | { error: string } {
  const b = isObj(body) ? body : {};
  const kind = b.kind === "flight" || b.kind === "stay" || b.kind === "tour" ? b.kind : undefined;
  if (!kind) return { error: "kind must be flight, stay or tour." };
  const q = isObj(b.query) ? b.query : {};
  let query: SavedItem["query"];
  let title: string;
  if (kind === "flight") {
    const from = typeof q.from === "string" ? q.from.toUpperCase() : "";
    const to = typeof q.to === "string" ? q.to.toUpperCase() : "";
    const depart = typeof q.depart === "string" && DAY.test(q.depart) ? q.depart : "";
    const ret = typeof q.return === "string" && DAY.test(q.return) && q.return >= depart ? q.return : undefined;
    if (!CODE.test(from) || !CODE.test(to) || !depart) return { error: "A saved flight needs from, to and the departure day." };
    query = { from, to, depart, ...(ret ? { return: ret } : {}), adults: Math.round(num(q.adults, 1, 9) ?? 1), ...savedChildAges(q.child_ages ?? q.childAges, Math.round(num(q.adults, 1, 9) ?? 1)), cabin: CABINS.includes(q.cabin as Cabin) ? (q.cabin as Cabin) : "economy" };
    title = `${from} → ${to} · ${depart}${ret ? ` – ${ret}` : ""}`;
  } else if (kind === "tour") {
    const city = text(q.city, 60);
    const date = typeof q.date === "string" && DAY.test(q.date) ? q.date : undefined;
    if (!city) return { error: "A saved tour needs the city." };
    query = { city, ...(date ? { date } : {}) };
    title = `${city}${date ? ` · ${date}` : ""}`;
  } else {
    const city = text(q.city, 60);
    const checkin = typeof q.checkin === "string" && DAY.test(q.checkin) ? q.checkin : "";
    const checkout = typeof q.checkout === "string" && DAY.test(q.checkout) && q.checkout > checkin ? q.checkout : "";
    if (!city || !checkin || !checkout) return { error: "A saved stay needs the city and both days." };
    query = { city, checkin, checkout, guests: Math.round(num(q.guests, 1, 16) ?? 1) };
    title = `${city} · ${checkin} – ${checkout}`;
  }
  const c = isObj(b.card) ? b.card : {};
  const price = num(c.price, 0.01);
  const currency = typeof c.currency === "string" && /^[A-Z]{3}$/.test(c.currency) ? c.currency : "";
  if (price === undefined || !currency) return { error: "The card needs a price and its currency." };
  const out = cleanLeg(c.out);
  const back = cleanLeg(c.back);
  let url: string | undefined;
  try {
    url = typeof c.url === "string" && new URL(c.url).protocol === "https:" ? c.url.slice(0, 600) : undefined;
  } catch {
    url = undefined;
  }
  const card: SavedCard = {
    name: text(c.name, 80),
    source: text(c.source, 30),
    price,
    currency,
    people: Math.round(num(c.people, 1, 16) ?? 1),
    ...(num(c.ils, 0.01) !== undefined ? { ils: Math.round(c.ils as number) } : {}),
    ...(c.perPerson === true ? { perPerson: true } : {}),
    ...(out ? { out } : {}),
    ...(back ? { back } : {}),
    ...(typeof c.bags === "boolean" ? { bags: c.bags } : {}),
    ...(num(c.nights, 1, 60) !== undefined ? { nights: Math.round(c.nights as number) } : {}),
    ...(num(c.rating, 0, 10) !== undefined ? { rating: c.rating as number } : {}),
    ...(num(c.hours, 0.1, 240) !== undefined ? { hours: Math.round((c.hours as number) * 10) / 10 } : {}),
    ...(num(c.weather, 0, 100) !== undefined ? { weather: Math.round(c.weather as number) } : {}),
    ...(url ? { url } : {}),
  };
  return { kind, title, query, card };
}

/** The saved options, on disk. */
export class SavedTravel {
  private list: SavedItem[] = [];
  private ready: Promise<void> | undefined;
  private readonly disk = new TravelDiskRead();

  /** @returns The cached saved-options snapshot kesherd may read, or undefined during changes. */
  diskVersion(): string | undefined {
    return this.disk.version();
  }

  /**
   * @param file - `travel-saved.json`.
   * @param now - The clock (tests).
   * @param toIls - Converts a price to shekels (ECB rate), so cards saved in another currency compare in ₪; undefined
   *   when the rate is not known (the card keeps its own currency).
   */
  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
    private readonly toIls?: (amount: number, currency: string) => Promise<number | undefined>,
  ) {}

  private load(): Promise<void> {
    if (this.ready) return this.ready;
    this.disk.invalidate();
    this.ready = readFile(this.file, "utf8").then(
      (t) => {
        const j = JSON.parse(t) as { saved?: SavedItem[] };
        this.list = Array.isArray(j.saved) ? j.saved.filter((x) => x && typeof x.id === "string" && isObj(x.card)) : [];
        this.disk.loaded(t);
      },
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") this.disk.loaded(null);
      },
    );
    return this.ready;
  }

  private async save(): Promise<void> {
    const persisted = this.disk.changing();
    await mkdir(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const text = JSON.stringify({ saved: this.list }, null, 1);
    await writeFile(tmp, text, { mode: 0o600 });
    await replaceFile(tmp, this.file);
    persisted(text);
  }

  /** @returns Every saved option, newest first (a copy). */
  async all(): Promise<SavedItem[]> {
    await this.load();
    return [...this.list].sort((a, b) => b.savedAt - a.savedAt).map((x) => structuredClone(x));
  }

  /** @returns One saved option, or undefined. */
  async get(id: string): Promise<SavedItem | undefined> {
    await this.load();
    const x = this.list.find((s) => s.id === id);
    return x ? structuredClone(x) : undefined;
  }

  /**
   * Saves an option (the same card twice is kept once: the newer copy).
   *
   * @param body - What the page sent (checked by {@link cleanSaved}).
   * @returns The saved item, or why not.
   */
  async add(body: unknown): Promise<SavedItem | string> {
    const c = cleanSaved(body);
    if ("error" in c) return c.error;
    if (c.card.ils === undefined) {
      const ils = c.card.currency === "ILS" ? c.card.price : await this.toIls?.(c.card.price, c.card.currency).catch(() => undefined);
      if (ils !== undefined && Number.isFinite(ils) && ils > 0) c.card.ils = Math.round(ils);
    }
    await this.load();
    const same = this.list.find((x) => x.kind === c.kind && x.title === c.title && x.card.name === c.card.name && x.card.source === c.card.source && x.card.out?.depart === c.card.out?.depart && x.card.back?.depart === c.card.back?.depart);
    if (same) {
      Object.assign(same, c, { savedAt: this.now() });
      await this.save();
      return structuredClone(same);
    }
    if (this.list.length >= MAX_SAVED) return `Up to ${MAX_SAVED} saved options: remove one first.`;
    const item: SavedItem = { id: randomUUID().slice(0, 8), savedAt: this.now(), ...c };
    this.list.push(item);
    await this.save();
    return structuredClone(item);
  }

  /**
   * Gives a saved option the user's own name (an empty name goes back to the airline / place).
   *
   * @param id - The option.
   * @param label - The name; control characters are dropped and it is cut to {@link MAX_LABEL}.
   * @returns The renamed option, or undefined when it is gone.
   */
  async rename(id: string, label: unknown): Promise<SavedItem | undefined> {
    await this.load();
    const x = this.list.find((s) => s.id === id);
    if (!x) return undefined;
    const t = text(label, MAX_LABEL);
    if (t) x.label = t;
    else delete x.label;
    await this.save();
    return structuredClone(x);
  }

  /** @returns Whether the option existed (removed). */
  async remove(id: string): Promise<boolean> {
    await this.load();
    const n = this.list.length;
    this.list = this.list.filter((x) => x.id !== id);
    if (n === this.list.length) return false;
    await this.save();
    return true;
  }
}
