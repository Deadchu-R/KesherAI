/** Golden cases for cluster_nodes.rs (MD2.3): cluster-nodes.ts and the probe it runs. Made-up data only. */
import { classifyLink } from "../../../packages/shared/src/cluster-probe.js";
import { buildClusterNodes, httpPing, LINK_TTL_MS, LinkProbes, nodeFromView } from "../../../packages/core/src/cluster-nodes.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

add("const", null, [LINK_TTL_MS]);

for (const [url, ok, fail] of [["http://10.0.0.2:4173", true, false], ["http://10.0.0.2:4173///", false, false], ["http://pc.local/base/", true, true]] as const) {
  let seen: unknown;
  let now = 100;
  const ping = httpPing(url, "tok-made-up", async (u, init) => {
    seen = [u, init.headers.authorization];
    now += 7.25;
    if (fail) throw new Error("down");
    return { ok };
  }, () => now);
  const out = await ping(500).then((ms) => ({ ms }), (e: Error) => ({ error: e.message }));
  add("ping", { url, token: "tok-made-up", ok, fail }, { seen, ...out });
}

for (const [samples, sent] of [[[], 4], [[1, 2, 3, 4], 4], [[1, 2, 3], 4], [[5, 5, 5, 15], 4], [[5, 5, 5, 15.1], 4], [[5.04, 6, 6, 6], 4], [[2.25, 1.15, 9, 3], 4], [[-1, 4], 2]] as const) add("classify", { samples, sent }, classifyLink([...samples], sent));

const views: any[] = [
  { id: "me", name: "Desk", online: true, me: true },
  { id: "a", name: "Tower", online: true, profile: { vramMb: 24576, ramMb: 65536 } },
  { id: "b", name: "Laptop", online: true, profile: { vramMb: 0, ramMb: 16000, battery: true } },
  { id: "c", name: "Sleeper", online: true, asleepSince: 1700000000000, profile: { vramMb: 8192, ramMb: 32768, game: "Made Up Game" } },
  { id: "d", name: "Bare", online: false },
  { id: "e", name: "No address", online: true, profile: { ramMb: -5, vramMb: 1234, game: "", battery: false } },
  { id: "f", name: "מחשב", online: true, asleepSince: 0, profile: { vramMb: 11, ramMb: 1 } },
];
for (const v of views) add("node", v, nodeFromView(v));

const self = { id: "me", name: "Desk", online: true, freeVramGb: 8, freeRamGb: 16, link: "self" as const };
// Each peer's round trips (null = lost); the same cache across the steps, moved in time.
const trips: Record<string, Array<number | null>> = { a: [1, 2, 1, 2], b: [20, null, 30, 25], f: [null, null, null, null] };
let clock = 0;
const probes = new LinkProbes(() => clock);
const steps: unknown[] = [];
for (const at of [0, 59_999, 60_000, 61_000]) {
  clock = at;
  const pinged: string[] = [];
  const next: Record<string, number> = {};
  const out = await buildClusterNodes(self, views, (id) => (trips[id] ? async () => {
    pinged.push(id);
    const t = trips[id]![(next[id] = (next[id] ?? -1) + 1)];
    if (t === null || t === undefined) throw new Error("lost");
    return t;
  } : undefined), probes);
  steps.push({ pinged: pinged.sort(), nodes: out });
}
add("build", { self, views, trips, at: [0, 59_999, 60_000, 61_000] }, steps);

writeGolden("cluster-nodes", cases);
