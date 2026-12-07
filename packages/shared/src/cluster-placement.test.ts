import { test } from "node:test";
import assert from "node:assert/strict";
import { planPlacement, type ClusterNode } from "./cluster-placement.js";

const pc: ClusterNode = { id: "pc", online: true, freeVramGb: 20, freeRamGb: 40, link: "self" };
const other: ClusterNode = { id: "pc2", online: true, freeVramGb: 12, freeRamGb: 32, link: "wired", rttMs: 1 };
const laptop: ClusterNode = { id: "laptop", online: true, freeVramGb: 0, freeRamGb: 8, light: true, link: "wifi", rttMs: 20 };

test("placement: a model that fits on the asking computer stays there", () => {
  assert.deepEqual(planPlacement([pc, other], { modelGb: 15, heavy: true }), { kind: "single", node: "pc", why: "fits" });
});

test("placement: when it fits only on another computer, the one with most room gets it", () => {
  const weak: ClusterNode = { ...pc, freeVramGb: 4 };
  assert.deepEqual(planPlacement([weak, other], { modelGb: 10, heavy: true }), { kind: "single", node: "pc2", why: "only-fit" });
});

test("placement: a laptop never gets heavy work, but may take light work", () => {
  const weak: ClusterNode = { ...pc, online: false };
  assert.deepEqual(planPlacement([weak, laptop], { modelGb: 2, heavy: true }), { kind: "none", why: "light-only" });
  assert.deepEqual(planPlacement([weak, laptop], { modelGb: 2, heavy: false }), { kind: "single", node: "laptop", why: "only-fit" });
});

test("placement: nothing online", () => {
  assert.deepEqual(planPlacement([{ ...pc, online: false }], { modelGb: 1, heavy: false }), { kind: "none", why: "no-computer-online" });
  assert.deepEqual(planPlacement([], { modelGb: 1, heavy: false }), { kind: "none", why: "no-computer-online" });
});

test("placement: an oversized model is split over wired computers, biggest first", () => {
  assert.deepEqual(planPlacement([other, pc], { modelGb: 30, heavy: true }), { kind: "split", nodes: ["pc", "pc2"], why: "pooled-wired" });
});

test("placement: a Wi-Fi or unmeasured link never carries a split; the reason says so", () => {
  const wifi: ClusterNode = { ...other, link: "wifi" };
  assert.deepEqual(planPlacement([pc, wifi], { modelGb: 30, heavy: true }), { kind: "none", why: "split-needs-wired-link" });
  const unmeasured: ClusterNode = { ...other, rttMs: undefined };
  assert.equal(planPlacement([pc, unmeasured], { modelGb: 30, heavy: true }).kind, "none");
  const far: ClusterNode = { ...other, rttMs: 40 };
  assert.equal(planPlacement([pc, far], { modelGb: 30, heavy: true }).kind, "none");
});

test("placement: too big even for everything together", () => {
  assert.deepEqual(planPlacement([pc, other], { modelGb: 80, heavy: true }), { kind: "none", why: "too-big" });
});
