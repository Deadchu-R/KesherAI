import test from "node:test";
import assert from "node:assert/strict";
import { planPlacement, type ClusterNode } from "./cluster-placement.js";
import { rpcSplitArgs, splitShares, validRpcAddress } from "./cluster-split.js";

const node = (id: string, vram: number, link: ClusterNode["link"] = "wired"): ClusterNode => ({ id, online: true, freeVramGb: vram, freeRamGb: 16, link, rttMs: 1 });
const nodes = [node("a", 24, "self"), node("b", 12)];
const placement = planPlacement(nodes, { modelGb: 30, heavy: true });

test("shares follow the room each computer has", () => {
  const s = splitShares(nodes, placement, 30);
  assert.deepEqual(s.map((x) => x.node), ["a", "b"]);
  assert.ok(s[0]!.ratio > s[1]!.ratio);
  assert.ok(Math.abs(s.reduce((t, x) => t + x.ratio, 0) - 1) < 0.01);
  assert.ok(Math.abs(s.reduce((t, x) => t + x.gb, 0) - 30) < 0.2);
});

test("no shares unless the placement is a split with enough room", () => {
  assert.deepEqual(splitShares(nodes, { kind: "single", node: "a", why: "fits" }, 10), []);
  assert.deepEqual(splitShares(nodes, placement, 0), []);
  assert.deepEqual(splitShares(nodes, placement, 34), []); // 24+12 minus 2x1.5 headroom = 33 GB of room
});

test("engine arguments put this computer first and check addresses", () => {
  const s = splitShares(nodes, placement, 30);
  const args = rpcSplitArgs(s, "a", { b: "192.168.1.20:50052" });
  assert.equal(args?.[0], "--rpc");
  assert.equal(args?.[1], "192.168.1.20:50052");
  assert.match(args![3]!, /^0\.\d+,0\.\d+$/);
  assert.equal(rpcSplitArgs(s, "a", {}), null);
  assert.equal(rpcSplitArgs(s, "a", { b: "x; rm -rf /:1" }), null);
  assert.equal(rpcSplitArgs(s, "zzz", { b: "h:1" }), null);
});

test("rpc address check", () => {
  assert.ok(validRpcAddress("desk-pc.local:50052"));
  assert.ok(!validRpcAddress("host:0"));
  assert.ok(!validRpcAddress("host:70000"));
  assert.ok(!validRpcAddress("a b:1"));
});
