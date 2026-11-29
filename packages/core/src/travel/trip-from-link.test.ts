import { test } from "node:test";
import assert from "node:assert/strict";
import { tripFromLink, type TripFromLinkDeps } from "./trip-from-link.js";
import type { HttpFetch, HttpInit } from "./types.js";

/** A fake network: answers by URL fragment, records every call. */
function fakeHttp(routes: Array<[string, (init?: HttpInit) => unknown | { status: number; body: unknown }]>): { http: HttpFetch; calls: Array<{ url: string; init?: HttpInit }> } {
  const calls: Array<{ url: string; init?: HttpInit }> = [];
  const http: HttpFetch = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    const r = routes.find(([frag]) => url.includes(frag));
    if (!r) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    const out = r[1](init) as { status?: number; body?: unknown } | unknown;
    const status = typeof out === "object" && out && "status" in out ? Number((out as { status: number }).status) : 200;
    const body = typeof out === "object" && out && "status" in out ? (out as { body: unknown }).body : out;
    return { ok: status < 400, status, json: async () => body, text: async () => String(body) };
  };
  return { http, calls };
}

const YOUTUBE_HTML = (tracks: Array<{ baseUrl: string; languageCode?: string }>) =>
  `<html><script>var ytInitialPlayerResponse = ${JSON.stringify({ captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks } } })}; var meta = {};</script></html>`;

const TRANSCRIPT_XML = (lines: string[]) =>
  `<?xml version="1.0" encoding="utf-8"?><transcript>${lines.map((l) => `<text start="0" dur="1">${l}</text>`).join("")}</transcript>`;

test("trip_from_link: YouTube transcript with three places, dates and a price", async () => {
  const transcript = [
    "Welcome to Rome, Italy.",
    "We will visit the Colosseum on 2027-03-12.",
    "Then walk to Vatican City and see Saint Peter's Basilica.",
    "The tour costs €45 per person.",
    "On 2027-03-13 we fly to Paris, France.",
  ].join(" ");
  const { http, calls } = fakeHttp([
    ["youtube.com/watch?v=abc123", () => YOUTUBE_HTML([{ baseUrl: "https://www.youtube.com/api/timedtext?v=abc123&lang=en", languageCode: "en" }])],
    ["api/timedtext?v=abc123", () => TRANSCRIPT_XML(transcript.split(" "))],
  ]);
  const deps: TripFromLinkDeps = { http };
  const r = await tripFromLink("https://www.youtube.com/watch?v=abc123", deps);
  assert.equal(r.kind, "youtube");
  assert.equal(r.url, "https://www.youtube.com/watch?v=abc123");
  assert.ok(r.places.length >= 3, `expected at least 3 places, got ${r.places.length}: ${r.places.map((p) => p.name).join(", ")}`);
  const names = r.places.map((p) => p.name);
  assert.ok(names.some((n) => /Rome/i.test(n)), "Rome missing");
  assert.ok(names.some((n) => /Colosseum/i.test(n)), "Colosseum missing");
  assert.ok(names.some((n) => /Vatican/i.test(n) || /Saint Peter/i.test(n)), "Vatican or Saint Peter missing");
  assert.deepEqual(r.dates, ["2027-03-12", "2027-03-13"]);
  assert.ok(r.prices.some((p) => p.amount === 45 && p.currency === "EUR"), "€45 missing");
  assert.ok(r.summary.length > 0 && r.summary.length <= 200);
  assert.ok(calls.every((c) => c.url.startsWith("https://")), "only https called");
});

test("trip_from_link: article with dates and a price", async () => {
  const html = `<html><head><title>Trip Plan</title></head><body>
    <p>Visit Kyoto, Japan on 2027-04-01.</p>
    <p>Stay at Grand Hotel ($120/night).</p>
    <p>On 2027-04-03 take the train to Tokyo Tower.</p>
  </body></html>`;
  const { http } = fakeHttp([["example.com/trip", () => html]]);
  const r = await tripFromLink("https://example.com/trip", { http });
  assert.equal(r.kind, "article");
  assert.ok(r.places.some((p) => /Kyoto/i.test(p.name)), "Kyoto missing");
  assert.ok(r.places.some((p) => /Tokyo Tower/i.test(p.name) || /Grand Hotel/i.test(p.name)), "Tokyo Tower or Grand Hotel missing");
  assert.deepEqual(r.dates, ["2027-04-01", "2027-04-03"]);
  assert.ok(r.prices.some((p) => p.amount === 120 && p.currency === "USD"), "$120 missing");
});

test("trip_from_link: refuses non-http URLs", async () => {
  const { http } = fakeHttp([]);
  await assert.rejects(tripFromLink("file:///etc/passwd", { http }), /Only http and https/);
  await assert.rejects(tripFromLink("ftp://example.com/x", { http }), /Only http and https/);
  await assert.rejects(tripFromLink("javascript:alert(1)", { http }), /Only http and https/);
});

test("trip_from_link: refuses a page larger than 2 MB", async () => {
  const big = "x".repeat(2 * 1024 * 1024 + 1);
  const { http } = fakeHttp([["example.com/big", () => big]]);
  await assert.rejects(tripFromLink("https://example.com/big", { http }), /Page too large/);
});

test("trip_from_link: refuses a YouTube video with no captions", async () => {
  const { http } = fakeHttp([["youtube.com/watch?v=nocap", () => "<html><script>var ytInitialPlayerResponse = {};</script></html>"]]);
  await assert.rejects(tripFromLink("https://www.youtube.com/watch?v=nocap", { http }), /Could not read the video's transcript/);
});

test("trip_from_link: refuses a page that returns HTTP 403", async () => {
  const { http } = fakeHttp([["example.com/no", () => ({ status: 403, body: "forbidden" })]]);
  await assert.rejects(tripFromLink("https://example.com/no", { http }), /refused \(HTTP 403\)/);
});