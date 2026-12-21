import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { registerRemoteAuth } from "./auth.js";
import { useSecretBox } from "./config.js";
import { watchPairingRoutes, type WatchPendingApproval } from "./routes/watch-pairing.js";
import { WATCH_IDLE_DAYS, WatchTokens, watchRisk, watchScopeAllows } from "./watch-tokens.js";

async function tmp(): Promise<string> {
  return mkdtemp(join(tmpdir(), "kesher-watch-"));
}

test("a pairing code gives one watch token, once; the file keeps neither the token nor its hash in the clear", async () => {
  const dir = await tmp();
  // A stand-in for the system's protection (DPAPI / Keychain): reversible, but not the plain text.
  useSecretBox({ seal: (t) => Buffer.from(t).reverse().toString("base64"), unseal: (t) => Buffer.from(t, "base64").reverse().toString() });
  try {
    const w = new WatchTokens(join(dir, "watch-tokens.json"));
    await w.load();
    const { code } = w.startPairing();
    assert.match(code, /^\d{8}$/);
    const r = await w.redeem(code, "Pixel Watch <script>");
    assert.ok(r?.token.startsWith("kw_"));
    assert.equal(await w.redeem(code, "again"), undefined, "a code works once");
    assert.equal(w.find(r!.token)?.name, "Pixel Watch script");
    assert.equal(w.find("kw_wrong"), undefined);
    assert.equal(w.find("kd_" + r!.token.slice(3)), undefined, "only kw_ keys");
    const text = await readFile(join(dir, "watch-tokens.json"), "utf8");
    assert.ok(!text.includes(r!.token) && !text.includes("Pixel"), "sealed on disk");
    assert.match(text, /enc:v1:/);
    // A new run reads it back through the box.
    const again = new WatchTokens(join(dir, "watch-tokens.json"));
    await again.load();
    assert.equal(again.find(r!.token)?.id, r!.id);
    await again.flushed();
    // Sealed on another computer (no box here): every watch pairs again.
    useSecretBox(undefined);
    const foreign = new WatchTokens(join(dir, "watch-tokens.json"));
    await foreign.load();
    assert.equal(foreign.find(r!.token), undefined);
  } finally {
    useSecretBox(undefined);
    await rm(dir, { recursive: true, force: true });
  }
});

test("wrong codes void the pairing; codes expire; unused tokens expire; revoke is immediate", async () => {
  const dir = await tmp();
  let now = 1_000_000;
  try {
    const w = new WatchTokens(join(dir, "w.json"), () => now);
    await w.load();
    const { code } = w.startPairing();
    for (let i = 0; i < 5; i++) assert.equal(await w.redeem("00000000" === code ? "11111111" : "00000000", "x"), undefined);
    assert.equal(await w.redeem(code, "x"), undefined, "voided after 5 wrong tries");
    const late = w.startPairing();
    now += 5 * 60_000 + 1;
    assert.equal(await w.redeem(late.code, "x"), undefined, "expired");
    const a = await w.redeem(w.startPairing().code, "A");
    const b = await w.redeem(w.startPairing().code, "B");
    assert.ok(a && b);
    assert.ok(await w.revoke(a.id));
    assert.equal(w.find(a.token), undefined, "revoked at once");
    assert.ok(w.find(b.token));
    now += WATCH_IDLE_DAYS * 86_400_000;
    assert.equal(w.find(b.token), undefined, "unused too long");
    assert.deepEqual(await w.watches(), []);
    await w.flushed();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a watch token's scope: the approvals list and answers only", () => {
  assert.ok(watchScopeAllows("GET", "/api/watch/approvals"));
  assert.ok(watchScopeAllows("POST", "/api/watch/approvals/c1/req-12345678/approve"));
  assert.ok(watchScopeAllows("POST", "/api/watch/approvals/c1/req-12345678/deny"));
  for (const [m, p] of [["GET", "/api/settings"], ["GET", "/api/watch/devices"], ["DELETE", "/api/watch/devices"], ["POST", "/api/watch/pair"], ["POST", "/api/inbox/answer"], ["GET", "/api/approvals"], ["POST", "/api/watch/approvals/c1/req-12345678/allow"], ["POST", "/api/watch/approvals/../../settings/x/deny"], ["PUT", "/api/watch/approvals"]] as const) assert.equal(watchScopeAllows(m, p), false, `${m} ${p}`);
  assert.equal(watchRisk({ tool: "write_file", reason: "Writes a file" }), "low");
  assert.equal(watchRisk({ tool: "browser_click", reason: "x", control: true }), "high");
  assert.equal(watchRisk({ tool: "run_command", reason: "This command deletes files, so it always needs your approval." }), "high");
  assert.equal(watchRisk({ tool: "computer_use_app", reason: "x" }), "high");
});

test("through the server: a watch reads and answers low-risk approvals, never approves high-risk, nothing else", async () => {
  const dir = await tmp();
  try {
    const tokens = new WatchTokens(join(dir, "w.json"));
    await tokens.load();
    let waiting: WatchPendingApproval[] = [
      { conversationId: "c1", title: "Edit notes", requestId: "req-low-0001", tool: "write_file", reason: "Writes a file", at: "2026-12-01T00:00:00Z" },
      { conversationId: "c3", title: "Gated step", requestId: "req-gate-0001", tool: "run_command", reason: "Runs a command", at: "2026-12-01T00:00:00Z" },
      { conversationId: "c2", title: "Bank site", requestId: "req-high-0001", tool: "browser_click", reason: "x", at: "2026-12-01T00:00:01Z" },
    ];
    const answered: string[] = [];
    const a = Fastify();
    registerRemoteAuth(a, () => "shared-token-123", {}, undefined, undefined, tokens);
    a.get("/api/settings", async () => ({ ok: true }));
    await watchPairingRoutes(a, {
      tokens,
      remoteEnabled: () => true,
      port: () => 7420,
      approvals: () => waiting,
      controlIds: () => new Set(["req-high-0001"]),
      phoneBlocked: (_c, r) => r === "req-gate-0001",
      answer: async (c, r, d) => {
        answered.push(`${c}/${r}/${d}`);
        waiting = waiting.filter((x) => x.requestId !== r);
        return true;
      },
    });
    await a.ready();
    const net = { remoteAddress: "192.168.1.30", headers: { host: "192.168.1.5:7420" } };
    // Pairing starts only on this computer.
    assert.equal((await a.inject({ method: "POST", url: "/api/watch/pair", ...net })).statusCode, 401);
    assert.equal((await a.inject({ method: "POST", url: "/api/watch/pair", ...net, headers: { ...net.headers, authorization: "Bearer shared-token-123" } })).statusCode, 403);
    const pair = (await a.inject({ method: "POST", url: "/api/watch/pair", headers: { host: "localhost:7420" } })).json() as { code: string; qr: string };
    assert.ok(pair.qr.includes(pair.code));
    // Not through the internet link.
    assert.equal((await a.inject({ method: "POST", url: "/api/watch/redeem", ...net, headers: { ...net.headers, "tailscale-funnel-request": "1" }, payload: { code: pair.code } })).statusCode, 403);
    const red = await a.inject({ method: "POST", url: "/api/watch/redeem", ...net, payload: { code: pair.code, device: "Watch" } });
    assert.equal(red.statusCode, 200);
    const token = (red.json() as { token: string }).token;
    const as = (method: "GET" | "POST" | "DELETE", url: string) => a.inject({ method, url, ...net, headers: { ...net.headers, authorization: `Bearer ${token}` } });
    // Scope: other APIs are refused.
    assert.equal((await as("GET", "/api/settings")).statusCode, 403);
    assert.equal((await as("GET", "/api/watch/devices")).statusCode, 403);
    assert.equal((await as("DELETE", "/api/watch/devices")).statusCode, 403);
    const list = (await as("GET", "/api/watch/approvals")).json() as { approvals: Array<{ requestId: string; risk: string; preview?: string }> };
    assert.deepEqual(list.approvals.map((x) => [x.requestId, x.risk]), [["req-low-0001", "low"], ["req-gate-0001", "low"], ["req-high-0001", "high"]]);
    assert.ok(!("reason" in list.approvals[0]!), "no step text on the watch");
    assert.equal((await as("POST", "/api/watch/approvals/c2/req-high-0001/approve")).statusCode, 403, "never a high-risk yes");
    // The phone's gate (block high-risk approvals) holds for the watch too: its yes is refused, its no is not.
    assert.equal((await as("POST", "/api/watch/approvals/c3/req-gate-0001/approve")).statusCode, 403);
    assert.equal((await as("POST", "/api/watch/approvals/c1/req-low-0001/approve")).statusCode, 200);
    assert.equal((await as("POST", "/api/watch/approvals/c1/req-low-0001/approve")).statusCode, 410, "already answered");
    assert.equal((await as("POST", "/api/watch/approvals/c2/req-high-0001/deny")).statusCode, 200);
    assert.equal((await as("POST", "/api/watch/approvals/c3/req-gate-0001/deny")).statusCode, 200);
    assert.deepEqual(answered, ["c1/req-low-0001/allow", "c2/req-high-0001/deny", "c3/req-gate-0001/deny"]);
    // Revoke (from this computer): the next request is refused.
    const id = ((await a.inject({ url: "/api/watch/devices", headers: { host: "localhost:7420" } })).json() as { watches: Array<{ id: string }> }).watches[0]!.id;
    assert.equal((await a.inject({ method: "DELETE", url: `/api/watch/devices/${id}`, headers: { host: "localhost:7420" } })).statusCode, 200);
    assert.equal((await as("GET", "/api/watch/approvals")).statusCode, 401);
    await a.close();
    await tokens.flushed();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
