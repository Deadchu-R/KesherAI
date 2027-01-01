/**
 * DH6.2 (docs/RUST_TASKS.md): a recording of Wake-on-LAN as the TypeScript does it today: the magic packet, which
 * computers can be woken from which interface, and POST /api/devices/:id/wake. The network interfaces and the UDP
 * socket are stand-ins: nothing is sent on any network. Every address and name is made up.
 *
 * Writes `wake.jsonl`; `packages/core/src/wake-on-lan.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `packet`, `destinations` (with the adapters this computer would publish) and `route` (steps in one story).
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/wake.ts`.
 *
 * Host calls (what a port of this part must be given): the network interfaces, one UDP broadcast from a local address,
 * the clock, and the devices list.
 */
import dgram from "node:dgram";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { mock } from "node:test";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
mock.timers.enable({ apis: ["Date"], now: T0 });

let interfaces: Record<string, Obj[]> = {};
let failing: string[] = [];
let sent: Obj[] = [];
mock.method(os, "networkInterfaces", () => interfaces);
mock.method(dgram, "createSocket", () => {
  let source = "";
  let broadcasting = false;
  return {
    once: () => undefined,
    bind: (_port: number, address: string, ready: () => void) => {
      source = address;
      ready();
    },
    setBroadcast: (on: boolean) => {
      broadcasting = on;
    },
    send: (packet: Buffer, port: number, to: string, done: (e?: Error) => void) => {
      sent.push({ source, to, port, broadcasting, packet: packet.toString("hex") });
      done(failing.includes(source) ? new Error("no route") : undefined);
    },
    close: () => undefined,
  };
});
syncBuiltinESMExports();

const { magicPacket, wakeAdapters, wakeDestinations } = await import("../../../packages/core/src/wake-on-lan.js");
const { Devices } = await import("../../../packages/core/src/devices.js");
const { deviceRoutes } = await import("../../../packages/core/src/routes/devices.js");

const lines: Obj[] = [];

lines.push({
  part: "packet",
  cases: ["02:aa:BB:04:05:06", "00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", "", "02-00-00-00-00-01", "02:00:00:00:00", "02:00:00:00:00:01:02", "02:00:00:00:00:gg", " 02:00:00:00:00:01", "02:00:00:00:00:01\n", "020000000001"].map((mac) => {
    try {
      return { mac, packet: magicPacket(mac).toString("hex") };
    } catch (e) {
      return { mac, error: (e as Error).message };
    }
  }),
});

const nic = (address: string, netmask: string, mac = "02:00:00:00:10:01", more: Obj = {}) => ({ address, netmask, mac, family: "IPv4", internal: false, ...more });
const peer = (address: unknown, mac: unknown) => ({ address, mac });

const many = [
  nic("192.168.10.20", "255.255.255.0"),
  nic("10.20.0.5", "255.255.0.0"),
  nic("172.16.0.10", "255.255.255.0"),
  nic("172.31.1.10", "255.255.255.0"),
  nic("192.168.7.130", "255.255.255.192"),
  nic("172.15.0.10", "255.255.255.0"),
  nic("172.32.0.10", "255.255.255.0"),
  nic("100.64.0.9", "255.192.0.0"),
  nic("192.0.2.10", "255.255.255.0"),
  nic("192.168.20.1", "0.0.0.0"),
  nic("192.168.21.1", "255.255.255.255"),
  nic("192.168.22.1", "255.255.255.0", "00:00:00:00:00:00"),
  nic("192.168.23.1", "255.255.255.0", "01:00:00:00:00:01"),
  nic("192.168.24.1", "255.255.255.0", "02:00:00:00:10:02", { internal: true }),
  nic("192.168.25.1", "255.255.255.0", "02:00:00:00:10:03", { family: "IPv6" }),
];
const targets = [
  peer("192.168.10.42", "02:AA:BB:CC:DD:01"),
  peer("10.20.30.40", "02:00:00:00:00:02"),
  peer("172.16.0.10", "02:00:00:00:00:03"),
  peer("172.16.0.0", "02:00:00:00:00:04"),
  peer("172.16.0.255", "02:00:00:00:00:05"),
  peer("172.16.0.20", "00:00:00:00:00:00"),
  peer("172.16.0.21", "01:00:00:00:00:01"),
  peer("172.16.0.23", "ff:ff:ff:ff:ff:ff"),
  peer("172.16.0.24", "02-00-00-00-00-01"),
  peer("172.16.0.25", "02:00:00:00:00:0a"),
  peer("172.31.1.25", "0a:00:00:00:00:0b"),
  peer("172.15.0.25", "02:00:00:00:00:0c"),
  peer("172.32.0.25", "02:00:00:00:00:0d"),
  peer("192.168.7.127", "02:00:00:00:00:0e"),
  peer("192.168.7.140", "02:00:00:00:00:0f"),
  peer("192.168.7.191", "02:00:00:00:00:10"),
  peer("192.168.20.5", "02:00:00:00:00:11"),
  peer("192.168.22.5", "02:00:00:00:00:12"),
  peer("192.168.23.5", "02:00:00:00:00:13"),
  peer("192.168.24.5", "02:00:00:00:00:14"),
  peer("192.168.25.5", "02:00:00:00:00:15"),
  peer("100.64.0.20", "02:00:00:00:00:16"),
  peer("192.168.010.9", "02:00:00:00:00:17"),
  peer(7, "02:00:00:00:00:18"),
  peer("192.168.10.43", null),
  null,
];

interfaces = { made_up: many, empty: [] };
lines.push({
  part: "destinations",
  interfaces: many,
  published: wakeAdapters(),
  cases: [targets, [], "not a list"].map((adapters) => ({ adapters, out: wakeDestinations(adapters as never) })),
});

interfaces = { made_up: [nic("192.168.10.20", "255.255.255.0"), nic("10.20.0.5", "255.255.0.0")] };
const views = [
  { id: "me", name: "Here", me: true, online: false },
  { id: "asleep", name: "Asleep", me: false, online: false },
  { id: "awake", name: "Awake", me: false, online: true },
  { id: "plain", name: "Plain", me: false, online: false },
  { id: "both", name: "Both", me: false, online: false },
];
const entries = [
  { id: "me", wakeAdapters: [peer("192.168.10.20", "02:00:00:00:10:01")] },
  { id: "asleep", wakeAdapters: [peer("192.168.10.42", "02:AA:BB:CC:DD:01")] },
  { id: "awake", wakeAdapters: [peer("192.168.10.43", "02:00:00:00:00:02")] },
  { id: "both", wakeAdapters: [peer("192.168.10.44", "02:00:00:00:00:03"), peer("10.20.30.40", "02:00:00:00:00:04")] },
];
const devices = Object.assign(Object.create(Devices.prototype) as object, {
  views, entries, wakeUntil: new Map<string, number>(), checking: new Map(), d: { google: { connected: false }, config: { id: "me", share: false, syncSettings: false } },
}) as InstanceType<typeof Devices>;
const app = Fastify();
await deviceRoutes(app, { devices: { wake: (id: string) => devices.wake(id), status: () => ({ devices: devices.status().devices }) } } as never);

const steps: Obj[] = [];
for (const [wait, id, fail] of [
  [0, "nobody", []], [0, "me", []], [0, "awake", []], [0, "plain", []], [0, "asleep", []], [1000, "asleep", []], [89_000, "asleep", []],
  [0, "both", ["192.168.10.20"]], [90_000, "both", ["192.168.10.20", "10.20.0.5"]], [0, "both", []],
] as Array<[number, string, string[]]>) {
  mock.timers.tick(wait);
  failing = fail;
  sent = [];
  const r = await app.inject({ method: "POST", url: `/api/devices/${id}/wake` });
  steps.push({ at: Date.now() - T0, id, fail, status: r.statusCode, answer: r.json(), sent });
}
await app.close();
lines.push({ part: "route", interfaces: interfaces.made_up, views, entries, steps });

writeGolden("wake", lines);
