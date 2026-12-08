import { test } from "node:test";
import assert from "node:assert/strict";
import { buildClusterNodes, httpPing, LinkProbes, nodeFromView } from "./cluster-nodes.js";
import type { DeviceView } from "./devices.js";

const view = (o: Partial<DeviceView> = {}): DeviceView => ({ id: "b", name: "Desk", platform: "win32", me: false, online: true, models: 0, lastSeen: "", profile: { ramMb: 65536, vramMb: 24576 }, ...o });
const self = { id: "this", online: true, freeVramGb: 8, freeRamGb: 16, link: "self" as const };

test("a discovered computer becomes a planner node; battery means light, asleep means offline", () => {
  const n = nodeFromView(view());
  assert.deepEqual([n.name, n.online, n.freeVramGb, n.freeRamGb, n.light], ["Desk", true, 20.4, 54.4, undefined]);
  assert.equal(nodeFromView(view({ profile: { ramMb: 16384, battery: true } })).light, true);
  assert.equal(nodeFromView(view({ asleepSince: "x" })).online, false);
  assert.equal(nodeFromView(view({ profile: undefined })).freeRamGb, 0);
});

test("httpPing times one authenticated health call and rejects on errors", async () => {
  let seen: { url: string; auth: string | undefined } | undefined;
  let t = 0;
  const ok = httpPing("http://10.0.0.5:7420/", "tok", async (url, init) => ((seen = { url, auth: init.headers.authorization }), { ok: true }), () => (t += 3));
  assert.equal(await ok(500), 3);
  assert.deepEqual(seen, { url: "http://10.0.0.5:7420/api/health", auth: "Bearer tok" });
  await assert.rejects(httpPing("http://x", "t", async () => ({ ok: false }))(500));
});

test("buildClusterNodes probes peers once per minute, wired peers can split, silent ones go offline", async () => {
  let pings = 0;
  let clock = 0;
  const probes = new LinkProbes(() => clock);
  const fast = () => async () => (pings++, 1);
  const views = [view({ me: true, id: "this" }), view({ id: "b" }), view({ id: "c", online: false }), view({ id: "d" })];
  const pingOf = (id: string) => (id === "d" ? undefined : fast());
  const nodes = await buildClusterNodes(self, views, pingOf, probes);
  assert.deepEqual(nodes.map((n) => [n.id, n.online, n.link]), [["this", true, "self"], ["b", true, "wired"], ["c", false, "wifi"], ["d", false, "wifi"]]);
  assert.equal(pings, 4, "4 pings for one reachable peer");
  await buildClusterNodes(self, views, pingOf, probes);
  assert.equal(pings, 4, "cached for a minute");
  clock = 61_000;
  await buildClusterNodes(self, views, pingOf, probes);
  assert.equal(pings, 8, "b is probed again; c is offline and d has no address, so neither is pinged");
});

test("a peer whose pings all fail is reported offline", async () => {
  const nodes = await buildClusterNodes(self, [view()], () => async () => Promise.reject(new Error("x")), new LinkProbes());
  assert.equal(nodes[1]!.online, false);
});

test("a computer running a game becomes a busy node (no heavy work)", () => {
  assert.equal(nodeFromView(view({ profile: { ramMb: 16384, game: true } })).busy, true);
  assert.equal(nodeFromView(view({ profile: { ramMb: 16384 } })).busy, undefined);
});
