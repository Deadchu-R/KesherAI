import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  GEOCODER_USER_AGENT,
  MAX_STAYS_PER_CALL,
  NOMINATIM_MIN_INTERVAL_MS,
  geocodeCacheKey,
  geocodeStay,
  geocodeStays,
} from "./geocode.js";
import type { HttpFetch, HttpInit } from "./types.js";

function fakeFetch(handler: (url: string, init?: HttpInit) => Promise<Response>): HttpFetch {
  return async (url, init) => handler(url, init);
}

function jsonResponse(body: unknown, ok = true): Response {
  return new Response(JSON.stringify(body), {
    status: ok ? 200 : 500,
    headers: { "Content-Type": "application/json" },
  });
}

test("geocodeStay returns coordinates and sends a KesherAI User-Agent", async () => {
  const seen: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetch = fakeFetch(async (url, init) => {
    seen.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    return jsonResponse([{ lat: "32.0853", lon: "34.7818" }]);
  });
  const result = await geocodeStay("Hotel Dan", "Tel Aviv", { fetch });
  assert.deepEqual(result, { lat: 32.0853, lng: 34.7818 });
  assert.equal(seen.length, 1);
  assert.match(seen[0].url, /\/search\?format=jsonv2&limit=1&q=/);
  assert.match(seen[0].url, /Hotel%20Dan%20Tel%20Aviv/);
  assert.equal(seen[0].headers["User-Agent"], GEOCODER_USER_AGENT);
  assert.doesNotMatch(GEOCODER_USER_AGENT, /@|gmail|yahoo/);
});

test("geocodeStay returns null on no results, bad status and network error", async () => {
  assert.equal(await geocodeStay("X", "Y", { fetch: fakeFetch(async () => jsonResponse([])) }), null);
  assert.equal(
    await geocodeStay("X", "Y", { fetch: fakeFetch(async () => jsonResponse([], false)) }),
    null,
  );
  assert.equal(
    await geocodeStay("X", "Y", {
      fetch: fakeFetch(async () => {
        throw new Error("offline");
      }),
    }),
    null,
  );
});

test("geocodeStays paces requests at most one per second", async () => {
  let clock = 0;
  const sleeps: number[] = [];
  const requestTimes: number[] = [];
  const fetch = fakeFetch(async () => {
    requestTimes.push(clock);
    return jsonResponse([{ lat: "1", lon: "2" }]);
  });
  const { results, stats } = await geocodeStays(
    [
      { name: "A", city: "Tel Aviv" },
      { name: "B", city: "Haifa" },
      { name: "C", city: "Eilat" },
    ],
    {
      fetch,
      now: () => clock,
      sleep: async (ms) => {
        sleeps.push(ms);
        clock += ms;
      },
    },
  );
  assert.deepEqual(results, [
    { lat: 1, lng: 2 },
    { lat: 1, lng: 2 },
    { lat: 1, lng: 2 },
  ]);
  assert.deepEqual(stats, { lookedUp: 3, found: 3, failed: 0, cached: 0 });
  assert.deepEqual(sleeps, [NOMINATIM_MIN_INTERVAL_MS, NOMINATIM_MIN_INTERVAL_MS]);
  assert.deepEqual(requestTimes, [0, 1000, 2000]);
});

test("geocodeStays caps at the first 20 stays", async () => {
  let calls = 0;
  const fetch = fakeFetch(async () => {
    calls++;
    return jsonResponse([{ lat: "1", lon: "2" }]);
  });
  const stays = Array.from({ length: 25 }, (_, i) => ({ name: `Stay ${i}`, city: "Tel Aviv" }));
  const { results, stats } = await geocodeStays(stays, { fetch, minIntervalMs: 0 });
  assert.equal(results.length, MAX_STAYS_PER_CALL);
  assert.equal(calls, MAX_STAYS_PER_CALL);
  assert.equal(stats.lookedUp, MAX_STAYS_PER_CALL);
});

test("geocodeStays counts failures and leaves the stay without coordinates", async () => {
  const fetch = fakeFetch(async (url) =>
    url.includes("Good") ? jsonResponse([{ lat: "3", lon: "4" }]) : jsonResponse([]),
  );
  const { results, stats } = await geocodeStays(
    [
      { name: "Good", city: "Tel Aviv" },
      { name: "Bad", city: "Nowhere" },
    ],
    { fetch, minIntervalMs: 0 },
  );
  assert.deepEqual(results, [{ lat: 3, lng: 4 }, null]);
  assert.deepEqual(stats, { lookedUp: 2, found: 1, failed: 1, cached: 0 });
});

test("geocodeStays caches on disk and hits the cache on the second call", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-geocode-"));
  const cachePath = join(dir, "cache.json");
  try {
    let calls = 0;
    const fetch = fakeFetch(async () => {
      calls++;
      return jsonResponse([{ lat: "32.1", lon: "34.8" }]);
    });
    const stays = [{ name: "Hotel Dan", city: "Tel Aviv" }];
    const first = await geocodeStays(stays, { fetch, cachePath, minIntervalMs: 0 });
    assert.deepEqual(first.results, [{ lat: 32.1, lng: 34.8 }]);
    assert.equal(calls, 1);
    const saved = JSON.parse(await readFile(cachePath, "utf8")) as {
      entries: Record<string, unknown>;
    };
    assert.deepEqual(saved.entries[geocodeCacheKey("Hotel Dan", "Tel Aviv")], {
      lat: 32.1,
      lng: 34.8,
    });

    const second = await geocodeStays(stays, { fetch, cachePath, minIntervalMs: 0 });
    assert.deepEqual(second.results, [{ lat: 32.1, lng: 34.8 }]);
    assert.equal(calls, 1, "second call must not fetch");
    assert.deepEqual(second.stats, { lookedUp: 1, found: 1, failed: 0, cached: 1 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("geocodeStays caches failures too, so a bad stay is not re-asked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-geocode-"));
  const cachePath = join(dir, "cache.json");
  try {
    let calls = 0;
    const fetch = fakeFetch(async () => {
      calls++;
      return jsonResponse([]);
    });
    const stays = [{ name: "Ghost", city: "Nowhere" }];
    await geocodeStays(stays, { fetch, cachePath, minIntervalMs: 0 });
    const second = await geocodeStays(stays, { fetch, cachePath, minIntervalMs: 0 });
    assert.deepEqual(second.results, [null]);
    assert.equal(calls, 1);
    assert.deepEqual(second.stats, { lookedUp: 1, found: 0, failed: 1, cached: 1 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
