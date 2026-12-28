/**
 * DH1.1 (docs/RUST_TASKS.md): a recording of every refusal of auth.ts (token, device, origin) as the TypeScript answers
 * it today, with what the access log notes about it. Made-up keys, names and addresses only.
 *
 * Writes `auth-refusals.jsonl`; `packages/core/src/auth-refusals.scenarios.test.ts` holds it to the TypeScript. The
 * accepted paths are in `app-auth.ts` (K102); here each case is about a refusal or the boundary next to one.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/auth-refusals.ts`.
 *
 * Host calls the hook makes (what a port of the checks must be given):
 * - `getToken()`: the shared token now (it can change at runtime; empty = none).
 * - `keys.verify(key)`: an app access key, for `/v1` and `/mcp` only. `keys.requireLocally()`: this computer needs one too.
 * - `devices.find(key)`, `devices.guest(id)` (a guest's plugin file key), `devices.devicesOnly()`, `devices.idleDays()`,
 *   `devices.seen(device, address)` and `devices.track(id, req, res)` (accepted requests only).
 * - `watch.find(key)`: a paired watch's key; `watchScopeAllows(method, path)` (watch-tokens.ts) says what it opens.
 * - `log(entry)`: after the answer, for requests from outside under `/api`, `/v1`, `/mcp`, `/comfy-ui`.
 * - `markPairedDevice(raw, name, id)`: before the guest refusal, so the owner's alerts see who tried.
 * - The machine: `os.hostname()` (is the Host header this computer), `Date.now()` (lockout window, idle days), random
 *   bytes at start (the plugin files key and the guests' file key secret).
 */
import { connect, type AddressInfo } from "node:net";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { PLUGIN_FILES_KEY, guestFilesKey, registerRemoteAuth } from "../../../packages/core/src/auth.js";
import { writeGolden } from "../golden.mjs";

const TOKEN = "made-up-shared-token-0001";
const key = (kind: string, n: string) => `${kind}${n.repeat(40)}`;
const [PHONE, MCP, GUEST, OLD, WATCH, APP] = [key("kd_", "a"), key("kd_", "b"), key("kd_", "c"), key("kd_", "d"), key("kw_", "f"), key("kai-", "g")];
/** The recording's clock. */
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const DEVICES: Record<string, { id: string; name: string; scope?: string; lastSeen?: string }> = {
  [PHONE]: { id: "d1", name: "phone", lastSeen: "2026-12-28T11:00:00.000Z" },
  [MCP]: { id: "d2", name: "connector", scope: "mcp" },
  [GUEST]: { id: "d3", name: "Noa (guest)", scope: "project:p1:edit" },
  [OLD]: { id: "d4", name: "old tablet", lastSeen: "2026-11-01T00:00:00.000Z" },
};

/** The settings a group runs under. */
interface State {
  token: string;
  requireKeyLocally: boolean;
  devicesOnly: boolean;
  idleDays: number;
}

/** One request: what it is for, how long after the group began, and what is sent. */
interface Req {
  why: string;
  at: number;
  method: string;
  url: string;
  ip: string;
  headers: Record<string, string>;
  /** Sent as written over a real socket from this computer. */
  raw?: boolean;
}

const LAN = "192.168.7.20";
/** From another device on the network. */
const lan = (why: string, method: string, url: string, headers: Record<string, string> = {}, ip = LAN, at = 0): Req => ({ why, at, method, url, ip, headers: { host: "kesher-pc.example:7423", ...headers } });
/** From this computer. */
const here = (why: string, method: string, url: string, headers: Record<string, string> = {}): Req => ({ why, at: 0, method, url, ip: "127.0.0.1", headers: { host: "localhost:7423", ...headers } });
/** Through a Cloudflare tunnel (connects over loopback and says who is behind it). */
const tunnel = (why: string, url: string, k: string, visitor: string): Req => ({ why, at: 0, method: "GET", url, ip: "127.0.0.1", headers: { host: "kesher.example", "cf-connecting-ip": visitor, ...bearer(k) } });
/** Through Tailscale Funnel. */
const funnel = (why: string, url: string, k: string, visitor: string): Req => ({ why, at: 0, method: "GET", url, ip: "127.0.0.1", headers: { host: "kesher.example", "tailscale-funnel-request": "?1", "x-forwarded-for": `${visitor}, 10.0.0.1`, ...bearer(k) } });
/** Sends a request line as written, which `inject` does not (it parses the address first). */
async function sendRaw(port: number, r: Req): Promise<{ statusCode: number; json: () => unknown }> {
  const head = [`${r.method} ${r.url} HTTP/1.1`, ...Object.entries({ ...r.headers, connection: "close" }).map(([k, v]) => `${k}: ${v}`)].join("\r\n");
  const answer = await new Promise<string>((done, fail) => {
    let got = "";
    const socket = connect(port, "127.0.0.1", () => socket.write(`${head}\r\n\r\n`));
    socket.on("data", (d) => (got += d.toString("utf8")));
    socket.on("end", () => done(got));
    socket.on("error", fail);
  });
  const body = answer.slice(answer.indexOf("\r\n\r\n") + 4);
  return { statusCode: Number(answer.split(" ")[1]), json: () => JSON.parse(body) };
}
const bearer = (k: string) => ({ authorization: `Bearer ${k}` });
const evil = "https://evil.example";
const CODE = "A".repeat(32);

const state = (more: Partial<State> = {}): State => ({ token: TOKEN, requireKeyLocally: false, devicesOnly: false, idleDays: 0, ...more });

const groups: Array<{ name: string; state: State; requests: Req[] }> = [
  {
    name: "bad address",
    state: state(),
    // The router answers a broken address itself. The hook's own answer is for what only it still tries to decode:
    // what follows a "#", which the router cuts off. `inject` drops a "#", so these two go over a real socket.
    requests: [
      lan("a broken percent sign (the router answers)", "GET", "/api/%zz"),
      { ...here("a broken percent sign after a hash", "GET", "/api/x#%zz"), raw: true },
      { ...here("a bad byte after a hash, outside the API", "GET", "/index.html#%ff"), raw: true },
    ],
  },
  {
    name: "origin",
    state: state(),
    requests: [
      here("another website, on this computer", "POST", "/api/x", { origin: evil }),
      lan("another website, with the right token", "GET", "/api/x", { origin: evil, ...bearer(TOKEN) }),
      here("a sandboxed page", "GET", "/api/x", { origin: "null" }),
      here("cross-site without an Origin", "GET", "/api/x", { "sec-fetch-site": "cross-site" }),
      here("cross-site with a foreign Origin", "GET", "/api/x", { "sec-fetch-site": "cross-site", origin: evil }),
      here("a web server on port 80 of this computer", "GET", "/api/x", { origin: "http://localhost" }),
      here("another port of this computer", "GET", "/api/x", { origin: "http://localhost:3000" }),
      here("the Android app's origin from this computer", "GET", "/api/x", { origin: "https://app.kesherai.invalid" }),
      here("an extension outside its socket", "GET", "/api/browser/status", { origin: "chrome-extension://abcdefgh" }),
      here("an editor's origin outside its socket", "GET", "/api/x", { origin: "127.0.0.1" }),
      here("ComfyUI's editor from another website", "GET", "/comfy-ui/x", { origin: evil }),
      here("the MCP server from another website", "POST", "/mcp", { origin: evil }),
      here("an encoded path is the same path", "GET", "/%61pi/x", { origin: evil }),
      here("doubled slashes are the same path", "GET", "//api//x", { origin: evil }),
      here("a sign-in return that is not a navigation", "GET", "/api/google/callback", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" }),
      here("a navigation that is not a sign-in return", "GET", "/api/x", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }),
      here("a sign-in return sent as a post", "POST", "/api/google/callback", { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" }),
      here("the model API from another website: a key is needed, even here", "GET", "/v1/models", { origin: evil }),
    ],
  },
  {
    name: "token",
    state: state(),
    requests: [
      lan("no key", "GET", "/api/x"),
      lan("a wrong token", "GET", "/api/x", bearer("wrong")),
      lan("a wrong token in the address", "GET", "/api/x?token=wrong"),
      lan("a wrong header beats a right address", "GET", `/api/x?token=${TOKEN}`, bearer("wrong")),
      lan("a wrong x-api-key", "GET", "/api/x", { "x-api-key": "wrong" }),
      lan("an app access key outside the model API", "GET", "/api/x", bearer(APP)),
      lan("an unknown device key", "GET", "/api/x", bearer(key("kd_", "z"))),
      lan("an unknown watch key", "GET", "/api/watch/approvals", bearer(key("kw_", "z"))),
      lan("the model API without a key", "GET", "/v1/models"),
      lan("the MCP server without a key", "POST", "/mcp"),
      lan("the plugin files key outside plugin files", "GET", "/api/x", bearer("PLUGIN_KEY")),
      lan("the plugin files key on a post", "POST", "/api/plugin-files/PLUGIN_KEY/a/b"),
      lan("a wrong plugin files key", "GET", "/api/plugin-files/nope/a/b"),
      lan("another guest's file key shape", "GET", "/api/plugin-files/g.d3.wrong/model-editor/a.js"),
      lan("a guest's file key for another plugin", "GET", "/api/plugin-files/GUEST_KEY_d3/other/a.js"),
      lan("the file key of a guest without access", "GET", "/api/plugin-files/GUEST_KEY_d9/model-editor/a.js"),
      lan("pairing list without a key", "GET", "/api/pair"),
      lan("a one-time answer by GET", "GET", `/api/quick-approve/${CODE}`),
      lan("a one-time answer with a longer code", "POST", `/api/quick-approve/${CODE}x`),
      lan("a short invite", "GET", "/api/join/short"),
      lan("the watch redeem by GET", "GET", "/api/watch/redeem"),
      { ...lan("a forwarded request over loopback is not this computer", "GET", "/api/x", { "x-forwarded-for": "203.0.113.9" }), ip: "127.0.0.1" },
      { ...here("a rebound name over loopback is not this computer", "GET", "/api/x"), headers: { host: "rebound.example:7423" } },
    ],
  },
  {
    name: "no token set",
    state: state({ token: "" }),
    requests: [lan("an empty bearer", "GET", "/api/x", bearer("")), lan("any token", "GET", "/api/x", bearer(TOKEN))],
  },
  {
    name: "local apps need a key",
    state: state({ requireKeyLocally: true }),
    requests: [here("no key on the model API", "GET", "/v1/models"), here("a wrong key on the MCP server", "POST", "/mcp", bearer("wrong"))],
  },
  {
    name: "watch scope",
    state: state(),
    requests: [
      lan("the chats", "GET", "/api/watch/chats", bearer(WATCH)),
      lan("the rest of the API", "GET", "/api/x", bearer(WATCH)),
      lan("a post to the list", "POST", "/api/watch/approvals", bearer(WATCH)),
      lan("an answer by GET", "GET", "/api/watch/approvals/chat-1/ask-1234/approve", bearer(WATCH)),
      lan("the MCP server", "POST", "/mcp", bearer(WATCH)),
    ],
  },
  {
    name: "device scope",
    state: state(),
    requests: [
      lan("a connector key on the API", "GET", "/api/x", bearer(MCP)),
      lan("a connector key on the model API", "GET", "/v1/models", bearer(MCP)),
      lan("a guest outside the guest API", "GET", "/api/x", bearer(GUEST)),
      lan("a guest on the model API", "GET", "/v1/models", bearer(GUEST)),
      lan("a guest with dot segments", "GET", "/api/guest/%2e%2e/x", bearer(GUEST)),
      lan("a guest on the MCP server", "POST", "/mcp", bearer(GUEST)),
    ],
  },
  {
    name: "tunnel rules",
    state: state({ devicesOnly: true, idleDays: 30 }),
    requests: [
      tunnel("an idle device through the tunnel", "/api/x", OLD, "203.0.113.1"),
      funnel("an idle device through the funnel", "/api/x", OLD, "198.51.100.1"),
      lan("the same device at home", "GET", "/api/x", bearer(OLD)),
      tunnel("the shared token through the tunnel", "/api/x", TOKEN, "203.0.113.2"),
      funnel("the shared token through the funnel", "/api/x", TOKEN, "198.51.100.2"),
      tunnel("a wrong token through the tunnel", "/api/x", "wrong", "203.0.113.3"),
      funnel("a wrong token through the funnel", "/api/x", "wrong", "198.51.100.3"),
      { ...lan("only the tunnel may say who is behind it", "GET", "/api/x", { "cf-connecting-ip": "203.0.113.4", ...bearer("wrong") }) },
    ],
  },
  {
    name: "lockout",
    state: state(),
    requests: [
      ...Array.from({ length: 20 }, (_, i) => lan(`wrong token ${i + 1}`, "GET", "/api/x", bearer("wrong"), LAN, i * 1000)),
      lan("the 21st is locked out", "GET", "/api/x", bearer("wrong"), LAN, 20_000),
      lan("no key is locked out too", "GET", "/api/x", {}, LAN, 21_000),
      lan("an app key is locked out on the API", "GET", "/api/x", bearer(APP), LAN, 22_000),
      lan("the right token passes", "GET", "/api/x", bearer(TOKEN), LAN, 23_000),
      lan("a device key passes", "GET", "/api/x", bearer(PHONE), LAN, 24_000),
      lan("another address is not locked", "GET", "/api/x", bearer("wrong"), "192.168.7.21", 25_000),
      lan("still locked just before 10 minutes", "GET", "/api/x", bearer("wrong"), LAN, 600_000 - 1),
      lan("a new window at 10 minutes", "GET", "/api/x", bearer("wrong"), LAN, 600_000),
    ],
  },
  {
    name: "refusals that are not guesses do not lock",
    state: state(),
    requests: [...Array.from({ length: 21 }, (_, i) => lan(`connector key on the API ${i + 1}`, "GET", "/api/x", bearer(MCP), "192.168.7.30")), lan("then a wrong token is a 401, not a 429", "GET", "/api/x", bearer("wrong"), "192.168.7.30")],
  },
];

/** The keys made at random for each start, as the recording names them. */
const withKeys = (s: string) => s.replace("PLUGIN_KEY", PLUGIN_FILES_KEY).replace(/GUEST_KEY_(\w+)/, (_, id: string) => guestFilesKey(id));

async function main(): Promise<void> {
  const realNow = Date.now;
  const cases: unknown[] = [];
  let now = T0;
  Date.now = () => now;
  try {
    for (const group of groups) {
      const app = Fastify();
      let logged: Record<string, unknown> | undefined;
      let marked = "";
      registerRemoteAuth(
        app,
        () => group.state.token || undefined,
        { verify: (k) => (k === APP ? {} : undefined), requireLocally: () => group.state.requireKeyLocally },
        // The time a request took differs every run.
        ({ ms: _ms, ...entry }) => (logged = entry),
        { find: (k) => (k && DEVICES[k] ? { ...DEVICES[k] } : undefined), seen: () => undefined, guest: (id) => id === "d3", devicesOnly: () => group.state.devicesOnly, idleDays: () => group.state.idleDays },
        { find: (k) => (k === WATCH ? { id: "w1", name: "wrist" } : undefined) },
      );
      app.addHook("onResponse", async (req) => {
        const { pairedDeviceOf } = await import("../../../packages/core/src/auth.js");
        marked = pairedDeviceOf(req) ?? "";
      });
      app.all("*", async () => ({ ok: true }));
      if (group.requests.some((r) => r.raw)) await app.listen({ port: 0, host: "127.0.0.1" });
      const requests = [];
      // The wrong-token counts live in the module: each request from the usual address gets one of its own, so only
      // the lockout group (and the cases that name an address) counts them together.
      const groupNo = groups.indexOf(group);
      for (const [i, req] of group.requests.entries()) {
        const r = group.name !== "lockout" && req.ip === LAN ? { ...req, ip: `10.${groupNo}.0.${i + 1}` } : req;
        now = T0 + r.at;
        logged = undefined;
        marked = "";
        const headers = Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, withKeys(v)]));
        const res = r.raw ? await sendRaw((app.server.address() as AddressInfo).port, r) : await app.inject({ method: r.method as "GET", url: withKeys(r.url), remoteAddress: r.ip, headers });
        await new Promise((done) => setImmediate(done));
        const error = res.statusCode === 200 ? "" : ((res.json() as { error?: string }).error ?? "");
        const log = logged as Record<string, unknown> | undefined;
        if (log) log.path = String(log.path).replace(PLUGIN_FILES_KEY, "PLUGIN_KEY").replace(/g\.(d\d)\.[\w-]{40,}/, "GUEST_KEY_$1");
        requests.push({ ...r, status: res.statusCode, error, device: marked, log: log ?? null });
      }
      await app.close();
      cases.push({ name: group.name, state: group.state, requests });
    }
  } finally {
    Date.now = realNow;
  }
  writeGolden("auth-refusals", [{ name: "keys", now: T0, devices: Object.entries(DEVICES).map(([k, d]) => ({ key: k, ...d })), watch: WATCH, appKey: APP, guestsWithAccess: ["d3"] }, ...cases]);
}
await main();
