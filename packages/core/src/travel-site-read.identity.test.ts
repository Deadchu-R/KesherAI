/** R168: what the shared travel page readers answer, recorded for the Rust port. Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { blocksFor, distanceIn, freeCancelIn, moneyIn, onSite, pageLines, pageLinks, ratingIn, reviewsIn, shortId } from "./travel/site-read.js";

const lines = [
  "$1,299 and 327.5 EUR, US$ 5 NIS 1.299,50",
  "1 299 ₪ / GBP12,5 £0 USD 1,2,3",
  "Rated 4.2/5", "4,5 out of 5", "Scored: 8.4", "דירוג 9/10", "10", " 8.4 / 10 ", "8.4 stars",
  "1,234 reviews", "327 ביקורות", ". reviews", "1. ratings",
  "1.2 km from centre", "350 m away", "0,5 miles from x", "3 ק\"מ מהמרכז", "3 ק\"מx מהמרכז", "12 m",
  "Free cancellation", "Non-refundable", "no free cancelation", "ביטול חינם", "ללא ביטול חינם", "cancel for free", "nothing",
];
const urls = ["https://a.example.com/p?q=1#f g", "https://example.com:443/x", "HTTPS://EXAMPLE.com", "http://example.com", "https://u:p@example.com", "https://evilexample.com", "https://example.com.evil.test", "nonsense"];

test("R168: travel site readers", async () => {
  const cases = [
    ...lines.map((line) => ({ op: "line", line, money: moneyIn(line), rating: ratingIn(line) ?? null, reviews: reviewsIn(line) ?? null, distance: distanceIn(line) ?? null, cancel: freeCancelIn(line) ?? null, id: shortId(line) })),
    ...urls.map((url) => ({ op: "site", url, out: onSite(url, ["example.com"]) ?? null })),
    { op: "links", elements: ['1: link "A "b"" → https://x.test/a', '2: button "c"', '3: link "d" → https://x.test/ e'], out: pageLinks({ url: "", title: "", text: "", elements: ['1: link "A "b"" → https://x.test/a', '2: button "c"', '3: link "d" → https://x.test/ e'] }) },
    { op: "lines", text: " a \r\n\r\n  b\t\u00a0c  \nd", out: pageLines(" a \r\n\r\n  b\t\u00a0c  \nd") },
    { op: "blocks", lines: ["Hotel One", "x", "Hotel Two", "y", "z"], names: ["ab", "Hotel One", "Gone", "Hotel Two"], out: blocksFor(["Hotel One", "x", "Hotel Two", "y", "z"], ["ab", "Hotel One", "Gone", "Hotel Two"], 1).map((b) => [b.name, b.block]) },
  ];
  if (process.env.KESHER_GOLDEN_WRITE === "1") await writeGolden("travel_site_read", cases);
  assert.deepEqual((await readGolden("travel_site_read")).map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
