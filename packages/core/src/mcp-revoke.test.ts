import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { McpManager, writeAuthStore, type SavedAuth } from "./mcp.js";
import { revokeSignIn } from "./mcp-oauth.js";

const SAVED: SavedAuth = { accessToken: "AT", refreshToken: "RT", tokenEndpoint: "https://auth.test/token", clientId: "client-1", resource: "https://mcp.test/mcp", issuer: "https://auth.test" };

/** A fake service: answers the sign-in server's metadata (with or without a revocation endpoint) and records revocations. */
function service(revocation: string | null, status = 200) {
  const posts: Array<{ url: string; body: URLSearchParams }> = [];
  const fetcher = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (init?.method === "POST") {
      posts.push({ url: u, body: new URLSearchParams(String(init.body)) });
      return new Response("", { status });
    }
    if (u.includes("/.well-known/")) return new Response(JSON.stringify({ issuer: "https://auth.test", authorization_endpoint: "https://auth.test/a", token_endpoint: "https://auth.test/token", ...(revocation ? { revocation_endpoint: revocation } : {}) }));
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return { fetcher, posts };
}

test("a sign-out revokes the refresh token at the advertised endpoint (RFC 7009)", async () => {
  const s = service("https://auth.test/revoke");
  assert.equal(await revokeSignIn(SAVED, s.fetcher), "revoked");
  assert.equal(s.posts.length, 1);
  assert.equal(s.posts[0]!.url, "https://auth.test/revoke");
  assert.equal(s.posts[0]!.body.get("token"), "RT");
  assert.equal(s.posts[0]!.body.get("token_type_hint"), "refresh_token");
  assert.equal(s.posts[0]!.body.get("client_id"), "client-1");
  const noRefresh = service("https://auth.test/revoke");
  await revokeSignIn({ ...SAVED, refreshToken: undefined }, noRefresh.fetcher);
  assert.equal(noRefresh.posts[0]!.body.get("token"), "AT");
  assert.equal(noRefresh.posts[0]!.body.get("token_type_hint"), "access_token");
});

test("no endpoint, an insecure endpoint, a refusal or no network: nothing is revoked, and nothing throws", async () => {
  assert.equal(await revokeSignIn(SAVED, service(null).fetcher), "no-endpoint");
  const insecure = service("http://auth.test/revoke");
  assert.equal(await revokeSignIn(SAVED, insecure.fetcher), "failed");
  assert.equal(insecure.posts.length, 0);
  assert.equal(await revokeSignIn(SAVED, service("https://auth.test/revoke", 500).fetcher), "failed");
  const down = service("https://auth.test/revoke");
  const flaky = (async (url: string | URL, init?: RequestInit) => {
    if (init?.method === "POST") throw new Error("offline");
    return down.fetcher(url, init);
  }) as typeof fetch;
  assert.equal(await revokeSignIn(SAVED, flaky), "failed");
  assert.notEqual(await revokeSignIn(SAVED, (async () => { throw new Error("offline"); }) as typeof fetch), "revoked");
});

test("the manager forgets the tokens whatever the service says, and reports what happened", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-revoke-"));
  const make = async (revocation: string | null) => {
    const s = service(revocation);
    await writeFile(join(dir, "mcp.json"), JSON.stringify({ servers: [{ id: "svc", name: "Svc", transport: "http", url: "https://mcp.test/mcp", enabled: false }] }));
    await writeFile(join(dir, "mcp-auth.json"), writeAuthStore({ signIns: { svc: SAVED }, clientSecrets: {} }));
    const m = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"), () => undefined, async (e) => e, s.fetcher);
    await m.load();
    return { m, s };
  };
  const a = await make("https://auth.test/revoke");
  assert.equal(a.m.list()[0]!.signedIn, true);
  assert.equal(await a.m.signOut("svc"), "revoked");
  assert.equal(a.m.list()[0]!.signedIn, false);
  assert.equal(a.s.posts.length, 1);
  const b = await make(null);
  assert.equal(await b.m.signOut("svc"), "forgotten");
  assert.equal(b.m.list()[0]!.signedIn, false);
  assert.equal(b.s.posts.length, 0);
});
