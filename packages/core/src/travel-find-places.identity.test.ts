/**
 * Identity test for the Rust port (apps/kesherd, module travel_find_places): builds the cases from the TypeScript and
 * compares them with the golden file the Rust test reads. `KESHER_GOLDEN_WRITE=1` writes the file first.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PLACES_SCHEMA, PLACES_SYSTEM, cleanFoundPlaces, findPlaces, findPlacesInImage, splitShare } from "./travel/find-places.js";
import type { AskJson } from "./tool-router.js";
import type { HttpFetch } from "./travel/types.js";

/** The golden helper is plain JavaScript, so it is loaded by a name the type checker does not follow. */
const GOLDEN = "../../../tools/identity/golden.mjs";
interface Golden {
  readGolden(name: string): unknown[];
  writeGolden(name: string, cases: unknown[]): void;
}

const HE = "הקפה הכי טוב בדרך לירושלים: עגלת קפה בשער הגיא, חובה לעצור! https://www.instagram.com/reel/abc/";
const EN = "Best carbonara in Rome is at Roscioli, then walk to the Pantheon.";
const noHttp: HttpFetch = async () => assert.fail("no fetch expected");
const down: HttpFetch = async () => ({ ok: false }) as never;

const SPLITS = [
  "look (https://a.example/x).",
  "no link here",
  "",
  "HTTP://A.example/Path?x=1, then more",
  "two https://a.example/1 and https://b.example/2",
  "קפה מעולה! https://example.com/שער-הגיא?!",
  "https:// nothing",
  "see https://a.example/x<b>",
];

const CLEANS: [unknown, string?][] = [
  [{ places: [{ name: "  Roscioli \n Roma ", kind: "food", city: " Rome ", country: "Italy", sure: true }] }, "I love roscioli roma"],
  [{ places: [{ name: "Trevi", kind: "fountain", city: 5, country: null, sure: "true" }, { name: "TREVI" }, "x", null, { name: "" }] }],
  [{ places: [{ name: "שער הגיא", kind: "cafe", city: "ירושלים", country: "", sure: true }] }, EN],
  [{ places: [{ name: "שער הגיא", kind: "cafe", city: "ירושלים", country: "", sure: true }] }, HE],
  [{ places: [{ name: "a".repeat(200), kind: "stay", city: "b".repeat(100), country: "c".repeat(100), sure: true }] }],
  [{ places: Array.from({ length: 40 }, (_, i) => ({ name: `Place ${i}`, kind: "sight", city: "", country: "", sure: false })) }],
  [{ places: "none" }],
  [{}],
  [null],
  [undefined],
  ["places"],
  [[]],
];

const modelOf = (places: unknown[] | undefined, seen: string[]): (() => AskJson) | undefined => (places ? () => async (_s, user) => (seen.push(user), JSON.stringify({ places })) : undefined);

const FINDS: { input: string; places?: unknown[]; down?: boolean }[] = [
  { input: HE, places: [{ name: "שער הגיא", kind: "cafe", city: "ירושלים", country: "", sure: true }] },
  { input: "https://instagram.com/p/xyz/ 🔥🔥", places: [] },
  { input: EN, places: [{ name: "Roscioli", kind: "food", city: "Rome", country: "Italy", sure: true }, { name: "Trevi Fountain", kind: "fountain", city: "Rome", country: "Italy", sure: true }, { name: "roscioli" }] },
  { input: EN },
  { input: "   ", places: [] },
  { input: "", places: [] },
  { input: "https://example.com/x", places: [], down: true },
  { input: "https://example.com/x short", places: [], down: true },
  { input: EN, places: [] },
  { input: EN, places: [{ nothing: 1 }] },
  { input: "hi https://instagram.com/p/1/", places: [{ name: "hi" }] },
];

const IMAGES: { vision: "none" | "undefined" | string }[] = [
  { vision: "none" },
  { vision: "undefined" },
  { vision: JSON.stringify({ places: [{ name: "Sifnos", kind: "nature", city: "", country: "Greece", sure: true }] }) },
  { vision: "```json\n" + JSON.stringify({ places: [{ name: "Café Nola", kind: "cafe", city: "Tel Aviv", country: "Israel", sure: true }] }) + "\n```" },
  { vision: "Here it is: " + JSON.stringify({ places: [{ name: "Acre" }] }) + " done" },
  { vision: "not json" },
  { vision: "{\"places\":[]}" },
  { vision: "" },
];

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [{ fn: "constants", out: { schema: PLACES_SCHEMA, system: PLACES_SYSTEM } }];
  for (const text of SPLITS) cases.push({ fn: "splitShare", in: text, out: splitShare(text) });
  for (const [v, read] of CLEANS) cases.push({ fn: "cleanFoundPlaces", in: { v: v === undefined ? null : v, read: read ?? "" }, out: cleanFoundPlaces(v, read) ?? null });
  for (const f of FINDS) {
    const seen: string[] = [];
    const r = await findPlaces(f.input, { http: f.down ? down : noHttp, ask: modelOf(f.places, seen) });
    cases.push({ fn: "findPlaces", in: { input: f.input, places: f.places ?? null, down: f.down === true }, out: { result: r, seen } });
  }
  for (const i of IMAGES) {
    const vision = i.vision === "none" ? undefined : { read: async () => (i.vision === "undefined" ? undefined : i.vision) };
    cases.push({ fn: "findPlacesInImage", in: i.vision, out: await findPlacesInImage({ data: Buffer.from("x"), mimeType: "image/png" }, vision) });
  }
  return cases;
}

test("travel_find_places matches the golden file", async () => {
  const { readGolden, writeGolden } = (await import(GOLDEN)) as Golden;
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_find_places", cases);
  const golden = readGolden("travel_find_places");
  assert.equal(golden.length, cases.length);
  golden.forEach((g, i) => assert.equal(JSON.stringify(g), JSON.stringify(cases[i])));
});
