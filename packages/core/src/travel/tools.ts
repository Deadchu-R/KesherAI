import type { AgentTool } from "@kesher/agent";
import type { AskJson } from "../tool-router.js";
import type { FlightPricesQuery, FlightPricesResult, FlightPricesService } from "./flights.js";
import { flightsText, staysText } from "./format.js";
import { cleanFlightQuery, cleanStayQuery, NO_KEY_TEXT, type TravelService } from "./service.js";
import { cleanStaySearch, type StaySearchService, type StaysResult } from "./stays.js";
import { cleanTourSearch, type TourSearchService, type ToursResult } from "./tours.js";
import { isGateCall } from "../gate/gate-turn.js";
import { tripFromLink, tripFromLinkText } from "./trip-from-link.js";
import { TravelError, type FlightQuery, type HttpFetch, type StayQuery } from "./types.js";
import { MAX_POLLS_PER_DAY, MAX_WATCHES, watchLabel, type TravelWatches, type Watch } from "./watches.js";

/**
 * The chat's travel tools. Search only: no booking, no payment, ever. `travel_search_flights` and
 * `travel_search_stays` ask the providers the user has keys for (Settings › Travel); `travel_watch` and
 * `travel_watches` keep an eye on a price and tell the phone when it drops.
 */

/** The one line the model gets when these tools are offered (the group's words decide when that is). */
export const TRAVEL_NOTE =
  "Travel: for the cheapest days of a month (price calendar, split tickets, self-transfer via a hub) use flight_prices; for flights or hotels on set dates use travel_search_flights / travel_search_stays (prices come back in shekels with the original currency; ★ marks El Al, Israir, Arkia); for where to sleep (hotel, hostel, dorm, apartment; near a place or the cheapest) use stay_search, and for organized tours and places to visit use tour_search: flights, stays and tours are three separate searches, run only the one the user asked for unless they ask for more; offer travel_watch for a price alert. You only search: never book, pay or enter card details, and say so if asked to.";

/** What the tools need. */
export interface TravelToolDeps {
  service: TravelService;
  watches: TravelWatches;
  /** The month price calendar (flights.ts); without it there is no `flight_prices`. */
  flights?: FlightPricesService;
  /** Stay search by links and the private browser's first results page (stays.ts); without it there is no `stay_search`. */
  stays?: StaySearchService;
  /** Tour search the same way (tours.ts); without it there is no `tour_search`. */
  tours?: TourSearchService;
  /** HTTP fetch for `trip_from_link` (a fake in tests; the real `fetch` by default). */
  http?: HttpFetch;
  /** The local model's JSON call for `trip_from_link`; without a model it returns the text excerpt only. */
  ask?: () => AskJson | undefined;
  /** The CPU pool's gate model's JSON call: `trip_from_link` uses it when the gate itself calls the tool (gate-turn.ts). */
  gateAsk?: () => AskJson | undefined;
}

/** What `flight_prices` says without a Travelpayouts token (Hebrew and English; never asks for the key in the chat). */
export const FLIGHT_PRICES_NO_KEY =
  "לוח מחירי הטיסות צריך מפתח Travelpayouts חינמי: יש להוסיף אותו בהגדרות › נסיעות (לא בצ'אט). · The flight price calendar needs a free Travelpayouts key: add it in Settings › Travel (not in the chat).";

const CODE = /^[A-Z]{2,3}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Checks and cleans a `flight_prices` input.
 *
 * @param raw - What the model gave.
 * @param origin - The default departure airport.
 * @param now - The time, ms.
 * @returns The query.
 * @throws TravelError "bad-input" with what to fix.
 */
export function cleanFlightPricesQuery(raw: Record<string, unknown>, origin: string, now: number = Date.now()): FlightPricesQuery {
  const code = (v: unknown, what: string) => {
    const c = String(v ?? "").trim().toUpperCase();
    if (!CODE.test(c)) throw new TravelError("bad-input", `${what} must be a 2-3 letter IATA city or airport code (e.g. ROM, FCO).`);
    return c;
  };
  const month = (v: unknown, what: string) => {
    const m = String(v ?? "").trim().slice(0, 7);
    if (!MONTH.test(m)) throw new TravelError("bad-input", `${what} must be a month, YYYY-MM.`);
    return m;
  };
  const from = code(raw.from || origin, "from");
  const to = code(raw.to, "to");
  if (from === to) throw new TravelError("bad-input", "from and to are the same.");
  const m = month(raw.month, "month");
  const d = new Date(now);
  const thisMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
  if (m < thisMonth) throw new TravelError("bad-input", `${m} is in the past.`);
  const q: FlightPricesQuery = { from, to, month: m };
  if (raw.return_month) {
    const r = month(raw.return_month, "return_month");
    if (r < m) throw new TravelError("bad-input", "return_month is before month.");
    q.returnMonth = r;
  }
  if (raw.currency2) {
    const c = String(raw.currency2).trim().toUpperCase().replace(/^NIS$/, "ILS");
    if (!/^[A-Z]{3}$/.test(c)) throw new TravelError("bad-input", "currency2 must be a 3-letter currency code (ILS, EUR).");
    if (c !== "USD") q.currency2 = c;
  }
  if (Array.isArray(raw.hubs)) {
    const hubs = [...new Set(raw.hubs.map((h) => code(h, "hubs")))].filter((h) => h !== from && h !== to);
    if (hubs.length > 3) throw new TravelError("bad-input", "At most 3 hubs.");
    if (hubs.length) q.hubs = hubs;
  }
  return q;
}

/** A price with the second currency beside it ("$120 (₪438)"). */
function money(usd: number, r: FlightPricesResult): string {
  const s = r.second;
  return `$${Math.round(usd)}${s ? ` (${Math.round(usd * s.rate)} ${s.currency})` : ""}`;
}

/**
 * The short summary the model reads (the calendar and the options go to the chat surface as data).
 *
 * @param r - The result.
 * @returns A few lines.
 */
export function flightPricesText(r: FlightPricesResult): string {
  const lines: string[] = [];
  const route = `${r.from}→${r.to} ${r.month}${r.returnMonth ? `, back ${r.returnMonth}` : ""}`;
  const cur = r.second ? `USD, ${r.second.currency} at ${r.second.rate.toFixed(3)} (ECB ${r.second.date}${r.second.stale ? ", old rate" : ""})` : r.second === null ? "USD only (no exchange rate could be had)" : "USD";
  lines.push(`Flight prices ${route} (${cur}). The user sees the price calendar and the options.`);
  const days = r.calendar.out;
  if (!days.length) lines.push("No prices found for this month (the data are fares people searched lately; try another month or nearby airports).");
  else {
    const low = days.reduce((a, b) => (b.price < a.price ? b : a));
    const direct = days.filter((d) => d.direct !== null).reduce<(typeof days)[number] | undefined>((a, b) => (!a || b.direct! < a.direct! ? b : a), undefined);
    lines.push(`Cheapest day out: ${low.date} ${money(low.price, r)}${low.transfers ? `, ${low.transfers} stop(s)` : ", direct"}${direct && direct !== low ? `; cheapest direct: ${direct.date} ${money(direct.direct!, r)}` : ""}. ${days.length} days with prices.`);
  }
  r.options.slice(0, 5).forEach((o, i) => {
    const legs = o.legs.map((l) => `${l.from}→${l.to} ${l.date}${l.returnDate ? `/${l.returnDate}` : ""}`).join(" + ");
    const extra = o.kind === "self-transfer" ? ` via ${o.hub}, ${o.gapDays ? `${o.gapDays} day(s)` : `${o.gapHours} h`} in the hub, separate tickets: warn about missed connections, visa, bags` : "";
    lines.push(`${i + 1}. ${o.kind}${o.direct ? " (direct)" : ""}: ${money(o.total, r)} · ${legs}${extra}`);
  });
  if (r.stale) lines.push("Some prices are over an hour old (Travelpayouts asked to wait).");
  if (r.errors.length) lines.push(`Not found: ${r.errors.join("; ")}`);
  lines.push("Prices are a guide (fares found in the last 48 h); the airline's site has the real price. You only search: never book or pay.");
  return lines.join("\n");
}

/** What a reader-less or empty read says to the model (and so to the user), by `readNote`. */
function readNoteText(note: string, what: string): string {
  switch (note) {
    case "no-browser": return `KesherAI's private browser is not available on this computer, so only the search links are given (the user opens them); ${what} could not be read here.`;
    case "blocked": return `The site would not show its results page to the private browser (a robot check or an error), so only the links are given.`;
    case "stopped": return "The user stopped the search.";
    case "error": return "Reading the results page failed, so only the links are given.";
    default: return `No ${what} could be read from the results page, so only the links are given.`;
  }
}

/** @returns The summary of a stay search the model reads (the cards go to the chat surface as data). */
export function staysSearchText(r: StaysResult): string {
  const q = r.query;
  const lines = [`Stays in ${q.city}${q.near ? ` near ${q.near}` : q.area ? `, ${q.area}` : ""}, ${q.checkin} to ${q.checkout} (${q.nights} nights, ${q.guests} guest(s), ${q.type}${q.maxPrice ? `, up to $${q.maxPrice}/night` : ""}). The user sees the cards and the search links; prices in USD per night.`];
  if (!r.read) lines.push(readNoteText(r.readNote, "stays"));
  r.stays.slice(0, 6).forEach((s, i) => {
    const tag = r.picks.near === i ? " [nearest]" : r.picks.cheap === i ? " [cheapest]" : r.picks.balanced === i ? " [balanced]" : "";
    lines.push(`${i + 1}. ${s.name} (${s.kind}, ${s.site})${tag}: ${s.perNight !== undefined ? `$${Math.round(s.perNight)}/night, $${Math.round(s.total ?? s.perNight * q.nights)} total` : "price not shown"}${s.rating !== undefined ? ` · ${s.rating}/10` : ""}${s.distanceText ? ` · ${s.distanceText}` : ""}${s.freeCancel ? " · free cancellation" : ""}`);
  });
  lines.push("Prices are read from the site's list and may differ on its page; the site has the real price. You only search: never book or pay.");
  return lines.join("\n");
}

/** @returns The summary of a tour search the model reads. */
export function toursSearchText(r: ToursResult): string {
  const q = r.query;
  const lines = [`Tours in ${q.city}${q.date ? ` on ${q.date}` : ""}${q.interests.length ? ` (${q.interests.join(", ")})` : ""}${q.maxPrice ? `, up to $${q.maxPrice} per person` : ""}. The user sees the cards, the places and the search links; prices in USD per person.`];
  if (!r.read) lines.push(readNoteText(r.readNote, "tours"));
  r.tours.slice(0, 6).forEach((t, i) => lines.push(`${i + 1}. ${t.name} (${t.site}): ${t.price !== undefined ? `$${Math.round(t.price)}` : "price not shown"}${t.durationH !== undefined ? ` · ${t.durationH} h` : ""}${t.rating !== undefined ? ` · ${t.rating}/5` : ""}${t.freeCancel === true ? " · free cancellation" : t.freeCancel === false ? " · no free cancellation" : ""}${t.meeting ? ` · meet: ${t.meeting}` : ""}`));
  if (r.places.length) lines.push(`Places listed for the user: ${r.places.map((p) => p.name + (p.free ? " (free)" : "")).join("; ")}.`);
  lines.push("You only search: never book or pay.");
  return lines.join("\n");
}

/** @returns A model-facing error line for a thrown error. */
function failure(e: unknown): { output: string } {
  if (e instanceof TravelError) return { output: e.code === "no-key" ? NO_KEY_TEXT : `Error: ${e.message}` };
  return { output: "Error: the travel search failed." };
}

/** One line of a watch for the model and the user. */
function watchLine(w: Watch): string {
  const last = w.history[w.history.length - 1];
  return `${w.id} · ${w.kind} · ${watchLabel(w)}${w.maxIls ? ` · under ₪${w.maxIls}` : ""} · ${last ? `now ₪${last.ils}` : "not looked at yet"}${w.paused ? " · paused" : ""}${w.expired ? " · trip over" : ""}${w.lastError ? ` · last problem: ${w.lastError}` : ""}`;
}

/**
 * The travel tools.
 *
 * @param d - The search service, the watches and the month prices.
 * @returns The tools (`flight_prices` first when the month prices are there).
 */
export function travelTools(d: TravelToolDeps): AgentTool[] {
  const origin = () => d.service.settings().origin;
  const flightProps = {
    from: { type: "string", description: "Departure airport, 3-letter IATA code. Default: the user's home airport (TLV)." },
    to: { type: "string", description: "Arrival airport, 3-letter IATA code (e.g. FCO for Rome)." },
    depart: { type: "string", description: "Departure date, YYYY-MM-DD." },
    return: { type: "string", description: "Return date, YYYY-MM-DD; leave out for one way." },
    adults: { type: "integer", description: "Passengers, 1-9 (default 1)." },
    cabin: { type: "string", enum: ["economy", "premium_economy", "business", "first"], description: "Default economy." },
  };
  const stayProps = {
    city: { type: "string", description: "City name or 3-letter IATA city code (ROM)." },
    checkin: { type: "string", description: "YYYY-MM-DD." },
    checkout: { type: "string", description: "YYYY-MM-DD." },
    guests: { type: "integer", description: "Guests, 1-9 (default 2)." },
  };
  const flights = d.flights;
  const monthTool: AgentTool[] = flights
    ? [
        {
          risk: "read",
          spec: {
            name: "flight_prices",
            description: "Month flight price calendar (search only, no booking): the cheapest price per day for a route and month (one-way, or return with return_month), and the cheapest ways to make the trip, ranked: direct, one ticket with a connection, return ticket, two separate one-ways, and self-made connections through hub cities split by 0-3 days (separate tickets: always tell the user the risks). Prices in USD, plus currency2 (e.g. ILS) beside them. Use for 'when is it cheapest in March' style questions; the user sees the calendar.",
            inputSchema: {
              type: "object",
              properties: {
                from: { type: "string", description: "Departure IATA city or airport code. Default: the user's home airport (TLV)." },
                to: { type: "string", description: "Arrival IATA city or airport code (ROM, FCO)." },
                month: { type: "string", description: "Departure month, YYYY-MM." },
                return_month: { type: "string", description: "Return month, YYYY-MM; leave out for one way." },
                currency2: { type: "string", description: "A second currency shown beside USD (ILS, EUR)." },
                hubs: { type: "array", items: { type: "string" }, description: "Up to 3 hub city codes for self-transfer (e.g. ATH, IST, BUD)." },
              },
              required: ["to", "month"],
            },
          },
          async run(input, ctx) {
            if (!flights.hasKey()) return { output: FLIGHT_PRICES_NO_KEY };
            try {
              const r = await flights.search(cleanFlightPricesQuery(input, origin()), ctx.signal);
              return { output: flightPricesText(r), surface: { kind: "flight-prices", data: r } };
            } catch (e) {
              if (e instanceof TravelError && e.code === "no-key") return { output: FLIGHT_PRICES_NO_KEY };
              return failure(e);
            }
          },
        },
      ]
    : [];
  const stays = d.stays;
  const tours = d.tours;
  const stayTool: AgentTool[] = stays
    ? [
        {
          risk: "read",
          spec: {
            name: "stay_search",
            description: "Search places to stay (hotel, hostel, dorm, apartment; search only, never booking) on Booking.com and Hostelworld. Gives the search links with the dates, guests and filters, and, when KesherAI's private browser is on this computer, the first results page of each read in a fresh private session: cards with price per night and total, rating, distance and cancellation, ranked cheapest first or closest to `near`. The user sees the cards; this is separate from flights. Ask the user what they will do there (near which place, how much) before searching when it is not clear.",
            inputSchema: {
              type: "object",
              properties: {
                city: { type: "string", description: "City name." },
                area: { type: "string", description: "A neighbourhood or area (Trastevere)." },
                near: { type: "string", description: "A place the stay should be close to (Colosseum): the results are ranked by distance from it." },
                checkin: { type: "string", description: "YYYY-MM-DD." },
                checkout: { type: "string", description: "YYYY-MM-DD." },
                guests: { type: "integer", description: "Guests, 1-9 (default 2)." },
                type: { type: "string", enum: ["hotel", "hostel", "apartment", "any"], description: "Default any." },
                maxPrice: { type: "number", description: "Highest price per night in USD." },
                currency2: { type: "string", description: "A second currency shown beside USD (ILS, EUR)." },
              },
              required: ["city", "checkin", "checkout"],
            },
          },
          async run(input, ctx) {
            try {
              const r = await stays.search(cleanStaySearch(input), ctx.signal);
              return { output: staysSearchText(r), surface: { kind: "stays", data: r } };
            } catch (e) {
              return failure(e);
            }
          },
        },
      ]
    : [];
  const tourTool: AgentTool[] = tours
    ? [
        {
          risk: "read",
          spec: {
            name: "tour_search",
            description: "Search organized tours and places worth visiting (search only, never booking) on GetYourGuide and Viator: search links, and when KesherAI's private browser is on this computer the first results page of each read in a fresh private session (price per person, rating, duration, meeting point, cancellation). Pass `places` with the places the user asked for ('places to be', or taken from a link they sent), marking the free ones; the user sees them in a list with map links. Separate from flights and stays.",
            inputSchema: {
              type: "object",
              properties: {
                city: { type: "string", description: "City name." },
                date: { type: "string", description: "YYYY-MM-DD, when the day is known." },
                interests: { type: "array", items: { type: "string" }, description: "What the user likes (food, history)." },
                maxPrice: { type: "number", description: "Highest price per person in USD." },
                currency2: { type: "string", description: "A second currency shown beside USD (ILS, EUR)." },
                places: { type: "array", items: { type: "object", properties: { name: { type: "string" }, note: { type: "string" }, free: { type: "boolean" } }, required: ["name"] }, description: "Places worth being in, up to 12." },
              },
              required: ["city"],
            },
          },
          async run(input, ctx) {
            try {
              const { query, places } = cleanTourSearch(input);
              const r = await tours.search(query, places, ctx.signal);
              return { output: toursSearchText(r), surface: { kind: "tours", data: r } };
            } catch (e) {
              return failure(e);
            }
          },
        },
      ]
    : [];
  return [
    ...monthTool,
    ...stayTool,
    ...tourTool,
    {
      risk: "read",
      spec: {
        name: "travel_search_flights",
        description: "Search flights (search only, no booking). Returns a table with the price in shekels (Bank of Israel rate) and the airline's currency; Israeli airlines (El Al, Israir, Arkia) are marked ★. Needs the user's free key in Settings › Travel; without it the result says so. Use real dates (today's date is in the conversation).",
        inputSchema: { type: "object", properties: flightProps, required: ["to", "depart"] },
      },
      async run(input, ctx) {
        try {
          const q = cleanFlightQuery(input, origin());
          return { output: flightsText(q, await d.service.searchFlights(q, ctx.signal)) };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      risk: "read",
      spec: {
        name: "travel_search_stays",
        description: "Search hotels for a stay (search only, no booking). Returns a table with the total and per-night price in shekels. Needs the user's Amadeus key in Settings › Travel.",
        inputSchema: { type: "object", properties: stayProps, required: ["city", "checkin", "checkout"] },
      },
      async run(input, ctx) {
        try {
          const q = cleanStayQuery(input);
          return { output: staysText(q, await d.service.searchStays(q, ctx.signal)) };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      risk: "read",
      spec: {
        name: "travel_watch",
        description: `Watch a price and tell the user's phone when it drops (default 8 % or ₪150, at most once a day per watch). kind "flight" takes the flight fields, kind "stay" the stay fields. max_price_ils: also tell me when it is at or under this many shekels. Looked at every few hours (at most ${MAX_POLLS_PER_DAY} times a day, ${MAX_WATCHES} watches). The user sees, pauses and deletes watches in Settings › Travel.`,
        inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["flight", "stay"] }, ...flightProps, ...stayProps, max_price_ils: { type: "integer", description: "Optional highest price in shekels." } }, required: ["kind"] },
      },
      async run(input) {
        try {
          if (!d.service.providers().length) return { output: NO_KEY_TEXT };
          const kind = input.kind === "stay" ? "stay" : "flight";
          const q: FlightQuery | StayQuery = kind === "stay" ? cleanStayQuery(input) : cleanFlightQuery(input, origin());
          const w = await d.watches.add(kind, q, Number(input.max_price_ils) || undefined);
          if (typeof w === "string") return { output: `Error: ${w}` };
          // The first look happens now (counts toward the budget), so the history starts.
          void d.watches.pollDue().catch(() => undefined);
          return { output: `Watching ${watchLine(w)}. Looked at about every ${d.service.settings().everyHours} h; the phone is told on a drop. Manage it in Settings › Travel.` };
        } catch (e) {
          return failure(e);
        }
      },
    },
    {
      risk: "read",
      spec: {
        name: "travel_watches",
        description: "List the user's price watches (id, route, limit, last price), or pause / resume / delete one by id.",
        inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "pause", "resume", "delete"] }, id: { type: "string" } } },
      },
      async run(input) {
        const action = String(input.action ?? "list");
        if (action === "list") {
          const all = await d.watches.all();
          return { output: all.length ? all.map(watchLine).join("\n") : "No price watches yet." };
        }
        const id = String(input.id ?? "");
        const ok = action === "delete" ? await d.watches.remove(id) : action === "pause" || action === "resume" ? await d.watches.setPaused(id, action === "pause") : undefined;
        if (ok === undefined) return { output: "Error: action must be list, pause, resume or delete." };
        return { output: ok ? `Done: ${action} ${id}.` : `Error: no watch with id "${id}".` };
      },
    },
    {
      risk: "read",
      spec: {
        name: "trip_from_link",
        description: "Read a YouTube video (its public transcript) or an article link the user pasted and list the places, dates and prices in it for the trip, with the local model. Reads only that one page: http(s), no login, no cookies.",
        inputSchema: { type: "object", properties: { url: { type: "string", description: "The YouTube or article link the user pasted." } }, required: ["url"] },
      },
      async run(input, ctx) {
        const url = String(input.url ?? "").trim();
        if (!url) return { output: "Error: url is required." };
        const http: HttpFetch = d.http ?? ((u, init) => fetch(u, { ...init, signal: init?.signal ?? AbortSignal.timeout(30_000) }));
        try {
          // Called by the gate (its call ids start with GATE_CALL_PREFIX): the small CPU model reads the page, so the big
          // model is not loaded for it; else the loaded chat model, as before.
          const ask = isGateCall(ctx.callId) && d.gateAsk ? d.gateAsk : d.ask;
          return { output: tripFromLinkText(await tripFromLink(url, { http, ...(ask ? { ask } : {}) }, ctx.signal)) };
        } catch (e) {
          return { output: `Error: ${e instanceof Error ? e.message : "could not read the link."}` };
        }
      },
    },
  ];
}
