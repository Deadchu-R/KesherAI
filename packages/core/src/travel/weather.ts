import { arr, obj, str, type HttpFetch } from "./types.js";

/**
 * The weather of a trip from Open-Meteo (free, no key, CC BY 4.0: "Weather data by Open-Meteo.com"), for the Travel
 * page's "best option": the forecast when the whole trip is within the next 16 days, otherwise the average of the same
 * days in the last three years from the historical archive (a climate guess, said as such). Only the place's
 * coordinates and the dates are sent: no user data. The place comes from a small table of common destinations, or from
 * Open-Meteo's geocoding of the city's name. Everything is cached for a day in memory.
 */

export const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
export const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";
export const GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search";
/** Open-Meteo forecasts this many days ahead (today included). */
export const FORECAST_DAYS = 16;
/** Years of history averaged for a trip further away. */
export const CLIMATE_YEARS = 3;
/** Longest stretch of a trip that is scored (a longer trip is scored on its first two weeks). */
export const MAX_TRIP_DAYS = 14;
/** What the page must show beside a weather score (the licence asks for it). */
export const WEATHER_CREDIT = "Weather data by Open-Meteo.com";
const TTL_MS = 24 * 3600_000;
const DAY_MS = 86_400_000;

/**
 * Common destinations (IATA airport or city codes) → [latitude, longitude], so most searches need no geocoding call.
 * City-level accuracy is enough for a weather score.
 */
export const PLACES: Readonly<Record<string, readonly [number, number]>> = {
  TLV: [32.01, 34.89], ETM: [29.73, 35.01], ROM: [41.9, 12.5], FCO: [41.8, 12.24], CIA: [41.8, 12.59], MIL: [45.46, 9.19], MXP: [45.63, 8.72], BGY: [45.67, 9.7],
  VCE: [45.5, 12.35], NAP: [40.88, 14.29], BLQ: [44.53, 11.29], FLR: [43.81, 11.2], PSA: [43.68, 10.39], CTA: [37.47, 15.07], PMO: [38.18, 13.1], ATH: [37.94, 23.94],
  SKG: [40.52, 22.97], HER: [35.34, 25.18], RHO: [36.4, 28.09], CFU: [39.6, 19.91], JTR: [36.4, 25.48], JMK: [37.44, 25.35], LCA: [34.88, 33.63], PFO: [34.72, 32.49],
  IST: [41.26, 28.74], SAW: [40.9, 29.31], AYT: [36.9, 30.8], ADB: [38.29, 27.16], DLM: [36.71, 28.79], BJV: [37.25, 27.66], TBS: [41.67, 44.95], BUS: [41.61, 41.6],
  EVN: [40.15, 44.4], GYD: [40.47, 50.05], LON: [51.51, -0.13], LHR: [51.47, -0.45], LGW: [51.15, -0.18], STN: [51.89, 0.24], LTN: [51.87, -0.37], MAN: [53.35, -2.27],
  EDI: [55.95, -3.37], DUB: [53.42, -6.27], PAR: [48.86, 2.35], CDG: [49.01, 2.55], ORY: [48.72, 2.38], BVA: [49.45, 2.11], NCE: [43.66, 7.21], MRS: [43.44, 5.22],
  LYS: [45.73, 5.08], BCN: [41.3, 2.08], MAD: [40.47, -3.56], AGP: [36.67, -4.5], PMI: [39.55, 2.74], VLC: [39.49, -0.48], SVQ: [37.42, -5.9], LIS: [38.77, -9.13],
  OPO: [41.24, -8.68], FAO: [37.01, -7.97], FNC: [32.69, -16.77], AMS: [52.31, 4.76], BRU: [50.9, 4.48], CRL: [50.46, 4.45], BER: [52.36, 13.5], MUC: [48.35, 11.79],
  FRA: [50.04, 8.56], DUS: [51.29, 6.77], HAM: [53.63, 9.99], VIE: [48.11, 16.57], ZRH: [47.46, 8.55], GVA: [46.24, 6.11], PRG: [50.1, 14.26], BUD: [47.44, 19.26],
  WAW: [52.17, 20.97], KRK: [50.08, 19.78], OTP: [44.57, 26.09], SOF: [42.7, 23.41], VAR: [43.23, 27.83], BEG: [44.82, 20.31], ZAG: [45.74, 16.07], SPU: [43.54, 16.3],
  DBV: [42.56, 18.27], TIV: [42.4, 18.72], TGD: [42.36, 19.25], TIA: [41.41, 19.72], CPH: [55.62, 12.65], ARN: [59.65, 17.92], OSL: [60.19, 11.1], HEL: [60.32, 24.96],
  KEF: [63.98, -22.61], RIX: [56.92, 23.97], VNO: [54.63, 25.29], TLL: [59.41, 24.83], MLA: [35.86, 14.48], DXB: [25.25, 55.36], AUH: [24.43, 54.65], AMM: [31.72, 35.99],
  CAI: [30.12, 31.41], SSH: [27.98, 34.39], RAK: [31.61, -8.04], CMN: [33.37, -7.59], NYC: [40.71, -74.0], JFK: [40.64, -73.78], EWR: [40.69, -74.17], MIA: [25.79, -80.29],
  LAX: [33.94, -118.41], SFO: [37.62, -122.38], YYZ: [43.68, -79.63], BKK: [13.69, 100.75], HKT: [8.11, 98.31], DEL: [28.56, 77.1], BOM: [19.09, 72.87], GOI: [15.38, 73.83],
  NRT: [35.77, 140.39], HND: [35.55, 139.78], TYO: [35.68, 139.69], SIN: [1.36, 103.99], MLE: [4.19, 73.53], SEZ: [-4.67, 55.52], ZNZ: [-6.22, 39.22], CPT: [-33.97, 18.6],
};

/** A place for the weather. */
export interface Place {
  lat: number;
  lon: number;
}

/** One day of weather: the highest temperature (°C) and the rain (mm). */
export interface DayWeather {
  tmax: number;
  rain: number;
}

/** The weather of a trip as the page shows it. */
export interface TripWeatherSummary {
  /** "forecast": Open-Meteo's forecast; "climate": the same days averaged over past years (a guess from history). */
  kind: "forecast" | "climate";
  /** 0 (bad) - 100 (great). */
  score: number;
  /** Average daily high, °C, rounded. */
  tempMax: number;
  /** Days with at least 1 mm of rain (averaged over the years for "climate", rounded). */
  rainyDays: number;
  /** Days scored. */
  days: number;
}

/**
 * The comfort of one day, 0-1: the high temperature is best at 21-28 °C and falls off to 0 at 8 °C and at 38 °C; a wet
 * day (≥ 1 mm) loses up to half, more for heavy rain (≥ 10 mm).
 *
 * @param d - The day.
 */
export function dayScore(d: DayWeather): number {
  const t = d.tmax;
  const warm = t >= 21 && t <= 28 ? 1 : t < 21 ? Math.max(0, (t - 8) / 13) : Math.max(0, (38 - t) / 10);
  const wet = d.rain < 1 ? 0 : Math.min(1, 0.6 + d.rain / 25);
  return warm * (1 - 0.5 * wet);
}

/**
 * Scores a run of days.
 *
 * @param days - The days (nothing for a day with no data).
 * @param kind - Forecast or climate.
 * @param years - For climate: how many years the days span, so `rainyDays` is per trip, not summed.
 * @returns The summary, or undefined with no day.
 */
export function weatherScore(days: readonly DayWeather[], kind: TripWeatherSummary["kind"], years = 1): TripWeatherSummary | undefined {
  if (!days.length) return undefined;
  const avg = days.reduce((a, d) => a + dayScore(d), 0) / days.length;
  const tmax = days.reduce((a, d) => a + d.tmax, 0) / days.length;
  const n = Math.max(1, years);
  return { kind, score: Math.round(avg * 100), tempMax: Math.round(tmax), rainyDays: Math.round(days.filter((d) => d.rain >= 1).length / n), days: Math.round(days.length / n) };
}

/** @returns "YYYY-MM-DD" plus `n` days. */
const plus = (day: string, n: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
/** @returns The same day `years` years earlier (29 Feb → 1 Mar). */
const yearsBack = (day: string, years: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() - years);
  return d.toISOString().slice(0, 10);
};

/**
 * Which days to score and where to ask: the forecast when the trip ends within the forecast's reach, else the archive.
 *
 * @param start - First day of the trip.
 * @param end - Last day (the return day; for a one-way, the caller passes a week).
 * @param today - Today, "YYYY-MM-DD".
 * @returns The kind and the [start, end] ranges to ask (one for a forecast, one per past year for climate).
 */
export function weatherPlan(start: string, end: string, today: string): { kind: TripWeatherSummary["kind"]; ranges: Array<[string, string]> } {
  const last = end < start ? start : end > plus(start, MAX_TRIP_DAYS - 1) ? plus(start, MAX_TRIP_DAYS - 1) : end;
  if (start >= today && last <= plus(today, FORECAST_DAYS - 1)) return { kind: "forecast", ranges: [[start, last]] };
  // The archive lags a few days, so a trip that already started (or is very close) still uses full past years.
  return { kind: "climate", ranges: Array.from({ length: CLIMATE_YEARS }, (_, i) => [yearsBack(start, i + 1), yearsBack(last, i + 1)] as [string, string]) };
}

/** @returns The days of an Open-Meteo `daily` answer (a day missing either value is left out). */
export function parseDaily(raw: unknown): DayWeather[] {
  const daily = obj(obj(raw).daily);
  const t = arr(daily.temperature_2m_max);
  const r = arr(daily.precipitation_sum);
  const out: DayWeather[] = [];
  for (let i = 0; i < t.length; i++) {
    const tmax = t[i];
    const rain = r[i];
    if (typeof tmax === "number" && Number.isFinite(tmax) && typeof rain === "number" && Number.isFinite(rain)) out.push({ tmax, rain });
  }
  return out;
}

/** The weather lookups for trips (one instance per server; cached in memory for a day). */
export class TripWeather {
  private readonly cache = new Map<string, { at: number; value: unknown }>();

  /**
   * @param http - `fetch` (a fake in tests).
   * @param now - The clock, ms (tests).
   */
  constructor(private readonly http: HttpFetch, private readonly now: () => number = Date.now) {}

  /** A cached value, or the job's result kept for a day (a failure is not kept). */
  private async cached<T>(key: string, job: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && this.now() - hit.at < TTL_MS) return hit.value as T;
    const value = await job();
    if (this.cache.size > 300) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { at: this.now(), value });
    return value;
  }

  /** GETs JSON from Open-Meteo. @throws When the answer is not ok. */
  private async get(url: string, signal?: AbortSignal): Promise<unknown> {
    const res = await this.http(url, { headers: { Accept: "application/json" }, ...(signal ? { signal } : {}) });
    if (!res.ok) throw new Error(`Open-Meteo: HTTP ${res.status}`);
    return res.json();
  }

  /**
   * Where a destination is: the table for a known code, else Open-Meteo's geocoding of the city's name (or the code).
   *
   * @param code - The IATA code of the destination.
   * @param city - The city's name, when the user gave one.
   * @param signal - Stops the request.
   * @returns The place, or undefined when it cannot be found.
   */
  async place(code: string, city?: string, signal?: AbortSignal): Promise<Place | undefined> {
    const known = PLACES[code.toUpperCase()];
    if (known) return { lat: known[0], lon: known[1] };
    const name = (city || code).trim().slice(0, 60);
    if (name.length < 2) return undefined;
    return this.cached(`geo|${name.toLowerCase()}`, async () => {
      const j = await this.get(`${GEOCODE_URL}?${new URLSearchParams({ name, count: "1", format: "json" })}`, signal);
      const first = obj(arr(obj(j).results)[0]);
      const lat = Number(first.latitude);
      const lon = Number(first.longitude);
      return Number.isFinite(lat) && Number.isFinite(lon) && str(first.name) ? { lat, lon } : undefined;
    });
  }

  /**
   * The weather score of a trip.
   *
   * @param p - Where.
   * @param start - First day.
   * @param end - Last day.
   * @param signal - Stops the requests.
   * @returns The summary, or undefined when Open-Meteo had no days.
   */
  async forTrip(p: Place, start: string, end: string, signal?: AbortSignal): Promise<TripWeatherSummary | undefined> {
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const plan = weatherPlan(start, end, today);
    const lat = p.lat.toFixed(2);
    const lon = p.lon.toFixed(2);
    return this.cached(`w|${lat},${lon}|${plan.kind}|${plan.ranges[0]!.join("|")}`, async () => {
      const days: DayWeather[] = [];
      for (const [a, b] of plan.ranges) {
        const q = new URLSearchParams({ latitude: lat, longitude: lon, daily: "temperature_2m_max,precipitation_sum", timezone: "auto", start_date: a, end_date: b });
        days.push(...parseDaily(await this.get(`${plan.kind === "forecast" ? FORECAST_URL : ARCHIVE_URL}?${q}`, signal)));
      }
      return weatherScore(days, plan.kind, plan.ranges.length);
    });
  }
}
