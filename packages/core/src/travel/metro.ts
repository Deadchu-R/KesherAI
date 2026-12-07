/**
 * Cities with more than one airport, for "nearby airports too" on a flight search (like Skyscanner's "add nearby
 * airports"). An airport is mapped to its IATA city code (LHR -> LON), which the airline APIs (Amadeus, Duffel) take
 * as "any airport of the city"; the fare sites get their own form (Kayak `LHR,nearby`, Skyscanner's
 * `outboundaltsenabled`/`inboundaltsenabled`, the city's name for Google Flights).
 *
 * The table holds the common multi-airport cities only; an airport that is not in it is searched on its own (the
 * sites still widen it with their own "nearby" option).
 */

/** One multi-airport city: its IATA city code, its name in English, and its airports (main one first). */
export interface MetroCity {
  code: string;
  name: string;
  airports: readonly string[];
}

/** The cities. A city code may equal one of its airports' codes (IST, BKK, SHA): the API reads it as the city. */
export const METRO_CITIES: readonly MetroCity[] = [
  { code: "LON", name: "London", airports: ["LHR", "LGW", "STN", "LTN", "LCY", "SEN"] },
  { code: "PAR", name: "Paris", airports: ["CDG", "ORY", "BVA"] },
  { code: "ROM", name: "Rome", airports: ["FCO", "CIA"] },
  { code: "MIL", name: "Milan", airports: ["MXP", "LIN", "BGY"] },
  { code: "VCE", name: "Venice", airports: ["VCE", "TSF"] },
  { code: "BRU", name: "Brussels", airports: ["BRU", "CRL"] },
  { code: "STO", name: "Stockholm", airports: ["ARN", "BMA", "NYO"] },
  { code: "OSL", name: "Oslo", airports: ["OSL", "TRF"] },
  { code: "BUH", name: "Bucharest", airports: ["OTP", "BBU"] },
  { code: "IST", name: "Istanbul", airports: ["IST", "SAW"] },
  { code: "MOW", name: "Moscow", airports: ["SVO", "DME", "VKO"] },
  { code: "DXB", name: "Dubai", airports: ["DXB", "DWC"] },
  { code: "NYC", name: "New York", airports: ["JFK", "EWR", "LGA"] },
  { code: "WAS", name: "Washington", airports: ["IAD", "DCA", "BWI"] },
  { code: "CHI", name: "Chicago", airports: ["ORD", "MDW"] },
  { code: "YTO", name: "Toronto", airports: ["YYZ", "YTZ"] },
  { code: "BUE", name: "Buenos Aires", airports: ["EZE", "AEP"] },
  { code: "SAO", name: "Sao Paulo", airports: ["GRU", "CGH", "VCP"] },
  { code: "RIO", name: "Rio de Janeiro", airports: ["GIG", "SDU"] },
  { code: "TYO", name: "Tokyo", airports: ["HND", "NRT"] },
  { code: "OSA", name: "Osaka", airports: ["KIX", "ITM"] },
  { code: "SEL", name: "Seoul", airports: ["ICN", "GMP"] },
  { code: "BJS", name: "Beijing", airports: ["PEK", "PKX"] },
  { code: "SHA", name: "Shanghai", airports: ["PVG", "SHA"] },
  { code: "BKK", name: "Bangkok", airports: ["BKK", "DMK"] },
];

const BY_CODE = new Map<string, MetroCity>();
for (const c of METRO_CITIES) {
  BY_CODE.set(c.code, c);
  // A city code wins over an airport code that is the same (SHA is the city here, as the APIs read it).
  for (const a of c.airports) if (!BY_CODE.has(a)) BY_CODE.set(a, c);
}

/**
 * The multi-airport city of an airport or of a city code.
 *
 * @param code - A 3-letter IATA airport or city code (any case).
 * @returns The city, or undefined when the code is not in the table.
 */
export function metroOf(code: string): MetroCity | undefined {
  return BY_CODE.get(code.trim().toUpperCase());
}

/**
 * The code to send an airline API: with `nearby`, the city code of a multi-airport city (any of its airports), else
 * the code as asked.
 *
 * @param code - The airport (or city) the user asked for.
 * @param nearby - Whether nearby airports are wanted too.
 * @returns A 3-letter code.
 */
export function searchCode(code: string, nearby: boolean | undefined): string {
  return (nearby && metroOf(code)?.code) || code;
}
