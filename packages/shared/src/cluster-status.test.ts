import { test } from "node:test";
import assert from "node:assert/strict";
import { clusterStatus } from "./cluster-status.js";
import type { ClusterNode } from "./cluster-placement.js";

const node = (o: Partial<ClusterNode> & { id: string }): ClusterNode => ({ online: true, freeVramGb: 0, freeRamGb: 0, link: "wired", ...o });

test("status: one computer is not multi and runs the job", () => {
  const s = clusterStatus([node({ id: "pc", link: "self", freeVramGb: 24 })], { modelGb: 10, heavy: true });
  assert.equal(s.multi, false);
  assert.deepEqual(s.rows.map((r) => [r.id, r.state, r.role, r.capacityGb]), [["pc", "self", "runs", 24]]);
});

test("status: split marks both computers as parts, this one first, offline last", () => {
  const s = clusterStatus(
    [node({ id: "b", freeVramGb: 12, rttMs: 1.4 }), node({ id: "z", online: false, freeVramGb: 48 }), node({ id: "a", link: "self", freeVramGb: 16 })],
    { modelGb: 24, heavy: true },
  );
  assert.equal(s.placement.kind, "split");
  assert.deepEqual(s.rows.map((r) => [r.id, r.state, r.role]), [["a", "self", "part"], ["b", "wired", "part"], ["z", "offline", "idle"]]);
  assert.equal(s.rows[1]!.rttMs, 1);
});

test("status: a laptop is flagged light and idle for heavy work; RAM is used without a GPU", () => {
  const s = clusterStatus([node({ id: "pc", link: "self", freeVramGb: 24 }), node({ id: "lap", light: true, freeRamGb: 11.26, link: "wifi" })], { modelGb: 8, heavy: true });
  const lap = s.rows.find((r) => r.id === "lap")!;
  assert.deepEqual([lap.light, lap.role, lap.capacityGb, lap.state], [true, "idle", 11.3, "wifi"]);
});

test("status: nothing online gives the reason and offline rows", () => {
  const s = clusterStatus([node({ id: "x", online: false })], { modelGb: 1, heavy: false });
  assert.deepEqual(s.placement, { kind: "none", why: "no-computer-online" });
  assert.equal(s.rows[0]!.state, "offline");
});

test("status: a game-busy computer is flagged and idle; a pin is applied and its refusal reported", () => {
  const nodes = [node({ id: "pc", link: "self", freeVramGb: 24, busy: true }), node({ id: "abcdef1234", freeVramGb: 12, rttMs: 1 })];
  const auto = clusterStatus(nodes, { modelGb: 8, heavy: true });
  assert.deepEqual(auto.placement, { kind: "single", node: "abcdef1234", why: "only-fit" });
  assert.equal(auto.rows.find((r) => r.id === "pc")!.busy, true);
  assert.equal(auto.choice, "auto");
  const pinned = clusterStatus(nodes, { modelGb: 8, heavy: true }, "here");
  assert.equal(pinned.refused, "game-running");
  assert.equal(pinned.choice, "here");
});
