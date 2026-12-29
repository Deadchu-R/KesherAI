/** Golden cases for access_log.rs (SH3.3): access-log.ts over a made-up run of requests on a fake clock. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AccessLog } from "../../../packages/core/src/access-log.js";
import { writeGolden } from "../golden.mjs";

const Real = Date;
let now = Real.parse("2026-01-02T03:00:00.000Z");
globalThis.Date = class extends Real {
  constructor(...args: unknown[]) {
    super(...((args.length ? args : [now]) as [number]));
  }
  static override now() {
    return now;
  }
} as DateConstructor;

const file = join(await mkdtemp(join(tmpdir(), "access-log-")), "access.json");
const cases: unknown[] = [];
let alerts: Array<[string, string]> = [];
const log = new AccessLog(file, (t, b) => alerts.push([t, b]));

async function note(step: number, r: Parameters<AccessLog["note"]>[0]) {
  now += step;
  alerts = [];
  log.note(r);
  cases.push({ fn: "note", now, at: new Real(now).toISOString(), in: r, alerts });
}
const list = async () => cases.push({ fn: "list", out: structuredClone(await log.list()) });

const paths = ["/api/pages", "/api/pages/abc/export?format=html", "/api/a/b/c/d", `/api/${"x".repeat(50)}/y`, "/v1/chat/completions", "/mcp", "/comfy-ui/ws", "/apix", "/api//b", "/api/a%20b/c", "/api/שלום", "/", "/settings.json", "", "api/x", "/assets/a.js", "/api/quick-approve/made-up-code", "/api/join/made-up-token/google", "/api//remote-desktop//decide/made-up-code"];
let i = 0;
for (const path of paths) {
  await note(1000, { address: "10.0.0.2", method: "GET", path, status: 200, via: "network", agent: i % 2 ? "Phone/1.0 (made-up; x) <script>" : "", ms: i++ });
  await note(1000, { address: "10.0.0.3", method: "POST", path, status: 404, via: "tunnel", device: i % 3 ? "Made-up phone" : "", kind: "other" });
}
await list();
// Five refusals: a stranger on the network, through the tunnel, and a device's own address.
for (const [address, via] of [["198.51.100.1", "network"], ["198.51.100.2", "tunnel"], ["10.0.0.2", "network"]] as const)
  for (let n = 0; n < 6; n++) await note(1000, { address, method: "GET", path: "/api/settings", status: 401, via, kind: "none" });
// A paired device on a computer-only page never alerts; more than ten minutes apart never does either.
for (let n = 0; n < 6; n++) await note(1000, { address: "10.0.0.4", method: "GET", path: "/api/x", status: 403, via: "network", device: "Made-up phone", kind: "device-key" });
for (let n = 0; n < 6; n++) await note(3 * 60_000, { address: "198.51.100.3", method: "GET", path: "/api/x", status: 401, via: "network" });
// Forty in an hour from many addresses.
await note(2 * 3_600_000, { address: "203.0.113.1", method: "GET", path: "/api/x", status: 401, via: "network" });
for (let n = 0; n < 44; n++) await note(1000, { address: `203.0.113.${10 + n}`, method: "GET", path: "/api/x", status: 401, via: "network" });
// More visitors than are kept.
for (let n = 0; n < 104; n++) await note(1000, { address: `192.0.2.${n}`, method: "GET", path: "/api/x", status: 200, via: "network" });
await note(1000, { address: "192.0.2.10", method: "GET", path: "/api/x", status: 304, via: "tunnel", agent: "Again" });
await list();
for (let n = 0; n < 210; n++) await note(10, { address: "198.51.100.9", method: "GET", path: "/api/x", status: 401, via: "network" });
await list();
await log.clear();
await list();
writeGolden("access-log", cases);
process.exit(0);
