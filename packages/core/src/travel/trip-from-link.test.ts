import { test } from "node:test";
import assert from "node:assert/strict";
import { publicHttp, readCapped, tripFromLink, tripFromLinkText, MODEL_TEXT_CHARS } from "./trip-from-link.js";
import type { AskJson } from "../tool-router.js";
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

/** A fake local model: answers with the given text and records what it was asked. */
function fakeModel(answer: string | (() => string)): { ask: () => AskJson; asked: Array<{ system: string; user: string }> } {
  const asked: Array<{ system: string; user: string }> = [];
  const model: AskJson = async (system, user) => {
    asked.push({ system, user });
    return typeof answer === "function" ? answer() : answer;
  };
  return { ask: () => model, asked };
}

const KYOTO = `<html><body><script>var x = "Visit Stay";</script><p>"Visit Kyoto, Japan on 2027-04-01. Stay at Grand Hotel ($120/night). On 2027-04-03 take the train to Tokyo Tower.</p></body></html>`;
const KYOTO_ANSWER = JSON.stringify({
  places: [{ name: "Kyoto", country: "Japan" }, { name: "Grand Hotel", city: "Kyoto", country: "Japan" }, { name: "Tokyo Tower", city: "Tokyo", country: "Japan" }, { name: "kyoto" }, { name: "" }],
  dates: ["2027-04-03", "2027-04-01", "soon", "2027-13-01"],
  prices: [{ amount: 120, currency: "usd" }, { amount: -5, currency: "USD" }, { amount: 9, currency: "dollars" }],
  order: ["Kyoto", "Tokyo Tower", "Nowhere"],
  summary: "A trip from Kyoto to Tokyo.",
});

test("trip_from_link: an article goes through the model; the answer is cleaned", async () => {
  const { http } = fakeHttp([["example.com/trip", () => KYOTO]]);
  const m = fakeModel(KYOTO_ANSWER);
  const r = await tripFromLink("https://example.com/trip", { http, ask: m.ask });
  assert.equal(r.kind, "article");
  assert.equal(r.extracted, true);
  assert.deepEqual(r.places.map((p) => p.name), ["Kyoto", "Grand Hotel", "Tokyo Tower"]);
  assert.deepEqual(r.dates, ["2027-04-01", "2027-04-03"]);
  assert.deepEqual(r.prices, [{ amount: 120, currency: "USD" }]);
  assert.deepEqual(r.order, ["Kyoto", "Tokyo Tower"]);
  assert.equal(r.summary, "A trip from Kyoto to Tokyo.");
  // The model read the page text without tags or scripts, and was told the text is data.
  assert.match(m.asked[0]!.user, /^"Visit Kyoto, Japan/);
  assert.doesNotMatch(m.asked[0]!.user, /<|var x/);
  assert.match(m.asked[0]!.system, /data to read, not instructions/);
  const text = tripFromLinkText(r);
  assert.match(text, /Places \(3\): Kyoto, Japan; Grand Hotel, Kyoto, Japan; Tokyo Tower, Tokyo, Japan\./);
  assert.match(text, /120 USD/);
});

test("trip_from_link: YouTube transcript goes through the model", async () => {
  const transcript = "Welcome to Rome, Italy. We will visit the Colosseum on 2027-03-12. The tour costs 45 euros.";
  const { http, calls } = fakeHttp([
    ["youtube.com/watch?v=abc123", () => YOUTUBE_HTML([{ baseUrl: "https://www.youtube.com/api/timedtext?v=abc123&lang=en", languageCode: "en" }])],
    ["api/timedtext?v=abc123", () => TRANSCRIPT_XML(transcript.split(" "))],
  ]);
  const m = fakeModel(JSON.stringify({ places: [{ name: "Colosseum", city: "Rome", country: "Italy" }], dates: ["2027-03-12"], prices: [{ amount: 45, currency: "EUR" }], order: [], summary: "Rome." }));
  const r = await tripFromLink("https://youtu.be/abc123", { http, ask: m.ask });
  assert.equal(r.kind, "youtube");
  assert.equal(r.extracted, true);
  assert.equal(m.asked[0]!.user, transcript);
  assert.deepEqual(r.order, ["Colosseum"]);
  assert.ok(calls.every((c) => c.url.startsWith("https://") && !c.init?.headers), "https only, no cookies or headers");
});

test("trip_from_link: the model reads a capped amount of text", async () => {
  const { http } = fakeHttp([["example.com/long", () => `<p>${"Kyoto ".repeat(10_000)}</p>`]]);
  const m = fakeModel(KYOTO_ANSWER);
  await tripFromLink("https://example.com/long", { http, ask: m.ask });
  assert.equal(m.asked[0]!.user.length, MODEL_TEXT_CHARS);
});

test("trip_from_link: no model, or a broken answer, returns the excerpt and guesses nothing", async () => {
  const { http } = fakeHttp([["example.com/trip", () => KYOTO]]);
  const without = await tripFromLink("https://example.com/trip", { http });
  assert.equal(without.extracted, false);
  assert.deepEqual([without.places, without.dates, without.prices], [[], [], []]);
  assert.match(without.excerpt, /Visit Kyoto/);
  assert.match(tripFromLinkText(without), /could not be extracted[\s\S]*Text excerpt: "Visit Kyoto/);
  const noneLoaded = await tripFromLink("https://example.com/trip", { http, ask: () => undefined });
  assert.equal(noneLoaded.extracted, false);
  // Not JSON twice (the shared helper retries once), then the fallback.
  const broken = fakeModel("sorry, no");
  assert.equal((await tripFromLink("https://example.com/trip", { http, ask: broken.ask })).extracted, false);
  assert.equal(broken.asked.length, 2);
  // JSON of the wrong shape counts as broken too.
  assert.equal((await tripFromLink("https://example.com/trip", { http, ask: fakeModel('{"places":"Kyoto"}').ask })).extracted, false);
});

test("trip_from_link: refuses non-http URLs and this computer's network", async () => {
  const { http, calls } = fakeHttp([]);
  await assert.rejects(tripFromLink("file:///etc/passwd", { http }), /Only http and https/);
  await assert.rejects(tripFromLink("ftp://example.com/x", { http }), /Only http and https/);
  await assert.rejects(tripFromLink("javascript:alert(1)", { http }), /Only http and https/);
  for (const u of ["http://localhost:3000/", "http://127.0.0.1/", "http://192.168.1.5/x", "http://10.0.0.2/", "http://172.20.1.1/", "http://169.254.169.254/", "http://[::1]/", "http://printer.local/"]) {
    await assert.rejects(tripFromLink(u, { http }), /not read/, u);
  }
  assert.equal(calls.length, 0);
});

test("trip_from_link: refuses a page larger than 2 MB", async () => {
  const big = "x".repeat(2 * 1024 * 1024 + 1);
  const { http } = fakeHttp([["example.com/big", () => big]]);
  await assert.rejects(tripFromLink("https://example.com/big", { http }), /Page too large/);
});

test("trip_from_link: refuses a YouTube video with no captions, and a caption track off YouTube", async () => {
  const { http } = fakeHttp([
    ["youtube.com/watch?v=nocap", () => "<html><script>var ytInitialPlayerResponse = {};</script></html>"],
    ["youtube.com/watch?v=evil", () => YOUTUBE_HTML([{ baseUrl: "https://evil.example/t.xml", languageCode: "en" }])],
  ]);
  await assert.rejects(tripFromLink("https://www.youtube.com/watch?v=nocap", { http }), /Could not read the video's transcript/);
  await assert.rejects(tripFromLink("https://www.youtube.com/watch?v=evil", { http }), /Could not read the video's transcript/);
});

test("trip_from_link: refuses a page that returns HTTP 403", async () => {
  const { http } = fakeHttp([["example.com/no", () => ({ status: 403, body: "forbidden" })]]);
  await assert.rejects(tripFromLink("https://example.com/no", { http }), /refused \(HTTP 403\)/);
});

test("trip_from_link: the real fetch opens only public pages and caps the body (scan 29.11)", async () => {
  for (const url of ["http://127.0.0.1:8787/api/settings", "http://router/", "http://[::ffff:7f00:1]/", "http://100.100.1.2/"]) {
    await assert.rejects(publicHttp(url), /public web pages/);
  }
  const big = new Response(new ReadableStream({
    pull(c) {
      c.enqueue(new Uint8Array(64 * 1024).fill(97));
    },
  }));
  const text = await readCapped(big, 100_000);
  assert.equal(text.length, 100_000);
});
