import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useSecretBox } from "./config.js";
import { fileSecretBox } from "./secret-file.js";
import { isHomeHttps } from "./auth-address.js";
import { McpManager, readAuthStore, writeAuthStore, type SavedAuth } from "./mcp.js";
import { appSignIns, handOverSignIns, kesherdSignIns, signedOut, stopSignIns, takeBackSignIns, type SignInStore } from "./kesherd-signins.js";

const signIn = (n: number, at = 1): SavedAuth => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresAt: n * 1000, tokenEndpoint: "https://as.example/token", clientId: "c", resource: "https://a.example/mcp", at });

/** A made-up kesherd that holds `changes` until each is said to be sealed. */
function fake(changes: Array<{ id: string; version: number; at: number | null; signIn: SavedAuth | null }> = []) {
  const sent: Array<Record<string, unknown>> = [];
  return {
    sent,
    link: async (command: Record<string, unknown>) => {
      sent.push(command);
      return command.op === "changes" ? { ok: true, changes } : { ok: true };
    },
  };
}

function app(signIns: Record<string, SavedAuth>): SignInStore & { file: string } {
  const store = {
    file: writeAuthStore({ signIns, clientSecrets: {} }),
    all: () => readAuthStore(store.file).signIns,
    put: async (id: string, value: SavedAuth | undefined) => {
      const next = store.all();
      if (value) next[id] = value;
      else delete next[id];
      store.file = writeAuthStore({ signIns: next, clientSecrets: {} });
    },
  };
  return store;
}

test("hands over, takes back a rotated token into the sealed file as it was, and says sealed only after", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-signins-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  try {
    const store = app({ a: signIn(1) });
    const k = fake([{ id: "a", version: 7, at: 1, signIn: signIn(2) }]);
    await handOverSignIns(k.link, store);
    assert.deepEqual(k.sent[0], { op: "hand", signIns: { a: signIn(1) } });
    assert.equal(await takeBackSignIns(k.link, store), 1);
    assert.deepEqual(k.sent.at(-1), { op: "sealed", id: "a", version: 7 });
    // The same file format an older release reads: sealed, no token in it.
    assert.equal(JSON.parse(store.file).v, 2);
    assert.ok(!store.file.includes("refresh-2"));
    assert.equal(store.all().a!.refreshToken, "refresh-2");

    const failing = { ...app({ a: signIn(1) }), put: async () => Promise.reject(new Error("disk full")) };
    const k2 = fake([{ id: "a", version: 8, at: 1, signIn: signIn(2) }]);
    await assert.rejects(takeBackSignIns(k2.link, failing));
    assert.ok(!k2.sent.some((c) => c.op === "sealed"), "asked again next time");
  } finally {
    useSecretBox(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a change of a sign-in the app no longer has is dropped; a refused one is forgotten; a newer copy stays", async () => {
  const store = app({ again: signIn(5, 2), lost: signIn(1), newer: signIn(9) });
  const k = fake([
    { id: "gone", version: 1, at: 1, signIn: signIn(2) },
    { id: "again", version: 2, at: 1, signIn: null },
    { id: "lost", version: 3, at: 1, signIn: null },
    { id: "newer", version: 4, at: 1, signIn: signIn(2) },
  ]);
  assert.equal(await takeBackSignIns(k.link, store), 1);
  assert.deepEqual(Object.keys(store.all()).sort(), ["again", "newer"]);
  assert.equal(store.all().newer!.refreshToken, "refresh-9");
  assert.equal(k.sent.filter((c) => c.op === "sealed").length, 4);
});

test("Stop takes back first and stops even when that fails; a sign-out is told", async () => {
  const k = fake();
  await stopSignIns(k.link, app({}));
  assert.deepEqual(k.sent.map((c) => c.op), ["changes", "stop"]);
  const sent: unknown[] = [];
  await stopSignIns(async (c) => {
    sent.push(c.op);
    if (c.op === "changes") throw new Error("closed");
    return {};
  }, app({}));
  assert.deepEqual(sent, ["changes", "stop"]);
  await signedOut(k.link, "a");
  assert.deepEqual(k.sent.at(-1), { op: "signOut", id: "a" });
});

/** A made-up kesherd behind {@link kesherdSignIns}: it renews by handing back token 2. */
function keeper(o: { chosen?: boolean; owner?: "kesherd" | "app" | "unknown"; down?: () => boolean } = {}) {
  const store = { ...app({ a: signIn(1) }), settled: async () => undefined };
  const state = { chosen: o.chosen ?? true, owner: o.owner ?? "kesherd", sent: [] as string[], changes: [] as unknown[], given: 0 };
  const signIns = kesherdSignIns({
    chosen: () => state.chosen,
    own: async () => state.owner,
    link: async (command) => {
      if (o.down?.()) throw new Error("down");
      state.sent.push(String(command.op));
      if (command.op === "renew") state.changes = [{ id: "a", version: 2, at: 1, signIn: signIn(2) }];
      if (command.op === "sealed") state.changes = [];
      return command.op === "changes" ? { ok: true, changes: state.changes } : { ok: true, renewed: true, held: true };
    },
    giveBack: async () => state.given++,
    store,
  });
  return { signIns, state, store };
}

test("with the switch off nothing is sent and the app renews as always", async () => {
  const k = keeper({ chosen: false });
  assert.equal(await k.signIns.renew("a", "access-1"), "app");
  await k.signIns.changed();
  assert.equal(await k.signIns.drop("a", async () => "done"), "done");
  assert.equal(await k.signIns.release(), true);
  assert.deepEqual(k.state.sent, []);
});

test("with the switch on kesherd renews and the app saves what it made", async () => {
  const k = keeper();
  assert.equal(await k.signIns.renew("a", "access-1"), true);
  assert.deepEqual(k.state.sent, ["changes", "hand", "renew", "changes", "sealed"]);
  assert.equal(k.store.all().a!.refreshToken, "refresh-2");
});

test("without an answer the app does not spend the token; a group kesherd does not take stays the app's", async () => {
  assert.equal(await keeper({ owner: "unknown" }).signIns.renew("a", "access-1"), false);
  const k = keeper({ owner: "app" });
  assert.equal(await k.signIns.renew("a", "access-1"), "app");
  assert.deepEqual(k.state.sent, []);
});

test("after Stop nothing is handed over again; until kesherd confirms it, the app does not renew", async () => {
  let down = false;
  const k = keeper({ down: () => down });
  await k.signIns.renew("a", "access-1");
  k.state.chosen = false;
  down = true;
  assert.equal(await k.signIns.release(), false);
  assert.equal(await k.signIns.renew("a", "access-2"), false);
  down = false;
  k.state.sent.length = 0;
  assert.equal(await k.signIns.renew("a", "access-2"), "app");
  assert.deepEqual(k.state.sent, ["changes", "stop"]);
  assert.equal(k.state.given, 1);
  k.state.sent.length = 0;
  await k.signIns.changed();
  assert.equal(await k.signIns.renew("a", "access-2"), "app");
  assert.deepEqual(k.state.sent, []);
});

test("the owner's switch to the app says Stop even when this run handed nothing over", async () => {
  const k = keeper({ chosen: false });
  assert.equal(await k.signIns.release(true), true);
  assert.deepEqual(k.state.sent, ["changes", "stop"]);
});

test("a sign-out takes back first, forgets in kesherd, then removes here", async () => {
  const k = keeper();
  await k.signIns.drop("a", async () => void k.state.sent.push("forgotten here"));
  assert.deepEqual(k.state.sent, ["changes", "signOut", "forgotten here"]);
});

/** A made-up online server with its sign-in service: any token but the newest is refused. */
async function onlineServer() {
  const spent: string[] = [];
  let n = 1;
  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (d: Buffer) => parts.push(d));
    req.on("end", () => {
      const body = Buffer.concat(parts).toString();
      res.setHeader("content-type", "application/json");
      if (req.url === "/token") {
        spent.push(new URLSearchParams(body).get("refresh_token") ?? "");
        n++;
        return res.end(JSON.stringify({ access_token: `access-${n}`, refresh_token: `refresh-${n}`, expires_in: 3600, token_type: "Bearer" }));
      }
      const call = JSON.parse(body || "{}") as { id?: number; method?: string };
      if (call.id === undefined) return res.writeHead(202).end();
      res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: call.method === "tools/list" ? { tools: [] } : { protocolVersion: "2025-06-18", serverInfo: { name: "made-up" }, capabilities: {} } }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, spent, close: () => server.close() };
}

async function connectedApp(dir: string, url: string) {
  const expired: SavedAuth = { accessToken: "access-1", refreshToken: "refresh-1", expiresAt: 1, tokenEndpoint: `${url}/token`, clientId: "c", resource: `${url}/mcp`, at: 1 };
  await writeFile(join(dir, "mcp.json"), JSON.stringify({ servers: [{ id: "a", name: "A", transport: "http", url: `${url}/mcp`, enabled: false }] }));
  await writeFile(join(dir, "mcp-auth.json"), writeAuthStore({ signIns: { a: expired }, clientSecrets: {} }));
  return new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
}

test("a sign-in service at home stays with the app and is never handed over", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const store = { ...app({ home: { ...signIn(1), tokenEndpoint: "https://nas.local/token" }, web: signIn(1) }), settled: async () => undefined };
  const signIns = kesherdSignIns({
    chosen: () => true,
    own: async () => "kesherd",
    link: async (command) => (sent.push(command), command.op === "changes" ? { changes: [] } : { renewed: true, held: true }),
    giveBack: async () => true,
    store,
    keeps: async (s) => s.tokenEndpoint.includes(".local"),
  });
  assert.equal(await signIns.renew("home", "access-1"), "app");
  assert.deepEqual(sent, []);
  await signIns.renew("web", "access-1");
  assert.deepEqual(Object.keys(sent.find((c) => c.op === "hand")!.signIns as object), ["web"]);
});

test("only an https address on this computer or the home network is one of home", async () => {
  const lookup = async (host: string) => (host === "inside.example" ? ["192.168.1.5"] : ["203.0.113.7"]);
  for (const url of ["https://192.168.1.5/token", "https://[fd00::1]/token", "https://nas/token", "https://nas.home.arpa/token", "https://localhost/token", "https://inside.example/token"]) assert.equal(await isHomeHttps(url, lookup), true, url);
  for (const url of ["https://as.example/token", "http://127.0.0.1:9/token", "not an address"]) assert.equal(await isHomeHttps(url, lookup), false, url);
});

test("a rotation kesherd made is taken back also when its expiry says it is the older one", async () => {
  const mine = app({ a: signIn(5) });
  const rotated: SavedAuth = { ...signIn(2), expiresAt: undefined };
  const k = fake([{ id: "a", version: 2, at: 1, signIn: rotated, spent: ["refresh-5"] } as never]);
  assert.equal(await takeBackSignIns(k.link, mine), 1);
  assert.equal(mine.all().a!.refreshToken, "refresh-2");
});

test("without an answer to a renewal the app still takes back what kesherd renewed; what kesherd does not hold it renews", async () => {
  const store = { ...app({ a: signIn(1) }), settled: async () => undefined };
  let held = true;
  let late: unknown[] = [];
  const signIns = kesherdSignIns({
    chosen: () => true,
    own: async () => "kesherd",
    link: async (command) => {
      if (command.op === "renew") {
        if (!held) return { renewed: false, held: false };
        late = [{ id: "a", version: 2, at: 1, signIn: signIn(2), spent: ["refresh-1"] }];
        throw new Error("timed out");
      }
      if (command.op === "sealed") late = [];
      return { changes: late };
    },
    giveBack: async () => true,
    store,
  });
  assert.equal(await signIns.renew("a", "access-1"), true);
  assert.equal(store.all().a!.refreshToken, "refresh-2");
  held = false;
  assert.equal(await signIns.renew("a", "access-2"), "app");
});

test("mcp.ts asks the keeper before it spends a refresh token", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-signins-"));
  const online = await onlineServer();
  try {
    const mcp = await connectedApp(dir, online.url);
    let theirs: boolean | "app" = false;
    const asked: string[] = [];
    mcp.setSignInKeeper({ renew: async (id, stale) => (asked.push(`${id} ${stale}`), theirs), drop: async (_id, forget) => forget(), changed: async () => undefined });
    await mcp.load();
    await mcp.connect("a").catch(() => undefined);
    assert.deepEqual(asked[0], "a access-1");
    assert.deepEqual(online.spent, []);
    theirs = "app";
    await mcp.connect("a").catch(() => undefined);
    assert.deepEqual(online.spent, ["refresh-1"]);
    mcp.close();
  } finally {
    online.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("end to end with a built kesherd: it renews, the app saves, sign-out and Stop empty it", { skip: !process.env.KESHERD_BIN, timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-signins-e2e-"));
  // The app's data folder is the one above kesherd's own.
  await mkdir(join(dir, "kesherd"));
  const online = await onlineServer();
  const free = createServer();
  await new Promise<void>((done) => free.listen(0, "127.0.0.1", done));
  const port = (free.address() as AddressInfo).port;
  free.close();
  const token = randomBytes(24).toString("hex");
  const before = process.env.KESHERD_TOKEN;
  process.env.KESHERD_TOKEN = token;
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), "--data-dir", join(dir, "kesherd")], { env: process.env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise<void>((done, fail) => (child.stdout.once("data", () => done()), child.once("error", fail)));
    const config = { kesherd: { enabled: true, url: `http://127.0.0.1:${port}`, owners: { connectors: "kesherd" } as Record<string, string> } };
    // The group is not ready, so kesherd names work it does not do and the app would keep it: the list is emptied here.
    const offered: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init);
      if (!String(input).endsWith("/api/connectors/owner") || !answer.ok) return answer;
      return new Response(JSON.stringify({ ...((await answer.json()) as object), closed: [] }));
    };
    const mcp = await connectedApp(dir, online.url);
    const signIns = appSignIns({ config, dataDir: dir, store: mcp.signInStore, fetch: offered });
    mcp.setSignInKeeper(signIns);
    await mcp.load();
    await mcp.connect("a");
    assert.deepEqual(online.spent, ["refresh-1"]);
    assert.equal(readAuthStore(await readFile(join(dir, "mcp-auth.json"), "utf8")).signIns.a!.refreshToken, "refresh-2");

    const ask = async (command: Record<string, unknown>) => {
      const answer = await fetch(`${config.kesherd.url}/api/connectors/sign-ins`, { method: "POST", headers: { authorization: `Bearer ${token}`, "x-kesher-data": encodeURIComponent(dir), "content-type": "application/json" }, body: JSON.stringify(command) });
      return (await answer.json()) as { held?: boolean };
    };
    assert.equal((await ask({ op: "renew", id: "a", stale: "gone" })).held, true);
    await mcp.signOut("a");
    assert.equal((await ask({ op: "renew", id: "a", stale: "gone" })).held, false);

    await mcp.signInStore.put("a", { accessToken: "x", tokenEndpoint: `${online.url}/token`, clientId: "c", resource: `${online.url}/mcp`, at: 2 });
    await signIns.changed();
    assert.equal((await ask({ op: "renew", id: "a", stale: "gone" })).held, true);
    config.kesherd.owners.connectors = "app";
    assert.equal(await signIns.release(), true);
    // The lock was given back: kesherd takes nothing more.
    assert.deepEqual(await ask({ op: "changes" }), { error: "left to the app" });
    mcp.close();
  } finally {
    child.kill();
    online.close();
    if (before === undefined) delete process.env.KESHERD_TOKEN;
    else process.env.KESHERD_TOKEN = before;
    await rm(dir, { recursive: true, force: true });
  }
});
