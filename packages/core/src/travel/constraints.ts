/**
 * The natural language parsing engine for dynamic trip constraints (research: Public Transport MCP,
 * 2026-12-01): the user says how the trip is allowed to work and this turns the sentence into a
 * structured, checkable description — "יש לי טרמפ של 10 דקות מהמוצא, ומישהו יכול לאסוף אותי ברדיוס של
 * 15 דקות מהיעד — מצא את תחנת ההחלפה האופטימלית".
 *
 * A constraint is dynamic: it comes from the sentence of this trip, not from a fixed settings page.
 * One pass over the text (Hebrew and English, right to left too) finds a start, a destination, the
 * pick-up and drop-off around them (a time window of walking or driving, or a distance radius, or at a
 * named stop), walking legs, the modes the user wants or refuses, the parts of the day, and access
 * needs. Pure: no network, no model, no clock — tests give the sentence and the clock and read back
 * what it meant. What it does not understand is never guessed; it is left out, and
 * {@link constraintsText} says nothing about it.
 */

/** A point named in the sentence: where the trip starts, where it ends, or a spot to meet a car. */
export interface Endpoint {
  /** The place as the user said it (an address, a stop, a city) with the sentence's own words. */
  place: string;
  /** The user's name for this spot: `origin` (where the trip starts) or `destination` (where it ends). */
  role: "origin" | "destination";
  /** Minutes the user may walk here (their own legs, or any walking to reach this spot), `undefined` when not said. */
  walkMin?: number;
  /** Minutes the user may ride here (a lift, a taxi, the transfer ride), `undefined` when not said. */
  rideMin?: number;
  /** Minutes inside a car already waiting here (a shared ride window), `undefined` when not said. */
  carMin?: number;
  /** Kilometres the user may cover here, `undefined` when not said. */
  radiusKm?: number;
  /** Where a radius or a time window is measured from, in Hebrew or English (e.g. `תחנת סבידור`), `undefined` when measured at the endpoint itself. */
  near?: string;
}

/** One way of getting around that the sentence names: wanted, refused, or the user says the clock runs on it. */
export interface ModeUse {
  /** The transport, as the user said it: `bus`, `train`, `taxi`, `scooter`, `walk`, `car`. */
  mode: string;
  /** What the sentence asks: `prefer` (wanted), `avoid` (refused), or `time` (a budget like "20 דקות באוטובוס"). */
  use: "prefer" | "avoid" | "time";
  /** With `time`: the minutes the user allows for this mode here. */
  minutes?: number;
}

/** Parts of the day and hours the trip must fit. */
export interface When {
  /** The part of the day, as the user said it: `morning`, `evening`, `night`, `rush hour`. */
  dayPart?: string;
  /** Local time of day, `HH:MM`. */
  at?: string;
  /** A time window, `from` ≤ time ≤ `until`, `HH:MM`. */
  from?: string;
  until?: string;
}

/** One dynamic constraint of a trip, parsed out of the sentence. */
export type Constraint =
  /** Where the trip starts. */
  | { kind: "origin"; endpoint: Endpoint }
  /** Where the trip ends. */
  | { kind: "destination"; endpoint: Endpoint }
  /** A part of the day or an hour window the trip fits in. */
  | { kind: "when"; when: When }
  /** A way of getting around, wanted or refused. */
  | { kind: "mode"; use: ModeUse }
  /** The user needs a lift: the trip must have someone who can pick them up or drop them. */
  | { kind: "needs-ride" }
  /** Getting on or off the vehicle must be possible without steps: the user cannot climb. */
  | { kind: "step-free-access" };

/** What {@link parseConstraints} gives back: the constraints it understood, and the raw text. */
export interface ParsedConstraints {
  /** The user's sentence, exactly as it came. */
  text: string;
  /** Everything the engine understood, in the sentence's order. */
  constraints: Constraint[];
}

/** The constraint kinds a parsed list is checked for, in the order they are reported. */
const KIND_ORDER = ["origin", "destination", "when", "mode", "needs-ride", "step-free-access"] as const;

/** How long one time or distance budget may be. A "טרמפ של 10 דקות" is a real window, "两个小时" is a typo. */
const CAP = { min: 480, km: 200 } as const;

const has = (v: unknown): v is string => typeof v === "string" && !!v.trim();

/** Hebrew letters (the string is RTL, so `[֐-׿]` is written `[\u0590-\u05ff]`). */
const HE = /[\u0590-\u05ff]/;
/** The numerals the sentence may hold: western digits, Arabic-Indic and Hebrew. */
const NUMS = "0-9\u0660-\u0669\u0590-\u05ff";
/** One number: digits, or a digit word (five / חמש). An empty pattern group means "five", which reads as `""`. */
const N = (w: string) => `(?:([${NUMS}]*)\\s*(?:${w}|[${NUMS}])+)`;

/** A unit of time, as the sentence spells it: minutes, hours, a quarter of an hour, half an hour. */
const T = "(?:\u05d9\u05e6\u05d5\u05e7\u05d5\u05ea|\u05e6\u05e7\u05d4|\u05e9\u05e2\u05d5\u05ea|\u05e9\u05e2\u05d4|minutes?|mins?|minutes?|\\bm\\b|hours?|hrs?|\\bh\\b|quarters? of an hour|quarter)";
/** A quarter of an hour: spoken much more than it is written. */
const Q = "(?:\u05e8\u05d1\u05e2\u05d9\u05d9\u05d4|a quarter(?: of an hour)?)";
/** Half an hour. */
const H2 = "(?:\u05d7\u05e6\u05d9|\u05d7\u05e6\u05d9\u05d9\u05dd|half an hour)";
/** A unit of distance: kilometres or metres. */
const K = "(?:\u05e7\u05de|\u05e7\u05de\u2019|\u05e7\u05de\u05e8|\u05e7\u05e4\u05e8|kilometers?|kilometres?|\\bkm\\b|meters?|metres?|\\bm\\b)";
/** Hours on the clock, `HH:MM` or `H`/`H MM`. */
const AT = "([01]?\\d|2[0-3])(?::([0-5]\\d))?";

/** A place's own words: letters (both alphabets), apostrophes and dashes — never a digit, a unit or a comma. */
const WORD = String.raw`[\p{L}][\p{L}\p{M}'’\-\s]*`;

/** Hebrew carries its prefixes on the word (מתחנת = מ + תחנת), so an optional prefix comes before the pattern. */
const pre = (p: string, body: string) => `(?:${p})${body}`;

/** The words that may stand between the pattern and the place name, so a place still starts after them. */
const GAP = String.raw`[\s,]*`;
/** A pattern that must not be followed by its own continuation (or a letter): "עשרה" is not the ten in "עשר דקות". */
const noTail = (p: string) => new RegExp(p + String.raw`(?![\p{L}\p{M}])`, "u");

/**
 * The word for "from": Hebrew `מ\u05b0` and its forms keep the dagesh off the pattern, English after a space or
 * `from`/`out of`, and backticks.
 */
const FROM = String.raw`(?:\u05de[\u05b0\u05bc]?(?:\u05d0\u05d5\u05ea\u05d5|\u05e6\u05d9\u05d0|\u05e9\u05dd|\u05d4\u05e6\u05d0)?|(?:^|[\s,])from\s|[\s,]out of\s|`) + GAP;
/** The word for "to": Hebrew `ל`, English `to`/`into`, and backticks. */
const TO = String.raw`(?:\u05dc|[\s,]to\s|[\s,]into\s|`) + GAP;
/** A named spot is reached without a connector in Hebrew ("תחנת סבידור") and with a connector in English. */
const AT_WORD = String.raw`(?:[\s,]at\s|[\s,]by\s|[\s,]near\s|[\s,]from\s|[\s,]to\s|`) + GAP;
/** The middle of the sentence may carry its own punctuation, dashes included. */
const MID = String.raw`[\s,\u2014\u2013\u2019']*`;
/** A connector a place stands after (a route's start), in Hebrew prefixes and English words. */
const PRE = String.raw`(?:[\s,]from\s|[\s,]at\s|[\s,]starting (?:at|from|in)\s|[\s,]leaving (?:from|at)\s|[\s,]begin(?:ning)? (?:at|from)\s|\u05de[\u05b0\u05bc]?\u05d0\u05d7\u05e8|\u05de[\u05b0\u05bc]?\u05d1\u05d9\u05ea|\u05de[\u05b0\u05bc]?\u05e6\u05d9\u05d0|\u05de[\u05b0\u05bc]?\u05e7\u05d9\u05d9\u05d1|\u05de[\u05b0\u05bc]?\u05e2\u05d9\u05e6\u05d0|\u05de[\u05b0\u05bc]?\u05d9\u05e6\u05d0|\u05de[\u05d1\u05e8\u05e5]?\u05d1\u05d1\u05e7\u05e8|\u05de[\u05d1\u05e8\u05e5]?\u05d1\u05e7\u05e8\u05d9\u05d9\u05d4|\u05de[\u05d1\u05e8\u05e5]?\u05d1\u05e7\u05d9\u05d1\u05d5\u05e9|\u05de[\u05d1\u05e8\u05e5]?\u05d1\u05ea\u05d7\u05e0\u05d4)`;

/** The spellings of every transport the sentence may name: pattern → the name {@link parseConstraints} reports. */
const MODE_WORDS: ReadonlyArray<readonly [string, string]> = [
  [String.raw`\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1|\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1\u05d9\u05dd|\u05d0\u05d9\u05d8\u05d5\u05d1\u05d5\u05e1|\u05d0\u05d9\u05d8\u05d5\u05d1\u05d5\u05e1\u05d9\u05dd|\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1\u05d9\u05d8|\u05d9\u05ea\u05e8\u05d5\u05d1\u05d5\u05e1|\u05d9\u05ea\u05e8\u05d5\u05d1\u05d5\u05e1\u05d9\u05dd|\u05e2\u05dd \u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1|\u05d1\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1|\u05d1\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1\u05d9\u05dd|\\b(?:public )?buses?\\b|\b(?:on an? )?bus\b|\bby bus\b|\bon the bus\b|\bin a bus\b|\bin the bus\b|\bus\b`,"bus"],
  [String.raw`\u05e8\u05db\u05d1\u05ea|\u05e8\u05db\u05d1\u05d5\u05ea|\u05e8\u05db\u05d1\u05ea|\u05de\u05e8\u05db\u05d1\u05ea|\u05de\u05e8\u05db\u05d1\u05d5\u05ea|\u05e2\u05dd \u05e8\u05db\u05d1\u05ea|\u05d1\u05e8\u05db\u05d1\u05d4|\u05d1\u05e8\u05db\u05d1\u05d5\u05ea|\btrains?\b|\bby train\b|\bon the train\b|\bin the train\b|\brail\b`,"train"],
  [String.raw`\u05de\u05e1\u05d9\u05e4\u05d9\u05d7|\u05de\u05e1\u05d9\u05e4\u05d9\u05e6\u05d9\u05dd|\u05de\u05e1\u05d9\u05e4\u05d9\u05e7|\u05de\u05e1\u05d9\u05e4\u05d9\u05e7\u05d9\u05dd|\u05ea\u05e9\u05d9\u05d9\u05e8|\u05ea\u05e9\u05d9\u05d9\u05e8\u05d9\u05dd|\u05e2\u05dd \u05de\u05e1\u05d9\u05e4\u05d9\u05d7|\b(?:uber|lyft|taxicabs?|cabs?|taxis?)\b|\bby taxi\b|\bby cab\b|\bin a taxi\b|\bcalling a cab\b`,"taxi"],
  [String.raw`\u05e7\u05d5\u05e8\u05e7\u05d9\u05e0\u05d8|\u05e7\u05d5\u05e8\u05e7\u05d9\u05e0\u05d8\u05d9\u05dd|\u05e7\u05d5\u05e8\u05e7\u05d9\u05e0\u05d8\u05d9\u05e7|\u05e7\u05d5\u05e8\u05e7\u05d9\u05e7|\u05e7\u05d5\u05e8\u05e7\u05d9\u05e7\u05d9\u05dd|\b(?:kick\s?bikes?|e-?scooters?|trottinettes?|electric scooters?)\b`,"scooter"],
  [String.raw`\u05e8\u05db\u05d1|\u05e8\u05db\u05d1\u05d9\u05dd|\u05e8\u05db\u05d1\u05d9\u05e7|\u05e8\u05db\u05d1\u05e7\u05d9\u05dd|\u05d1\u05e8\u05db\u05d1|\u05d1\u05e8\u05db\u05d1\u05d9\u05dd|\bwalking\b|\bwalks?\b|\bon foot\b|\bby foot\b`,"walk"],
  [String.raw`\u05de\u05db\u05d5\u05e9\u05d7|\u05de\u05db\u05d5\u05e9\u05d7\u05d9\u05dd|\u05de\u05db\u05d5\u05e9\u05d7\u05d9\u05e7|\u05de\u05db\u05d5\u05e9\u05e7|\u05de\u05db\u05d5\u05e9\u05e7\u05d9\u05dd|\u05e2\u05dd \u05de\u05db\u05d5\u05e9\u05d7|\b(?:self-?driving|my own car)\b`,"car"],
  [String.raw`\u05e7\u05d5\u05e8\u05e7\u05d9\u05e0\u05d8 \u05d7\u05e9\u05de\u05df|\u05e7\u05d5\u05e8\u05e7\u05d9\u05e7 \u05d7\u05e9\u05de\u05df|\be-?bikes?\b|\bbike-?share\b`,"ebike"],
];

/** Every unit the sentence may use, for the words a budget's unit may be spelled with. */
const UNIT = "(?:\u05d9\u05e6\u05d5\u05e7\u05d5\u05ea|\u05e6\u05e7\u05d4|\u05e9\u05e2\u05d5\u05ea|\u05e9\u05e2\u05d4|\u05e7\u05de|\u05e7\u05de\u2019|\u05e7\u05de\u05e8|\u05e7\u05e4\u05e8|minutes?|mins?|\\bm\\b|hours?|hrs?|\\bh\\b|kilometers?|kilometres?|\\bkm\\b|meters?|metres?)";

/** A sentence holding nothing this engine understands (`undefined` for an empty or blank sentence). */
export const NO_CONSTRAINTS =
  "No constraint found: say where the trip starts and ends, how far you may walk or ride to the pick-up or drop-off (\"טרמפ של 10 דקות מהמוצא\", \"נוסף ברדיוס של 15 דקות מהיעד\"), when it runs, and which transport to prefer or avoid.";

/** Cuts one place name off a sentence at a connector the pattern ends with. */
function placeOf(input: string, prefix: string, start: number, conn: string): string {
  const rest = input.slice(start);
  const connIdx = rest.indexOf(conn);
  const end = connIdx < 0 ? rest.length : connIdx;
  const place = connIdx < 0 ? rest : rest.slice(0, connIdx);
  return place.trim() || rest.slice(0, Math.max(end, 1)).trim();
}

/** The `HH:MM` the sentence gives (the minute part only matters when it was written). */
function timeOf(h: string | undefined, m: string | undefined): string | undefined {
  if (h === undefined) return undefined;
  return `${h.padStart(2, "0")}:${(m ?? "0").padStart(2, "0")}`;
}

/** How many minutes or kilometres the sentence's number stands for: a numeral, a digit word, or a quarter/half. */
function amountOf(match: RegExpExecArray, index: number, mult: number, fallback: number, spoken?: "q" | "h"): number | undefined {
  const raw = (match[index] ?? "").replace(/[^\d\u0660-\u0669\u0590-\u05ff]/gu, "");
  const word: Record<string, number> = { "\u05d0\u05d7\u05d3": 1, "\u05e9\u05e0\u05d9\u05d9\u05dd": 2, "\u05e9\u05dc\u05d5\u05e9": 3, "\u05d0\u05e8\u05d1\u05e2\u05d4": 4, "\u05d7\u05de\u05e9": 5, "\u05e9\u05e1": 6, "\u05e9\u05d1\u05e2": 7, "\u05e9\u05de\u05d9\u05e0\u05d9": 8, "\u05ea\u05e9\u05e2": 9, "\u05e2\u05e9\u05e8": 10, "\u05d0\u05d7\u05d3 \u05e2\u05e9\u05e8": 11, "\u05e9\u05e0\u05d9\u05d9\u05dd \u05e2\u05e9\u05e8": 12, "\u05d0\u05d7\u05d3\u05d5\u05ea \u05e2\u05e9\u05e8": 20, "\u05e9\u05dc\u05d5\u05e9 \u05e2\u05e9\u05e8": 30, "\u05e7\u05e8\u05d1\u05e2\u05d9\u05d9\u05d4": 15, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12, "twenty": 20, "thirty": 30, "quarter": 15 };
  const dig = parseInt(raw, 10);
  const n = raw ? (Number.isNaN(dig) ? word[raw] ?? fallback : dig) : word[(match[index] ?? "").trim().toLowerCase()] ?? fallback;
  const v = spoken === "q" ? 15 : spoken === "h" ? 30 : n * mult;
  return Number.isFinite(v) ? v : undefined;
}

/**
 * Reads one budget out of a match: the minutes or kilometres a place allows, with its own number, unit and
 * connector already consumed by the pattern that matched.
 *
 * @param input - The whole sentence.
 * @param m - The match of the pattern that named the budget.
 * @param i - Where the number's group starts inside the match.
 * @param ctx - What the budget belongs to: its role, the words before it, and whether the number is spoken.
 * @returns The budget's amount and unit, or nothing when the words hold no number at all.
 */
function budgetOf(input: string, m: RegExpExecArray, i: number, ctx: { role: Endpoint["role"]; prefix?: string; spoken?: "q" | "h" }): { role: Endpoint["role"]; prefix?: string; km?: number; min?: number } | undefined {
  // The place name is everything after this pattern, up to the next connector the whole sentence uses as a separator.
  const stop = /(\u2014|\u2013|\u05d5|\u05d1\u05d1\u05d9\u05df|\u05d1\u05d9\u05df|\u05d1\u05d0\u05e9\u05d7\u05e8|\u05d1\u05e2\u05d3|\u05d1\u05e2\u05d1\u05e8|\u05d1\u05d0\u05d9\u05e8|\u05d1\u05e7\u05e8\u05d1|\u05d1\u05d0\u05d9\u05e9\u05d5\u05e8|\u05d1\u05d9\u05e6\u05d0|\u05dc\u05e6\u05d9\u05d0|\u05d1\u05d7\u05e6\u05d4|\u05d1\u05e6\u05e2\u05d3|\u05d0\u05d7\u05e8 \u05db\u05da|\bthen\b|\bbefore\b|\bby\b|\bwith\b|\band\b|\bthe destination\b)/iu.exec(input.slice(m.index + m[0].length));
  const end = m.index + m[0].length + (stop ? stop.index : input.length - m.index - m[0].length);
  const place = input.slice(m.index + m[0].length, end).trim().replace(/^[\s,\u2014\u2013]+/, "");
  const unit = (m[i + 1] ?? "").toLowerCase();
  const q = /רבע|quarter/.test(unit);
  const h = /^(\u05d7\u05e6\u05d9|\u05d7\u05e6\u05d9\u05d9\u05dd|half)/.test(unit);
  const km = /km|kilomet|\u05e7\u05de|\u05e7\u05e4\u05e8/.test(unit);
  const n = amountOf(m, i, km ? 1 : 1, km ? 1 : 10, q ? "q" : h ? "h" : undefined);
  if (n === undefined) return undefined;
  return { role: ctx.role, ...(ctx.prefix ? { prefix: ctx.prefix } : {}), ...(km ? { km: n } : { min: n }) , place };
}

/** The stop words a place never begins with (Hebrew and English), so "לאוטובוס" does not become a place `אוטובוס`. */
const LEAD = String.raw`(?:\u05dc\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1|\u05dc\u05d0\u05d5\u05d8\u05d5\u05d1\u05d5\u05e1\u05d9\u05dd|\u05dc\u05e8\u05db\u05d1|\u05dc\u05e8\u05db\u05d1\u05d9\u05dd|\u05dc\u05de\u05e1\u05d9\u05e4\u05d9\u05d7|\u05dc\u05de\u05e1\u05d9\u05e4\u05d9\u05e6\u05d9\u05dd|\u05dc\u05e7\u05d5\u05e8\u05e7\u05d9\u05e0\u05d8|\u05dc\u05de\u05db\u05d5\u05e9\u05d7|\u05dc\u05de\u05e6\u05e2\u05d3|\u05dc\u05e6\u05e2\u05d3|\u05de\u05d0\u05d7\u05e8|\u05de\u05d1\u05d9\u05df|\u05de\u05e6\u05d9\u05d0|\u05de\u05e6\u05e2\u05d3|\u05de\u05e7\u05d5\u05de\u05d4|\u05de\u05d9\u05e8\u05d9\u05d7|\u05e2\u05dd|\u05e2\u05dd \u05d4|\u05d4\u05d9\u05d5|\u05d1\u05d9\u05df|\u05dc\u05e6\u05d9|\u05dc\u05e7\u05e8\u05d1|\u05d1\u05d0\u05d9\u05e8|\u05d1\u05d1\u05d9\u05df|\u05d1\u05d9\u05df|\u05d1\u05d0\u05e9\u05d7\u05e8|\u05d1\u05d7\u05e6\u05d4|\u05d1\u05e6\u05e2\u05d3|\u05d1\u05d0\u05d9\u05e9\u05d5\u05e8|\u05d1\u05e7\u05e8\u05d1|\u05d1\u05e2\u05d1\u05e8|\u05d1\u05e2\u05d1\u05e8\u05d9\u05dd|\u05d9\u05e6\u05d0|\u05d9\u05e6\u05d9\u05d0|\u05de\u05e6\u05e2\u05d3|\u05d1\u05d1\u05d9\u05df|\u05e9\u05dc|\u05e9\u05dc\u05d4|\u05d1\u05e2\u05d3|\u05d1\u05d9\u05e6\u05d0|\u05d1\u05d9\u05e6\u05d9\u05d0|\u05d1\u05d0\u05d9\u05e8|\u05d1\u05e7\u05e8\u05d1|\u05dc\u05e6\u05d9|\u05dc\u05e7\u05e8\u05d1|\u05d9\u05d5\u05dd|\u05de\u05d5\u05dc|\u05de\u05d9\u05d9\u05d3\u05d9|\u05d1\u05d9\u05d9\u05e0\u05d9|\u05d9\u05e6\u05d0|\u05d9\u05e6\u05d9\u05d0|\u05d0\u05d7\u05e8|\u05d0\u05d7\u05e8 \u05db\u05db\u05df|\u05d0\u05d7\u05e8 \u05db\u05db\u05df|\u05dc\u05e4\u05e0\u05d9|\u05d1\u05e7\u05e8\u05d1|\u05d9\u05d5\u05dd|\u05d1\u05d9\u05e6\u05d0|\u05dc\u05e6\u05d9|\u05de\u05e6\u05d9|\u05d1\u05d2\u05dc\u05d9\u05dd|\u05d1\u05d2\u05dc\u05d9\u05dd|\u05de\u05e2\u05dc\u05d4|\u05de\u05e2\u05dc\u05d4|\u05de\u05d7\u05d5\u05e5|\u05de\u05d7\u05d5\u05e5|\u05e2\u05dd \u05d4|\u05d1\u05d4|\u05dc\u05d4|\u05d1\u05d4|\u05de\u05d4|\u05de\u05d4 \u05e2\u05d5\u05d3|\u05d1\u05e2\u05d5\u05d3|\u05d1\u05d1\u05d9\u05df|\u05de\u05d1\u05d9\u05df|\u05de\u05d9\u05d9\u05d3\u05d9|\u05de\u05d9\u05d9\u05d9|\u05de\u05e6\u05d9\u05e6\u05d4|\u05e2\u05dd|\u05e9\u05dc|\u05e9\u05dc\u05d4|\u05d9\u05d5\u05dd|\u05de\u05d5\u05dc|\u05e2\u05dd \u05d4|\u05d1\u05d0\u05d9\u05e8|\u05d1\u05d1\u05d9\u05df|\u05dc\u05e6\u05d9|\u05dc\u05e7\u05e8\u05d1|\u05de\u05e6\u05d9|\u05de\u05e7\u05d5\u05de\u05d4|\u05de\u05d9\u05e8\u05d9\u05d7|\u05d1\u05d2\u05dc\u05d9\u05dd|\u05e2\u05dd|\u05e9\u05dc|\u05d1\u05d1\u05d9\u05df|\u05de\u05d1\u05d9\u05df|\u05dc\u05e6\u05d9|\u05dc\u05e7\u05e8\u05d1|\u05de\u05e6\u05d9|\u05de\u05d7\u05d5\u05e5|\u05e2\u05dd|\u05e9\u05dc|\u05d1\u05d0\u05d9\u05e8|\u05d1\u05d1\u05d9\u05df|\u05dc\u05e6\u05d9|\u05dc\u05e7\u05e8\u05d1|\u05de\u05e6\u05d9|\u05de\u05d7\u05d5\u05e5|\u05d1\u05d2\u05dc\u05d9\u05dd|\u05d1\u05e2\u05d5\u05d3|at|in|on|from|to|into|of|the|a|an|my|our|by|with|and|or|near|around|start|starting|leaving|begin|beginning|destination|origin|then|before|after|only|no|not|do|don't|cannot|can't|can|could|must|prefer|avoid|use|rush|hour|hours|morning|evening|night|noon|midday|time|barrier-free|accessible|access|step-free|car|bus|train|taxi|scooter|bike|bicycle|walk|foot|ride|lift|lifts|meet|meets|meet me|pickup|drop[- ]?off|radius|minutes?|min|mins|hours?|hr|hrs|kilometers?|kilometres?|km|meters?|metres?|m\b|away|from|via|between|window|within|window of|';

/**
 * Every match of one pattern in the sentence, never overlapping: a place is not read twice by two patterns.
 *
 * @param input - The sentence.
 * @param re - The pattern to apply.
 * @param on - What to do with each match; its return value is collected.
 * @returns Everything `on` returned, in the order the matches appear.
 */
function scan<T>(input: string, re: RegExp, on: (m: RegExpExecArray) => T | undefined): T[] {
  const out: T[] = [];
  const taken: Array<[number, number]> = [];
  const r = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
  let m: RegExpExecArray | null;
  while ((m = r.exec(input))) {
    const a = m.index;
    const b = m.index + m[0].length;
    if (b === a) { r.lastIndex = a + 1; continue; }
    if (taken.some(([x, y]) => a < y && x < b)) continue;
    taken.push([a, b]);
    const v = on(m);
    if (v !== undefined) out.push(v);
  }
  return out.sort((p, q) => p.from - (q as { from: number }).from) as T[];
}
