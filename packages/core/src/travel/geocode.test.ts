import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { geocodeStays } from "./geocode.js";
import type { HttpFetch } from "./types.js";

function fake(body: unknown, ok = true) {
  const calls: { url: string; ua?: string; at: number }[] = [];
  const clock = { t: 0 };
  const fetch: HttpFetch = async (url, init) => {
    calls.push({ url, ua: init?.headers?.["User-Agent"], at: clock.t });
    return { ok, status: ok ? 200 : 500, json: async () => body, text: async () => "" };
  };
  return { calls, clock, fetch, now: () => clock.t, sleep: async (ms: number) => void (clock.t += ms) };
}

test("geocode: one request a second, a cache hit on the second call, failures counted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "geo-"));
  try {
    const cacheFile = join(dir, "geo.json");
    const f = fake([{ lat: "51.5", lon: "-0.12" }]);
    const stays = [
      { name: "Hotel A", city: "London" },
      { name: "Hotel B", city: "London" },
    ];
    const r1 = await geocodeStays(stays, { fetch: f.fetch, cacheFile, now: f.now, sleep: f.sleep });
    assert.equal(r1.requested, 2);
    assert.deepEqual(r1.points[0], { lat: 51.5, lon: -0.12 });
    assert.equal(f.calls[1].at - f.calls[0].at, 1000);
    assert.equal(f.calls[0].ua, "KesherAI-travel-map/1.0");
    const r2 = await geocodeStays(stays, { fetch: f.fetch, cacheFile, now: f.now, sleep: f.sleep });
    assert.equal(r2.cached, 2);
    assert.equal(r2.requested, 0);
    assert.equal(f.calls.length, 2);

    const bad = fake({}, false);
    const r3 = await geocodeStays([{ name: "X", city: "Y" }], { fetch: bad.fetch, cacheFile, now: bad.now, sleep: bad.sleep });
    assert.equal(r3.failed, 1);
    assert.equal(r3.points[0], null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("geocode: only the first 20 stays are asked", async () => {
  const dir = await mkdtemp(join(tmpdir(), "geo-"));
  try {
    const f = fake([]);
    const stays = Array.from({ length: 25 }, (_, i) => ({ name: `H${i}`, city: "C" }));
    const r = await geocodeStays(stays, { fetch: f.fetch, cacheFile: join(dir, "g.json"), now: f.now, sleep: f.sleep });
    assert.equal(f.calls.length, 20);
    assert.equal(r.skipped, 5);
    assert.equal(r.points.length, 25);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
