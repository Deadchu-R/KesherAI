/**
 * DH2.1 (docs/RUST_TASKS.md): a recording of pairing a phone and a watch: the codes, how long they work, how many may
 * wait or be tried, and what a revoked device meets, as the TypeScript does it today. Made-up names, keys and addresses.
 *
 * Writes `pairing.jsonl`; `packages/core/src/pairing.scenarios.test.ts` holds it to the TypeScript. The token and origin
 * refusals are in `auth-refusals.ts`; here the hook is in front so each line shows what a device with no key reaches.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/pairing.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The clock (a request's three minutes, a code's five, a watch's idle days); random digits, ids and keys.
 * - The computer's name; the request's address and headers.
 * - The config's lists of devices and of blocked devices, and saving them.
 * - The watches' sealed file (the system's protection when the app gives one).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { registerRemoteAuth } from "../../../packages/core/src/auth.js";
import { DeviceKeys, type BlockedDevice, type DeviceKey } from "../../../packages/core/src/device-keys.js";
import { pairRoutes } from "../../../packages/core/src/routes/pair.js";
import { watchPairingRoutes } from "../../../packages/core/src/routes/watch-pairing.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { PAIR_CODE_MS, WATCH_IDLE_DAYS, WatchTokens } from "../../../packages/core/src/watch-tokens.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const TOKEN = "made-up-shared-token-0001";
/** The recording's clock. */
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
let now = T0;
let root = "";
let made = 0;

async function server() {
  const config = { remote: { enabled: true, token: TOKEN, devices: [] as DeviceKey[], blocked: [] as BlockedDevice[] }, port: 7423 };
  const deviceKeys = new DeviceKeys(() => config.remote.devices, async () => undefined, () => config.remote.blocked);
  const tokens = new WatchTokens(join(root, `watch-${++made}.json`), () => now);
  const app = Fastify();
  registerRemoteAuth(app, () => config.remote.token, { verify: () => undefined }, undefined, { find: (k) => deviceKeys.find(k), devicesOnly: () => false, idleDays: () => 0, seen: (d, a) => deviceKeys.seen(d, a) }, tokens);
  await pairRoutes(app, { config, deviceKeys } as unknown as KesherServices);
  await watchPairingRoutes(app, { tokens, remoteEnabled: () => config.remote.enabled, port: () => config.port, approvals: () => [], controlIds: () => new Set(), answer: async () => false });
  /** What is new in every run (ids, codes, keys, the computer's name) gets a name in the order it first appears. */
  const names = new Map<string, string>();
  const real = new Map<string, string>();
  const count: Record<string, number> = {};
  const name = (kind: string, value: string) => {
    let n = names.get(`${kind} ${value}`);
    if (!n) {
      n = `${kind}${(count[kind] = (count[kind] ?? 0) + 1)}`;
      names.set(`${kind} ${value}`, n);
      real.set(n, value);
    }
    return n;
  };
  const clean = (v: unknown, key = ""): unknown => {
    if (Array.isArray(v)) return v.map((x) => clean(x));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, k)]));
    if (typeof v !== "string") return key === "at" || key === "expiresAt" || key === "createdAt" || key === "lastUsed" ? `T0+${Number(v) - T0}` : v;
    if (key === "computer" || key === "name") return v === hostname() ? "example" : v;
    if (key === "id") return name("ID", v);
    if (key === "code" && /^\d+$/.test(v)) return name(`CODE${v.length}_`, v);
    if (key === "token" && /^k[dw]_/.test(v)) return name(`${v.slice(0, 3)}KEY`, v);
    if (key === "qr") {
      const qr = JSON.parse(v) as Obj;
      return clean({ ...qr, computer: "example" });
    }
    return v;
  };
  const fill = (s: string) => s.replace(/\b(ID\d+|CODE\d_\d+|k[dw]_KEY\d+)\b/g, (n) => real.get(n) ?? n);
  const steps: Obj[] = [];
  const send = async (why: string, method: "GET" | "POST" | "DELETE", url: string, opts: { from?: string; body?: Obj; headers?: Record<string, string> } = {}) => {
    const from = opts.from ?? "192.168.1.20";
    const host = from === "127.0.0.1" ? "localhost:7423" : "pc:7423";
    const res = await app.inject({ method, url: fill(url), remoteAddress: from, headers: { host, ...JSON.parse(fill(JSON.stringify(opts.headers ?? {}))) }, ...(opts.body ? { payload: JSON.parse(fill(JSON.stringify(opts.body))) as Obj } : {}) });
    const reply = res.json() as Obj;
    steps.push({ why, t: now - T0, method, url, from, ...(opts.body ? { body: opts.body } : {}), ...(opts.headers ? { headers: opts.headers } : {}), status: res.statusCode, reply: clean(reply) });
    return reply;
  };
  return { app, config, deviceKeys, tokens, send, steps, fill, real };
}

const PC = "127.0.0.1";
const phone = (n: number) => `192.168.1.${20 + n}`;

async function phones(): Promise<Obj> {
  now = T0;
  const s = await server();
  const { send } = s;
  await send("hello needs no key", "GET", "/api/hello");
  await send("a phone asks, with no key", "POST", "/api/pair", { body: { device: "Example <phone>!" } });
  await send("the same address asks again while one waits", "POST", "/api/pair", { body: { device: "Again" } });
  await send("it asks how it stands", "GET", "/api/pair/ID1");
  await send("another address asks how it stands", "GET", "/api/pair/ID1", { from: phone(1) });
  await send("the list is not for the network", "GET", "/api/pair");
  await send("nor is the answer", "POST", "/api/pair/ID1", { body: { allow: true } });
  await send("a second phone", "POST", "/api/pair?device=Second", { from: phone(1) });
  await send("a third, with no name", "POST", "/api/pair", { from: phone(2), body: {} });
  await send("a fourth is one too many", "POST", "/api/pair", { from: phone(3), body: {} });
  await send("through the internet link", "POST", "/api/pair", { from: PC, body: {}, headers: { "cf-connecting-ip": "203.0.113.7" } });
  await send("through the Funnel link", "POST", "/api/pair", { from: PC, body: {}, headers: { "tailscale-funnel-request": "?1" } });
  await send("the computer sees what waits", "GET", "/api/pair", { from: PC });
  await send("denied", "POST", "/api/pair/ID2", { from: PC, body: { allow: false } });
  await send("the phone learns it", "GET", "/api/pair/ID2", { from: phone(1) });
  await send("answered twice", "POST", "/api/pair/ID2", { from: PC, body: { allow: true } });
  await send("anything but true is a no", "POST", "/api/pair/ID3", { from: PC, body: { allow: "yes" } });
  await send("allowed", "POST", "/api/pair/ID1", { from: PC, body: { allow: true } });
  await send("the key comes once", "GET", "/api/pair/ID1");
  await send("asked again", "GET", "/api/pair/ID1");
  await send("the key is not this computer: no list", "GET", "/api/pair", { headers: { authorization: "Bearer kd_KEY1" } });

  now = T0 + 1000;
  await send("a new request", "POST", "/api/pair", { from: phone(4), body: { device: "Late" } });
  now = T0 + 1000 + 3 * 60_000;
  await send("at three minutes it still waits", "GET", "/api/pair/ID4", { from: phone(4) });
  now += 1;
  await send("past three minutes it is gone", "GET", "/api/pair/ID4", { from: phone(4) });
  await send("and cannot be allowed", "POST", "/api/pair/ID4", { from: PC, body: { allow: true } });

  // The paired phone is revoked: its key stops, and the next request from it is marked before the user allows it.
  const device = s.config.remote.devices[0]!;
  await s.deviceKeys.revoke(device.id);
  await send("a revoked key", "GET", "/api/watch/devices", { headers: { authorization: "Bearer kd_KEY1" } });
  await send("the revoked phone asks again", "POST", "/api/pair", { body: { device: "Example phone" } });
  await send("it is marked", "GET", "/api/pair", { from: PC });
  await send("allowed again", "POST", "/api/pair/ID5", { from: PC, body: { allow: true } });
  const blockedAfter = s.config.remote.blocked.length;
  await send("a new key", "GET", "/api/pair/ID5");
  s.config.remote.enabled = false;
  await send("remote access off", "POST", "/api/pair", { from: phone(5), body: {} });
  await send("hello says so", "GET", "/api/hello", { from: phone(5) });
  await s.app.close();
  return { part: "phones", devices: s.config.remote.devices.map((d) => d.name), blockedAfter, steps: s.steps };
}

/** A code that is not the open one. */
const wrong = (code: string) => code.slice(0, -1) + ((Number(code.at(-1)) + 1) % 10);

async function watches(): Promise<Obj> {
  now = T0;
  const s = await server();
  const { send } = s;
  const redeem = (why: string, code: string, headers?: Record<string, string>) => send(why, "POST", "/api/watch/redeem", { body: { code, device: "Example watch!" }, ...(headers ? { headers } : {}) });
  /** Opens a code on the computer; CODE8_n names it from then on. */
  const open = (why: string) => send(why, "POST", "/api/watch/pair", { from: PC });
  const guess = async (why: string) => {
    const code = [...s.real].filter(([n]) => n.startsWith("CODE8_")).at(-1)![1];
    const res = await s.app.inject({ method: "POST", url: "/api/watch/redeem", remoteAddress: phone(0), headers: { host: "pc:7423" }, payload: { code: wrong(code) } });
    s.steps.push({ why, t: now - T0, method: "POST", url: "/api/watch/redeem", body: { code: "another" }, status: res.statusCode, reply: res.json() as Obj });
  };
  await send("a code cannot be opened from the network", "POST", "/api/watch/pair");
  await open("a code, for this computer");
  await redeem("through the Cloudflare link", "CODE8_1", { "cf-connecting-ip": "203.0.113.7" });
  await redeem("through the Funnel", "CODE8_1", { "tailscale-funnel-request": "?1" });
  await redeem("the code works", "CODE8_1");
  await redeem("once", "CODE8_1");
  await open("another code");
  for (let i = 1; i <= 4; i++) await guess(`wrong try ${i}`);
  await redeem("the right code after four wrong", "CODE8_2");
  await open("a third");
  for (let i = 1; i <= 5; i++) await guess(`wrong try ${i} of a new code`);
  await redeem("five wrong tries voided it", "CODE8_3");
  await open("a fourth");
  await open("a fifth replaces it");
  await redeem("the older code", "CODE8_4");
  await redeem("the newer one, with spaces", " CODE8_5 ");
  await open("a sixth");
  await send("closed by the user", "DELETE", "/api/watch/pair", { from: PC });
  await redeem("a cancelled code", "CODE8_6");
  await open("a seventh");
  now = T0 + PAIR_CODE_MS - 1;
  await redeem("just inside five minutes", "CODE8_7");
  now = T0;
  await open("an eighth");
  now = T0 + PAIR_CODE_MS;
  await redeem("at five minutes it is over", "CODE8_8");

  const bearer = { authorization: "Bearer kw_KEY1" };
  await send("a watch key opens its list", "GET", "/api/watch/approvals", { headers: bearer });
  await send("and nothing else", "GET", "/api/watch/devices", { headers: bearer });
  await send("not a new code", "POST", "/api/watch/pair", { headers: bearer });
  await send("the watches", "GET", "/api/watch/devices", { from: PC });
  await send("revoked", "DELETE", "/api/watch/devices/ID1", { from: PC });
  await send("its key", "GET", "/api/watch/approvals", { headers: bearer });
  await send("revoked twice", "DELETE", "/api/watch/devices/ID1", { from: PC });
  now = T0 + WATCH_IDLE_DAYS * 86_400_000 + PAIR_CODE_MS;
  await send("unused too long", "GET", "/api/watch/approvals", { headers: { authorization: "Bearer kw_KEY2" } });
  await send("none left", "GET", "/api/watch/devices", { from: PC });

  // At most ten watches: the one used longest ago makes room.
  now = T0;
  const kept: string[] = [];
  for (let i = 1; i <= 11; i++) {
    now = T0 + i * 1000;
    const { code } = s.tokens.startPairing();
    await s.tokens.redeem(code, `watch ${i}`);
  }
  for (const w of await s.tokens.watches()) kept.push(w.name);
  await send("revoke all", "DELETE", "/api/watch/devices", { from: PC });
  const left = (await s.tokens.watches()).length;
  s.config.remote.enabled = false;
  await send("no code with remote access off", "POST", "/api/watch/pair", { from: PC });
  await redeem("nor a redeem", "00000000");
  await s.tokens.flushed();
  await s.app.close();
  return { part: "watches", keptOfEleven: kept, afterRevokeAll: left, steps: s.steps };
}

async function main(): Promise<void> {
  root = await mkdtemp(join(tmpdir(), "pairing-scenarios-"));
  const realNow = Date.now;
  Date.now = () => now;
  try {
    writeGolden("pairing", [await phones(), await watches()]);
  } finally {
    Date.now = realNow;
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}
await main();
process.exit(0);
