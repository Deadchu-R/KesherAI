import assert from "node:assert/strict";
import { test } from "node:test";
import { money, priceText, safeFareUrl, safeFlightUrl } from "./travel-price";

test("money: rounds to whole currency units and formats zero", () => {
  assert.equal(money(1234.6, "USD", "en"), "$1,235");
  assert.equal(money(0, "USD", "en"), "$0");
  assert.equal(money(25, "ILS", "he").replace(/[\u200e\u200f]/g, ""), "25\u00a0₪");
});

test("money: compacts from ten thousand when requested, including negative amounts", () => {
  assert.equal(money(9999, "USD", "en", true), "$9,999");
  assert.equal(money(10_000, "USD", "en", true), "$10K");
  assert.equal(money(-12_500, "USD", "en", true), "-$12.5K");
  assert.equal(money(10_000, "USD", "en"), "$10,000");
});

const euros = { currency: "EUR", rate: 0.8, date: "2026-01-01", stale: false };

test("priceText: shows USD, both amounts, or only the converted amount", () => {
  assert.deepEqual(priceText(125, "usd", euros, "en"), { main: "$125" });
  assert.deepEqual(priceText(125, "both", euros, "en"), { main: "$125", sub: "€100" });
  assert.deepEqual(priceText(125, "second", euros, "en"), { main: "€100" });
});

test("priceText: falls back to USD without a rate and compacts each amount at its own threshold", () => {
  assert.deepEqual(priceText(0, "both", null, "en"), { main: "$0" });
  assert.deepEqual(priceText(125, "second", undefined, "en"), { main: "$125" });
  assert.deepEqual(priceText(10_000, "both", euros, "en", true), { main: "$10K", sub: "€8,000" });
  assert.deepEqual(priceText(-125, "second", euros, "en"), { main: "-€100" });
});

test("safeFareUrl: accepts HTTPS Aviasales pages and normalizes the address", () => {
  const fare = "https://www.aviasales.com/search?adults=1";
  assert.equal(safeFareUrl(fare), fare);
  assert.equal(safeFareUrl("HTTPS://WWW.AVIASALES.COM"), "https://www.aviasales.com/");
});

test("safeFareUrl: rejects empty, malformed, non-HTTPS, and other sites' addresses", () => {
  assert.equal(safeFareUrl(undefined), undefined);
  assert.equal(safeFareUrl(""), undefined);
  assert.equal(safeFareUrl("/search"), undefined);
  assert.equal(safeFareUrl("http://www.aviasales.com/search"), undefined);
  assert.equal(safeFareUrl("https://www.kayak.com/flights"), undefined);
});

test("safeFlightUrl: accepts HTTPS flight sites, their subdomains, and Aviasales", () => {
  for (const url of [
    "https://google.com/travel/flights",
    "https://www.skyscanner.com/transport/flights/",
    "https://www.skyscanner.net/transport/flights/",
    "https://www.kayak.com/flights",
    "https://www.aviasales.com/search",
  ]) {
    assert.equal(safeFlightUrl(url), url);
  }
  assert.equal(safeFlightUrl("HTTPS://KAYAK.COM"), "https://kayak.com/");
});

test("safeFlightUrl: rejects empty, malformed, non-HTTPS, and unrelated addresses", () => {
  assert.equal(safeFlightUrl(undefined), undefined);
  assert.equal(safeFlightUrl(""), undefined);
  assert.equal(safeFlightUrl("not a URL"), undefined);
  assert.equal(safeFlightUrl("http://www.kayak.com/flights"), undefined);
  assert.equal(safeFlightUrl("https://example.com/flights"), undefined);
});
