/** Golden cases for appauth/app_auth.rs (K102): the app's real auth hook on made-up keys and requests. */
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { pairedDeviceOf, registerRemoteAuth } from "../../../packages/core/src/auth.js";
import { ApiKeys } from "../../../packages/core/src/api-keys.js";
import { DeviceKeys, type DeviceKey } from "../../../packages/core/src/device-keys.js";
import { writeGolden } from "../golden.mjs";

const hash = (k: string) => createHash("sha256").update(k).digest("hex");
const TOKEN = "shared-token-0123456789";
const key = (kind: string, n: string) => `${kind}${n.repeat(40)}`;
const [PHONE, MCP, GUEST, OLD, NEVER, WATCH, APP] = [key("kd_", "a"), key("kd_", "b"), key("kd_", "c"), key("kd_", "d"), key("kd_", "e"), key("kw_", "f"), key("kai-", "g")];
const device = (id: string, name: string, k: string, more: Partial<DeviceKey> = {}): DeviceKey => ({ id, name, hash: hash(k), createdAt: "2000-01-01T00:00:00.000Z", ...more });
const devices = [device("1", "phone", PHONE, { lastSeen: "2999-01-01T00:00:00.000Z" }), device("2", "connector", MCP, { scope: "mcp" }), device("3", "Dana (guest)", GUEST, { scope: "project:p1:edit" }), device("4", "old", OLD, { lastSeen: "2000-01-01T00:00:00.000Z" }), device("5", "never", NEVER)];

const state = (more: object = {}) => ({ token: TOKEN, requireKeyLocally: false, devicesOnly: false, idleDays: 0, ...more }) as { token: string; requireKeyLocally: boolean; devicesOnly: boolean; idleDays: number };

type Req = [method: string, url: string, ip: string, headers: Record<string, string>];
const LAN = "192.168.1.20";
const at = (method: string, url: string, headers: Record<string, string> = {}, ip = LAN): Req => [method, url, ip, { host: "pc:7423", ...headers }];
const bearer = (k: string) => ({ authorization: `Bearer ${k}` });
const cf = { "cf-connecting-ip": "203.0.113.9" };
const HEX = "0123456789abcdef0123456789abcdef";
const CODE = "A".repeat(32);

const paths = ["/", "/index.html", "/api", "/api/x", "/v1", "/v1/models", "/mcp", "/api/hello", "/api/guest/chats", "/api/watch/approvals", "/api/pair", "/api/watch/redeem", "/api/%61pi", "//api//x", "/%61pi/x", "/api/%zz"];
const keys: Record<string, string>[] = [{}, bearer(TOKEN), bearer("wrong"), { authorization: TOKEN }, { authorization: `bearer   ${TOKEN}` }, { "x-api-key": APP }, bearer(APP), bearer(PHONE), bearer(MCP), bearer(GUEST), bearer(OLD), bearer(NEVER), bearer(WATCH), bearer(key("kd_", "z")), bearer(key("kw_", "z"))];

const groups: Array<{ name: string; state: ReturnType<typeof state>; requests: Req[] }> = [];
// The wrong-token counts live in the module, so they carry over the groups: the large tables use a new address each time.
let n = 0;
const fresh = () => `10.0.${(n >> 8) & 255}.${n++ & 255}`;
for (const [name, more] of [["plain", {}], ["local keys", { requireKeyLocally: true }], ["no token", { token: "" }]] as const)
  groups.push({ name, state: state(more), requests: paths.flatMap((p) => keys.flatMap((h) => [at("GET", p, h, fresh()), at("GET", p, h, "127.0.0.1")])) });
groups.push({
  name: "tunnel",
  state: state({ devicesOnly: true, idleDays: 30 }),
  requests: [TOKEN, PHONE, OLD, NEVER, "wrong"].flatMap((k, i) => [at("GET", "/api/x", { ...bearer(k), "cf-connecting-ip": `203.0.113.${i}` }, "127.0.0.1"), at("GET", "/api/x", { ...bearer(k), "tailscale-funnel-request": "?1", "x-forwarded-for": `198.51.100.${i}` }, "127.0.0.1"), at("GET", "/api/x", bearer(k))]),
});
const quick = ["/api/quick-approve/", "/api/quick-run/", "/api/quick-cancel/", "/api/quick-answer/", "/api/quick-install/"].map((p) => p + CODE);
const open = [...quick, `/api/remote-desktop/decide/${HEX}`, `/api/join/${CODE}`, `/api/join/${CODE}/google`, "/api/watch/redeem", "/api/pair", "/api/pair/01234567-89ab-cdef-0123-456789abcdef", "/api/hello"];
const near = [`/api/quick-approve/${CODE}x`, `/api/quick-approve/${CODE}/y`, `/api/quick-other/${CODE}`, `/api/remote-desktop/decide/${HEX.toUpperCase()}`, "/api/join/short", `/api/join/${CODE}/other`, "/api/watch/redeem/x", "/api/pair/nope", "/api/pairs"];
groups.push({ name: "one-time", state: state(), requests: [...open, ...near].flatMap((p) => ["GET", "POST", "PUT", "DELETE"].map((m) => at(m, p, {}, fresh()))) });
groups.push({ name: "quick with a key", state: state(), requests: [PHONE, MCP, GUEST, APP].map((k) => at("POST", quick[0]!, bearer(k))) });
const watchPaths = ["/api/watch/approvals", "/api/watch/approvals/chat-1/ask-1234/approve", "/api/watch/approvals/chat-1/ask-1234/deny", "/api/watch/approvals/chat-1/short/approve", "/api/watch/approvals/chat-1/ask-1234/other", "/api/watch/chats", "/api/x"];
groups.push({ name: "watch", state: state(), requests: watchPaths.flatMap((p) => ["GET", "POST"].map((m) => at(m, p, bearer(WATCH)))) });
groups.push({
  name: "origins",
  state: state(),
  requests: ["http://pc:7423", "http://evil.example", "null", "https://app.kesherai.invalid"].flatMap((origin) => ["/api/x", "/v1/models", "/mcp", "/index.html"].flatMap((p) => [at("POST", p, { origin }, "127.0.0.1"), at("POST", p, { origin, ...bearer(TOKEN) }), at("POST", p, { origin, host: "localhost" }, "127.0.0.1")])),
});
groups.push({
  name: "query and plugin files",
  state: state(),
  requests: [at("GET", `/api/x?token=${TOKEN}`), at("GET", `/api/x?a=1&t%6Fken=${TOKEN.replace("-", "%2D")}`), at("GET", "/api/x?token=wrong", bearer(TOKEN)), at("GET", `/api/x?token=${TOKEN}`, bearer("wrong")), at("GET", `/api/x?token=${PHONE}`), at("GET", `/api/x?token=${APP}`), at("GET", `/v1/models?token=${APP}`), at("GET", "/api/plugin-files/PLUGIN_KEY/a/b"), at("POST", "/api/plugin-files/PLUGIN_KEY/a/b"), at("GET", `/api/plugin-files/${TOKEN}/a/b`), at("GET", "/api/plugin-files/nope/a/b"), at("GET", "/api/plugin-files/PLUGIN_KEY/a", { "sec-fetch-site": "cross-site" })],
});
groups.push({ name: "lockout", state: state(), requests: [...Array.from({ length: 22 }, () => at("GET", "/api/x", bearer("wrong"))), at("GET", "/api/x"), at("GET", "/api/x", bearer(TOKEN)), at("GET", "/api/x", bearer(PHONE)), at("GET", "/api/hello"), at("GET", "/api/x", bearer("wrong"), "192.168.1.21")] });

async function main(): Promise<void> {
  const { PLUGIN_FILES_KEY } = await import("../../../packages/core/src/auth.js");
  const cases: unknown[] = [];
  for (const [i, group] of groups.entries()) {
    const app = Fastify();
    const store = new DeviceKeys(() => devices.map((d) => ({ ...d })), async () => undefined);
    const apiKeys = new ApiKeys(() => [{ id: "a", name: "App", hash: hash(APP), prefix: "kai-", createdAt: "2000-01-01T00:00:00.000Z" }], async () => undefined);
    // Another address space per group.
    const ip = (a: string) => (a.startsWith("192.168.") && group.name !== "lockout" ? `172.16.${i}.${a.split(".")[3]}` : a);
    registerRemoteAuth(
      app,
      () => group.state.token || undefined,
      { verify: (k) => apiKeys.verify(k), requireLocally: () => group.state.requireKeyLocally },
      undefined,
      { find: (k) => store.find(k), seen: () => undefined, devicesOnly: () => group.state.devicesOnly, idleDays: () => group.state.idleDays },
      { find: (k) => (k === WATCH ? { id: "w", name: "wrist" } : undefined) },
    );
    let who = "";
    app.all("*", async (req) => {
      who = pairedDeviceOf(req) ?? "";
      return { ok: true };
    });
    const requests = [];
    for (const [method, url, address, headers] of group.requests) {
      who = "";
      const sent = { ...headers };
      const remoteAddress = ip(address);
      const r = await app.inject({ method: method as "GET", url: url.replace("PLUGIN_KEY", PLUGIN_FILES_KEY), remoteAddress, headers: sent });
      const error = r.statusCode === 200 ? "" : ((r.json() as { error?: string }).error ?? "");
      requests.push({ method, url, ip: remoteAddress, headers: sent, status: r.statusCode, error: r.statusCode === 400 ? "" : error, device: who });
    }
    await app.close();
    cases.push({ name: group.name, state: group.state, requests });
  }
  writeGolden("app-auth", [
    { name: "keys", hostname: hostname() === "pc" ? "pc" : "not-this-one", devices: devices.map((d) => ({ id: d.id, name: d.name, hash: d.hash, scope: d.scope ?? "", lastSeen: d.lastSeen ?? "" })), watch: hash(WATCH), apiKey: hash(APP) },
    ...cases,
  ]);
}
await main();
