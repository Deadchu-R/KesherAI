import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-expect-error plain JS helper without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { BOI_URL, IlsRates, RATES_TTL_MS, parseBoi } from "./travel/ils.js";

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
const rate = (key: unknown, v: unknown, unit?: unknown, lastUpdate?: unknown) => ({ key, currentExchangeRate: v, unit, lastUpdate });
const bank = (...rows: unknown[]) => ({ exchangeRates: rows });

const PARSE_INPUTS: unknown[] = [
  bank(rate("USD", 3.58, 1, "2026-11-28T10:00:00"), rate("EUR", 4.1, 1, "2026-11-27T10:00:00"), rate("JPY", 2.4, 100, "2026-11-28")),
  bank(rate("usd", 3.5, 1, "2026-11-20"), rate("Usd", 3.6, 1, "2026-11-21")),
  bank(rate("USD", 3.5)),
  bank(rate("USD", "3.5", "10", "2026-01-02")),
  bank(rate("USD", " 0x10 "), rate("EUR", "")),
  bank(rate("USD", 3.5, 0), rate("EUR", 4, "abc"), rate("GBP", 5, -2), rate("CHF", 6, null)),
  bank(rate("USD", 0), rate("EUR", -1), rate("GBP", NaN), rate("CHF", "abc"), rate("CAD", null), rate("AUD", true)),
  bank(rate("USDX", 3), rate("US", 3), rate("", 3), rate("שקל", 3), rate("דולר", 3), rate("ßs", 2), rate(123, 3), rate("U1D", 3)),
  bank(rate("USD", [3]), rate("EUR", [[4]]), rate("GBP", [1, 2]), rate("CHF", {}), rate("CAD", [])),
  bank(rate("USD", 3, 1, "2026-13-45xxxx"), rate("EUR", 4, 1, "יום שלישי 2026"), rate("GBP", 5, 1, 20261128), rate("CHF", 6, 1, "2026-11-28T")),
  bank(rate("USD", 3, 1, "2025-05-05"), rate("EUR", 3, 1, "2026-05-05"), rate("GBP", 3, 1, "2024-05-05")),
  bank(null, 5, "x", [], rate("USD", 3.58)),
  bank(),
  { exchangeRates: [] },
  { exchangeRates: "USD" },
  { exchangeRates: {} },
  { rates: [rate("USD", 3)] },
  {},
  [],
  null,
  "שלום",
  42,
  true,
  bank(rate("USD", "1e400"), rate("EUR", 0.1, 3), rate("GBP", 1e-7)),
];

/** One `IlsRates` run against a fake bank and a real small file. */
async function runIls(file: string | null, response: unknown, now: number, steps: Array<[number, string]>) {
  const dir = mkdtempSync(join(tmpdir(), "kesher-ils-"));
  const path = join(dir, "rates.json");
  if (file !== null) writeFileSync(path, file);
  let calls = 0;
  const calledWith: unknown[] = [];
  const http = (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls++;
    calledWith.push([url, init?.headers]);
    if (response === "throw") throw new Error("down");
    const r = response as { ok: boolean; json: unknown };
    return { ok: r.ok, json: async () => r.json };
  }) as never;
  try {
    const rates = new IlsRates(http, path, () => now);
    const out: unknown[] = [];
    for (const [amount, currency] of steps) out.push((await rates.toIls(amount, currency)) ?? null);
    let after: string | null = null;
    try {
      after = readFileSync(path, "utf8");
    } catch {
      /* none */
    }
    return { out, calls, calledWith: calledWith[0] ?? null, after };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GOOD = { ok: true, json: bank(rate("USD", 3.58, 1, "2026-11-28T10:00:00"), rate("EUR", 4.1234, 1, "2026-11-28"), rate("JPY", 2.4, 100, "2026-11-28")) };
const SAVED = (fetchedAt: number) => JSON.stringify({ date: "2026-11-01", fetchedAt, rates: { USD: 3.3, EUR: 0 } });

const ILS_CASES: Array<{ name: string; file: string | null; response: unknown; now: number; steps: Array<[number, string]> }> = [
  { name: "fresh fetch, no file", file: null, response: GOOD, now: NOW, steps: [[10, "USD"], [10, "usd"], [1000, "JPY"], [10, "XXX"], [2.5, "ILS"], [-2.5, "nis"], [0.49999999999999994, "Ils"]] },
  { name: "fresh saved table is used", file: SAVED(NOW - 1000), response: GOOD, now: NOW, steps: [[10, "USD"], [10, "EUR"], [10, "JPY"]] },
  { name: "saved table just at the limit is old", file: SAVED(NOW - RATES_TTL_MS), response: GOOD, now: NOW, steps: [[10, "USD"]] },
  { name: "old table, bank throws: stale", file: SAVED(NOW - RATES_TTL_MS - 1), response: "throw", now: NOW, steps: [[10, "USD"], [10, "EUR"], [10, "GBP"]] },
  { name: "old table, bank not ok: stale", file: SAVED(NOW - 5 * RATES_TTL_MS), response: { ok: false, json: GOOD.json }, now: NOW, steps: [[7, "USD"]] },
  { name: "old table, bank sends no rate: stale", file: SAVED(0), response: { ok: true, json: { exchangeRates: [] } }, now: NOW, steps: [[7, "USD"]] },
  { name: "no table, bank down", file: null, response: "throw", now: NOW, steps: [[10, "USD"], [10, "ILS"], [5, "שקל"]] },
  { name: "no table, bank sends nothing useful", file: null, response: { ok: true, json: "שלום" }, now: NOW, steps: [[10, "USD"]] },
  // A saved file that is not JSON makes the TypeScript's `current()` reject (its JSON.parse sits in the success
  // handler); the Rust port reads it as no table. Not in the golden cases.
  { name: "file without rates", file: JSON.stringify({ date: "x", fetchedAt: NOW }), response: GOOD, now: NOW, steps: [[10, "USD"]] },
  { name: "file with a text time", file: JSON.stringify({ date: "x", fetchedAt: "now", rates: { USD: 2 } }), response: GOOD, now: NOW, steps: [[10, "USD"]] },
  { name: "file is null", file: "null", response: { ok: false, json: null }, now: NOW, steps: [[10, "USD"]] },
  { name: "file is a number", file: "5", response: "throw", now: NOW, steps: [[10, "USD"]] },
  { name: "file with an empty object of rates", file: JSON.stringify({ fetchedAt: NOW, rates: {} }), response: GOOD, now: NOW, steps: [[10, "USD"]] },
  { name: "bank without a day uses today", file: null, response: { ok: true, json: bank(rate("CHF", 4.5)) }, now: NOW, steps: [[3, "chf"], [3, "ils"]] },
  { name: "Hebrew currency names", file: null, response: { ok: true, json: bank(rate("שקל", 1), rate("USD", 3.5, 1, "2026-11-28")) }, now: NOW, steps: [[3, "שקל"], [3, "דולר"], [3, ""]] },
];

async function buildCases(): Promise<unknown[]> {
  const cases: unknown[] = [{ kind: "const", boiUrl: BOI_URL, ttl: RATES_TTL_MS }];
  for (const input of PARSE_INPUTS) cases.push({ kind: "parse", input, now: NOW, out: parseBoi(input, NOW) ?? null });
  for (const c of ILS_CASES) {
    const r = await runIls(c.file, c.response, c.now, c.steps);
    cases.push({ kind: "ils", name: c.name, file: c.file, response: c.response, now: c.now, steps: c.steps, ...r });
  }
  return cases;
}

test("travel/ils matches the golden file the Rust port reads", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("travel_ils", cases);
  const want = readGolden("travel_ils") as unknown[];
  assert.equal(want.length, cases.length);
  cases.forEach((c, i) => assert.equal(JSON.stringify(want[i]), JSON.stringify(c), `case ${i}`));
});
