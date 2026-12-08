import { test } from "node:test";
import assert from "node:assert/strict";
import { applyLinkReading, classifyLink, probeLink, PROBE_PINGS, PROBE_TIMEOUT_MS } from "./cluster-probe.js";
import { planPlacement } from "./cluster-placement.js";

test("probe: fast steady answers are a wired link", () => {
  assert.deepEqual(classifyLink([1, 2, 1, 1], 4), { link: "wired", rttMs: 1, answered: 4 });
});

test("probe: a lost ping or a slow median is wifi; no answer is down", () => {
  assert.equal(classifyLink([1, 1, 1], 4).link, "wifi");
  assert.equal(classifyLink([12, 15, 11, 14], 4).link, "wifi");
  assert.equal(classifyLink([1, 1, 1, 40], 4).link, "wifi");
  assert.deepEqual(classifyLink([], 4), { link: "down", answered: 0 });
});

test("probe: pings one after another with the time limit, failures never throw", async () => {
  const seen: number[] = [];
  let n = 0;
  const reading = await probeLink(async (t) => {
    seen.push(t);
    n++;
    if (n === 2) throw new Error("timeout");
    return 2;
  });
  assert.equal(seen.length, PROBE_PINGS);
  assert.ok(seen.every((t) => t === PROBE_TIMEOUT_MS));
  assert.deepEqual(reading, { link: "wifi", rttMs: 2, answered: 3 });
  assert.deepEqual(await probeLink(async () => { throw new Error("x"); }), { link: "down", answered: 0 });
});

test("probe: the reading feeds the planner", () => {
  const base = { id: "pc2", online: true, freeVramGb: 12, freeRamGb: 32, link: "wifi" as const };
  const wired = applyLinkReading(base, { link: "wired", rttMs: 1, answered: 4 });
  assert.deepEqual([wired.link, wired.rttMs, wired.online], ["wired", 1, true]);
  const down = applyLinkReading(base, { link: "down", answered: 0 });
  assert.equal(down.online, false);
  const pc = { id: "pc", online: true, freeVramGb: 20, freeRamGb: 40, link: "self" as const };
  assert.ok(planPlacement([pc, down], { modelGb: 10, heavy: true }));
});
