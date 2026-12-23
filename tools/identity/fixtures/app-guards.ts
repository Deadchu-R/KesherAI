/** Golden cases for appauth/guards.rs (K103): the app's own origin, address and guest functions on made-up requests. */
import { allowedOrigin, clientAddress } from "../../../packages/core/src/auth.js";
import { isLocalRequest, localHost } from "../../../packages/core/src/request-origin.js";
import { GuestQuota, GuestWatch, guestOf } from "../../../packages/core/src/guests.js";
import { hostname } from "node:os";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const push = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

// `OWN` stands for this computer's name, so the fixture does not depend on who wrote it.
const own = (s: string) => s.replace("OWN", hostname());
for (const host of [undefined, "localhost", "localhost:7423", "a.localhost:1", "127.0.0.1", "127.0.0.1:80", "[::1]:7423", "[::1]", "::1", "OWN", "OWN:7423", "OWN.local", "OWN.lan", "evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "localhost:", "", "LOCALHOST:5"]) push("localHost", { ...(host === undefined ? {} : { host }) }, localHost(host === undefined ? undefined : own(host)));

const requests: Array<[string, Record<string, string>]> = [
  ["127.0.0.1", {}],
  ["::1", { host: "localhost:7423" }],
  ["::ffff:127.0.0.1", { host: "127.0.0.1" }],
  ["127.0.0.2", {}],
  ["192.168.1.5", { host: "localhost" }],
  ["127.0.0.1", { host: "evil.example" }],
  ...["cf-connecting-ip", "cf-ray", "x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-proto", "tailscale-user-login", "tailscale-headers-info", "tailscale-funnel-request"].map((h): [string, Record<string, string>] => ["127.0.0.1", { [h]: "1.2.3.4" }]),
  ["192.168.1.5", { "cf-connecting-ip": "9.9.9.9" }],
  ["127.0.0.1", { "cf-connecting-ip": "9.9.9.9" }],
  ["127.0.0.1", { "tailscale-funnel-request": "?1", "x-forwarded-for": " 100.64.0.1 , 10.0.0.1" }],
  ["127.0.0.1", { "tailscale-funnel-request": "?1", "x-forwarded-for": "not an address" }],
  ["127.0.0.1", { "x-forwarded-for": "100.64.0.1" }],
  ["192.168.1.5", { "tailscale-funnel-request": "?1", "x-forwarded-for": "100.64.0.1" }],
];
for (const [ip, headers] of requests) {
  push("isLocalRequest", { ip, headers }, isLocalRequest({ ip, headers } as any));
  push("clientAddress", { ip, headers }, clientAddress({ ip, headers } as any));
}

const origins = ["http://pc:7423", "https://pc:7423", "http://pc:7424", "ws://pc:7423", "http://evil.example", "http://localhost", "capacitor://localhost", "https://app.kesherai.invalid", "chrome-extension://abc-DEF_1", "moz-extension://abc", "chrome-extension://", "chrome-extension://a/b", "127.0.0.1", "LOCALHOST:8", "ws://[::1]:99", "::1", "http://127.0.0.1.evil.example", "http://localhost:", "null", ""];
for (const origin of origins)
  for (const path of ["/api/x", "/api/browser/connect", "/api/unreal/ws"])
    for (const local of [false, true])
      for (const host of ["pc:7423", ""]) push("allowedOrigin", { origin, host, path, local }, allowedOrigin(origin, host, path, local));

for (const scope of ["project:p1:read", "project:a-b_2:edit", "project::read", "project:p:write", "project:a:b:read", "mcp", "", `project:${"x".repeat(81)}:read`]) push("guestOf", { scope }, guestOf(scope) ?? null);

const quota = new GuestQuota();
const day = new Date().toISOString().slice(0, 10);
const took = [1, 2, 3, 4].map(() => quota.take("g", 3));
push("quota", { limit: 3 }, { took, left: quota.left("g", 3), day: day.length });

const watch = new GuestWatch();
const t0 = new Date(2026, 0, 1, 12).getTime();
const night = new Date(2026, 0, 1, 23, 30).getTime();
const seen: Array<{ address: string; status: number; now: number; night: boolean; counted: boolean; times: number }> = [
  { address: "a", status: 200, now: t0, night: true, counted: true, times: 1 },
  { address: "a", status: 403, now: t0 + 1, night: false, counted: true, times: 2 },
  { address: "b", status: 200, now: t0 + 2, night: false, counted: true, times: 1 },
  { address: "a", status: 200, now: t0 + 3, night: false, counted: false, times: 200 },
  { address: "a", status: 200, now: t0 + 4, night: false, counted: true, times: 130 },
  { address: "c", status: 403, now: t0 + 700_000, night: false, counted: true, times: 1 },
  { address: "a", status: 200, now: night, night: true, counted: true, times: 2 },
];
push("watch", seen.map((s) => ({ ...s, hour: new Date(s.now).getHours() })), seen.map((s) => Array.from({ length: s.times }, () => watch.see("g", s.address, s.status, s.now, s.night, s.counted))));

writeGolden("app-guards", cases);
