/**
 * The three airline alliances (Star Alliance, oneworld, SkyTeam) and which airlines are in each, for the "Alliance"
 * filter on the flight cards (FlightOffers.tsx). Rows carry the airline's name as the source gives it (an airline API's
 * name, or the text a site shows, sometimes "Lufthansa, Swiss" for a mixed trip), so a carrier is matched by its IATA
 * code or by its name.
 *
 * Members as of late 2026. Alliances change (ITA Airways left SkyTeam for Star Alliance, SAS moved to SkyTeam, Oman Air
 * and Hawaiian joined oneworld): update the lists here when one moves. Regional affiliates that sell under their own
 * name are listed with their parent's alliance only when they are full or connecting members.
 */

/** The alliance ids, in the order the chips show. */
export const ALLIANCES = ["star", "oneworld", "skyteam"] as const;
export type Alliance = (typeof ALLIANCES)[number];

/** The alliance's name for people (the same in Hebrew and English: these are brand names). */
export const ALLIANCE_NAMES: Readonly<Record<Alliance, string>> = { star: "Star Alliance", oneworld: "oneworld", skyteam: "SkyTeam" };

/** IATA code -> the names a source may write for it (lower case; the first is the usual one). */
type Members = Readonly<Record<string, readonly string[]>>;

const STAR: Members = {
  A3: ["aegean", "aegean airlines"], AC: ["air canada"], CA: ["air china"], AI: ["air india"], NZ: ["air new zealand"],
  NH: ["ana", "all nippon airways"], OZ: ["asiana", "asiana airlines"], OS: ["austrian", "austrian airlines"],
  AV: ["avianca"], SN: ["brussels airlines"], CM: ["copa", "copa airlines"], OU: ["croatia airlines"],
  MS: ["egyptair"], ET: ["ethiopian", "ethiopian airlines"], BR: ["eva air"], AZ: ["ita airways", "ita"],
  LO: ["lot", "lot polish airlines"], LH: ["lufthansa"], ZH: ["shenzhen airlines"], SQ: ["singapore airlines"],
  SA: ["south african airways"], LX: ["swiss", "swiss international air lines"], TP: ["tap air portugal", "tap portugal", "tap"],
  TG: ["thai", "thai airways"], TK: ["turkish airlines", "turkish"], UA: ["united", "united airlines"],
};

const ONEWORLD: Members = {
  AS: ["alaska airlines", "alaska"], AA: ["american airlines", "american"], BA: ["british airways"],
  CX: ["cathay pacific", "cathay"], FJ: ["fiji airways"], AY: ["finnair"], HA: ["hawaiian airlines", "hawaiian"],
  IB: ["iberia"], JL: ["japan airlines", "jal"], MH: ["malaysia airlines"], WY: ["oman air"], QF: ["qantas"],
  QR: ["qatar airways", "qatar"], AT: ["royal air maroc"], RJ: ["royal jordanian"], UL: ["srilankan airlines", "srilankan"],
};

const SKYTEAM: Members = {
  AR: ["aerolineas argentinas"], AM: ["aeromexico", "aeroméxico"], UX: ["air europa"], AF: ["air france"],
  CI: ["china airlines"], MU: ["china eastern", "china eastern airlines"], DL: ["delta", "delta air lines"],
  GA: ["garuda indonesia", "garuda"], KQ: ["kenya airways"], KL: ["klm", "klm royal dutch airlines"],
  KE: ["korean air"], ME: ["middle east airlines", "mea"], SV: ["saudia"], SK: ["sas", "scandinavian airlines"],
  RO: ["tarom"], VN: ["vietnam airlines"], VS: ["virgin atlantic"], MF: ["xiamen airlines", "xiamenair"],
};

const MEMBERS: Readonly<Record<Alliance, Members>> = { star: STAR, oneworld: ONEWORLD, skyteam: SKYTEAM };

/** Lower-case name -> alliance, and IATA code -> alliance, built once. */
const BY_NAME = new Map<string, Alliance>();
const BY_CODE = new Map<string, Alliance>();
for (const a of ALLIANCES) {
  for (const [code, names] of Object.entries(MEMBERS[a])) {
    BY_CODE.set(code, a);
    for (const n of names) BY_NAME.set(n, a);
  }
}

/** @returns The name in a comparable form: lower case, no dots or extra spaces, "airlines"/"airways" kept. */
const norm = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[.]/g, "").replace(/\s+/g, " ").trim();

/**
 * The alliance of one carrier.
 *
 * @param carrier - A name ("Turkish Airlines"), a 2-character IATA code ("TK"), or a name followed by its code, in
 *   brackets ("Lufthansa (LH)") or not ("Aegean A3").
 * @returns The alliance, or undefined when the carrier is in none or is not known.
 */
export function allianceOfCarrier(carrier: string): Alliance | undefined {
  const raw = carrier.trim();
  if (!raw) return undefined;
  // A trailing code needs a space before it and must be upper case, so a name's own last word ("Air", "Jet") is not one.
  const tail = /^(.*\S)\s+\(?([A-Z0-9]{2})\)?$/.exec(raw) ?? /^(.*\S)\s*\(([A-Z0-9]{2})\)$/.exec(raw);
  const code = /^\(?([A-Z0-9]{2})\)?$/.exec(raw)?.[1] ?? tail?.[2];
  if (code && BY_CODE.has(code)) return BY_CODE.get(code);
  const n = norm(tail ? tail[1]! : raw);
  return BY_NAME.get(n) ?? BY_NAME.get(n.replace(/ (airlines|airways|air lines)$/, ""));
}

/**
 * The carriers named in a row's airline text: a mixed trip shows several, joined by ",", "+", "/" or "&".
 *
 * @param airline - The row's airline text.
 * @returns Each carrier's text, trimmed, empty parts dropped.
 */
export const carriersOf = (airline: string): string[] => airline.split(/\s*[,+/&]\s*/).map((s) => s.trim()).filter(Boolean);

/**
 * The alliance a whole trip flies in: every carrier of the row must be in the same one (miles and status count only
 * then). A row with one unknown carrier or carriers of two alliances has none.
 *
 * @param airline - The row's airline text.
 * @returns The alliance, or undefined.
 */
export function allianceOf(airline: string): Alliance | undefined {
  const parts = carriersOf(airline);
  if (!parts.length) return undefined;
  const first = allianceOfCarrier(parts[0]!);
  return first && parts.every((p) => allianceOfCarrier(p) === first) ? first : undefined;
}
