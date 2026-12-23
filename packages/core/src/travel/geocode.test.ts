import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEOCODE_AGENT, GEOCODE_GAP_MS, Geocoder } from "./geocode.js";
import type { HttpFetch } from "./types.js";

const answer = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body }) as unknown as Awaited<ReturnType<HttpFetch>>;

/** A clock that moves only when slept on. */
function clock() {
  let t = 1_000_000;
  const waits: number[] = [];
  return { waits, now: () => t, sleep: async (ms: number) => { waits.push(ms); t += ms; } };
}

test("one request a second, with KesherAI's User-Agent; answers are kept on disk", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "geo-")), "g.json");
  const asked: string[] = [];
  const http: HttpFetch = async (url, init) => {
    assert.equal((init?.headers as Record<string, string>)["User-Agent"], GEOCODE_AGENT);
    asked.push(new URL(url).searchParams.get("q")!);
    return answer(200, url.includes("Nowhere") ? [] : [{ lat: "41.9", lon: "12.5" }]);
  };
  const c = clock();
  const r = await new Geocoder(file, http, c).lookup(["Hotel A", "Nowhere", "Hotel B"], "Rome");
  assert.deepEqual(asked, ["Hotel A, Rome", "Nowhere, Rome", "Hotel B, Rome"]);
  assert.deepEqual(c.waits, [GEOCODE_GAP_MS, GEOCODE_GAP_MS]);
  assert.deepEqual(Object.keys(r.points), ["Hotel A", "Hotel B"]);
  assert.equal(r.missing, 1);
  assert.match(await readFile(file, "utf8"), /hotel a\|rome/);
  const again = await new Geocoder(file, async () => assert.fail("asked again"), c).lookup(["Hotel A", "Nowhere"], "Rome");
  assert.equal(again.missing, 1);
});

test("only the first 20; a failed look is counted and tried again later; a refusal stops the call", async () => {
  let n = 0;
  const many = await new Geocoder(undefined, async () => { n++; return answer(200, []); }, clock()).lookup(Array.from({ length: 25 }, (_, i) => `H${i}`), "Rome");
  assert.equal(n, 20);
  assert.equal(many.missing, 25);
  let fail = true;
  const g = new Geocoder(undefined, async () => { if (fail) throw new Error("offline"); return answer(200, [{ lat: "1", lon: "2" }]); }, clock());
  assert.equal((await g.lookup(["A"], "Rome")).missing, 1);
  fail = false;
  assert.equal((await g.lookup(["A"], "Rome")).missing, 0);
  let calls = 0;
  await new Geocoder(undefined, async () => { calls++; return answer(429, {}); }, clock()).lookup(["A", "B", "C"], "Rome");
  assert.equal(calls, 1);
});
