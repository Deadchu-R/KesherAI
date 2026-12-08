import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanRunChoice, deviceProviderId, planWithChoice, SELF_NODE_ID } from "./cluster-choice.js";
import { planPlacement, type ClusterNode } from "./cluster-placement.js";

const me: ClusterNode = { id: SELF_NODE_ID, online: true, freeVramGb: 20, freeRamGb: 40, link: "self" };
const pc2: ClusterNode = { id: "abcdef1234567890", online: true, freeVramGb: 12, freeRamGb: 32, link: "wired", rttMs: 1 };
const laptop: ClusterNode = { id: "laptop0000000000", online: true, freeVramGb: 0, freeRamGb: 16, light: true, link: "wifi", rttMs: 20 };
const heavy = { modelGb: 8, heavy: true };

test("choice: only 'here' and device-… ids are accepted", () => {
  assert.equal(cleanRunChoice("here"), "here");
  assert.equal(cleanRunChoice("device-abcdef12"), "device-abcdef12");
  for (const bad of ["auto", "", "device-", "device-a b", "x", 3, null, undefined]) assert.equal(cleanRunChoice(bad), undefined);
});

test("choice: no choice is auto and equals the planner", () => {
  const o = planWithChoice([me, pc2], heavy, undefined);
  assert.equal(o.choice, "auto");
  assert.deepEqual(o.placement, planPlacement([me, pc2], heavy));
});

test("choice: a pin to another computer runs the job there, even when this one has room", () => {
  const o = planWithChoice([me, pc2], heavy, deviceProviderId(pc2.id) as `device-${string}`);
  assert.deepEqual(o.placement, { kind: "single", node: pc2.id, why: "fits" });
  assert.equal(o.refused, undefined);
});

test("choice: a pin to a laptop is refused for heavy work, allowed for light", () => {
  const pin = deviceProviderId(laptop.id) as `device-${string}`;
  assert.equal(planWithChoice([me, laptop], heavy, pin).refused, "light");
  assert.equal(planWithChoice([me, laptop], { modelGb: 2, heavy: false }, pin).placement.kind, "single");
});

test("choice: a game on the pinned computer refuses heavy work; auto moves it elsewhere", () => {
  const busy = { ...me, busy: true };
  assert.equal(planWithChoice([busy, pc2], heavy, "here").refused, "game-running");
  assert.deepEqual(planWithChoice([busy, pc2], heavy, undefined).placement, { kind: "single", node: pc2.id, why: "only-fit" });
  assert.deepEqual(planPlacement([busy], heavy), { kind: "none", why: "game-running" });
});

test("choice: offline, unknown and too small pins say why", () => {
  assert.equal(planWithChoice([me, { ...pc2, online: false }], heavy, deviceProviderId(pc2.id) as `device-${string}`).refused, "offline");
  assert.equal(planWithChoice([me], heavy, "device-zzzzzzzz").refused, "unknown-computer");
  assert.equal(planWithChoice([me, pc2], { modelGb: 15, heavy: true }, deviceProviderId(pc2.id) as `device-${string}`).refused, "too-small");
});
