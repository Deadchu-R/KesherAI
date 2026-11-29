import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  TRIP_LINK_MAX_PAGE_BYTES,
  TRIP_LINK_MAX_TRANSCRIPT_BYTES,
  extractTripSignals,
  tripFromLink,
  type TripLinkFetcher,
} from "./trip-from-link.js";

/** A fake fetcher that answers by URL prefix. */
function fakeFetcher(answers: Record<string, { status?: number; type?: string; body: string }>): TripLinkFetcher {
  return {
    async fetch(url: string) {
      const key = Object.keys(answers).find((k) => url.startsWith(k));
      if (!key) return { status: 404, type: "text/plain", body: "" };
      const a = answers[key];
      return { status: a.status ?? 200, type: a.type ?? "text/html", body: a.body };
    },
  };
}

describe("trip_from_link", () => {
  test("YouTube transcript with three places is parsed into places, dates and prices", async () => {
    const videoId = "aaaaaaaaaaa";
    const captionsUrl = "https://www.youtube.com/api/timedtext?v=aaaaaaaaaaa&lang=en";
    const fetcher = fakeFetcher({
      [`https://www.youtube.com/watch?v=${videoId}`]: {
        body: `{"captionTracks":[{"baseUrl":"${captionsUrl}","languageCode":"en"}]}`,
      },
      [captionsUrl]: {
        type: "application/xml",
        body: `<transcript><text start="0">We visited Kyoto in Japan</text><text start="5">then Osaka in Japan</text><text start="10">and finally Nara in Japan on 2027-03-10</text><text start="15">the budget was $1200 USD</text></transcript>`,
      },
    });
    const r = await tripFromLink(`https://www.youtube.com/watch?v=${videoId}`, fetcher);
    assert.equal(r.kind, "youtube");
    assert.ok(r.places.length >= 3, `expected at least 3 places, got ${r.places.length}`);
    const names = r.places.map((p) => p.name);
    assert.ok(names.includes("Kyoto"));
    assert.ok(names.includes("Osaka"));
    assert.ok(names.includes("Nara"));
    assert.ok(r.dates.some((d) => d === "2027-03-10"));
    assert.ok(r.prices.some((p) => /1200/.test(p)));
    assert.match(r.summary, /YouTube/);
  });

  test("article with dates and a price returns them and the surface data", async () => {
    const fetcher = fakeFetcher({
      "https://example.com/trip": {
        body: `<html><body><main><p>We spent January 5 in Rome, Italy and then February 12 in Florence, Italy. The hotel cost €180 per night.</p></main></body></html>`,
      },
    });
    const r = await tripFromLink("https://example.com/trip", fetcher);
    assert.equal(r.kind, "article");
    assert.ok(r.places.some((p) => p.name === "Rome" && p.city === "Italy"));
    assert.ok(r.places.some((p) => p.name === "Florence" && p.city === "Italy"));
    assert.ok(r.dates.some((d) => /January\s+5/i.test(d)));
    assert.ok(r.prices.some((p) => /180/.test(p)));
    assert.match(r.summary, /Article/);
  });

  test("a non-http URL is refused before any fetch", async () => {
    const fetcher = fakeFetcher({});
    await assert.rejects(tripFromLink("ftp://example.com/x", fetcher), /http and https/);
  });

  test("a page bigger than the limit is refused", async () => {
    const big = "x".repeat(TRIP_LINK_MAX_PAGE_BYTES + 1);
    const fetcher = fakeFetcher({
      "https://example.com/big": { body: big },
    });
    await assert.rejects(tripFromLink("https://example.com/big", fetcher), /too big/);
  });

  test("a transcript bigger than the limit is refused", async () => {
    const videoId = "bbbbbbbbbbb";
    const captionsUrl = "https://www.youtube.com/api/timedtext?v=bbbbbbbbbbb&lang=en";
    const bigXml = `<transcript><text>${"y".repeat(TRIP_LINK_MAX_TRANSCRIPT_BYTES + 1)}</text></transcript>`;
    const fetcher = fakeFetcher({
      [`https://www.youtube.com/watch?v=${videoId}`]: {
        body: `{"captionTracks":[{"baseUrl":"${captionsUrl}","languageCode":"en"}]}`,
      },
      [captionsUrl]: { type: "application/xml", body: bigXml },
    });
    await assert.rejects(tripFromLink(`https://www.youtube.com/watch?v=${videoId}`, fetcher), /too big/);
  });
});

describe("extractTripSignals", () => {
  test("finds place-in-place phrases and deduplicates them", () => {
    const s = extractTripSignals("We saw Kyoto in Japan and then Kyoto in Japan again.");
    assert.equal(s.places.filter((p) => p.name === "Kyoto").length, 1);
  });
});