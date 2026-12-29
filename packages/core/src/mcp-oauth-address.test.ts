import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { discoverAuth, refreshTokens, registerClient, revokeSignIn } from "./mcp-oauth.js";

/** Names and their addresses, in place of DNS. */
const NAMES: Record<string, string[]> = {
  "mcp.example.test": ["203.0.113.10"],
  "auth.example.test": ["203.0.113.11"],
  "inside.example.test": ["127.0.0.1"],
  "mapped.example.test": ["203.0.113.12", "::ffff:192.168.1.9"],
  "mcp.corp.test": ["10.0.0.5"],
  "auth.corp.test": ["10.0.0.6"],
};
const lookup = async (host: string) => NAMES[host] ?? [];

const metadata = (issuer: string, over: Record<string, unknown> = {}) => ({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, code_challenge_methods_supported: ["S256"], ...over });

/** A made-up web in place of fetch: each address answers JSON, or a redirect to the address given as a string. */
function web(t: TestContext, pages: Record<string, object | string>): string[] {
  const asked: string[] = [];
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    asked.push(url);
    const page = pages[url];
    if (typeof page === "string") {
      if (init?.redirect === "manual") return new Response(null, { status: 302, headers: { location: page } });
      if (init?.redirect === "error") throw new TypeError("redirect");
      return fake(page, init);
    }
    const res = page ? new Response(JSON.stringify(page)) : new Response("", { status: 404 });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  t.mock.method(globalThis, "fetch", fake);
  return asked;
}

const SERVER = "https://mcp.example.test/mcp";
const PRM = "https://mcp.example.test/.well-known/oauth-protected-resource/mcp";
const LOCAL = /127\.0\.0\.1|localhost|192\.168\.|10\.0\.|inside\.|mapped\./;

test("a server elsewhere cannot send the sign-in to this computer or the home network", async (t) => {
  for (const bad of ["http://127.0.0.1:9", "http://localhost:9", "https://127.0.0.1:9", "https://192.168.1.1", "https://[::1]:9", "https://[::ffff:127.0.0.1]", "https://2130706433", "https://printer.local", "https://router", "https://inside.example.test", "https://mapped.example.test"]) {
    const asked = web(t, { [PRM]: { authorization_servers: [bad] }, [`${new URL(bad).origin}/.well-known/oauth-authorization-server`]: metadata(bad) });
    await assert.rejects(discoverAuth(SERVER, {}, { lookup }), /not secure/, bad);
    assert.deepEqual(asked.filter((u) => u.startsWith(new URL(bad).origin)), [], `asked ${bad}`);
    t.mock.restoreAll();
  }
  // The same for the addresses inside good metadata, and for the header's metadata address.
  for (const key of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) {
    web(t, { [PRM]: { authorization_servers: ["https://auth.example.test"] }, "https://auth.example.test/.well-known/oauth-authorization-server": metadata("https://auth.example.test", { [key]: "http://127.0.0.1:9/x" }) });
    await assert.rejects(discoverAuth(SERVER, {}, { lookup }), /not secure/, key);
    t.mock.restoreAll();
  }
  const asked = web(t, {});
  await assert.rejects(discoverAuth(SERVER, { resourceMetadata: "http://127.0.0.1:9/prm" }, { lookup }));
  assert.deepEqual(asked.filter((u) => LOCAL.test(u)), []);
});

test("redirects follow the same rule", async (t) => {
  const asked = web(t, {
    [PRM]: "http://127.0.0.1:9/prm",
    "http://127.0.0.1:9/prm": { authorization_servers: ["http://127.0.0.1:9"] },
    "https://mcp.example.test/.well-known/oauth-protected-resource": { authorization_servers: ["https://auth.example.test"] },
    "https://auth.example.test/.well-known/oauth-authorization-server": "https://192.168.1.1/as",
    "https://auth.example.test/.well-known/openid-configuration": "https://auth.example.test/moved",
    "https://auth.example.test/moved": metadata("https://auth.example.test"),
  });
  const d = await discoverAuth(SERVER, {}, { lookup });
  assert.equal(d.tokenEndpoint, "https://auth.example.test/token", "a redirect between public https addresses is followed");
  assert.deepEqual(asked.filter((u) => LOCAL.test(u)), []);
});

test("a server on the home network or this computer may sign in there", async (t) => {
  web(t, { "https://mcp.corp.test/.well-known/oauth-protected-resource": { authorization_servers: ["https://auth.corp.test"] }, "https://auth.corp.test/.well-known/oauth-authorization-server": metadata("https://auth.corp.test") });
  assert.equal((await discoverAuth("https://mcp.corp.test/mcp", {}, { lookup })).issuer, "https://auth.corp.test");
  t.mock.restoreAll();
  web(t, { "http://127.0.0.1:7/.well-known/oauth-protected-resource": { authorization_servers: ["http://localhost:8"] }, "http://localhost:8/.well-known/oauth-authorization-server": metadata("http://localhost:8") });
  assert.equal((await discoverAuth("http://127.0.0.1:7/mcp", {}, { lookup })).issuer, "http://localhost:8");
});

test("a saved sign-in of a server elsewhere sends nothing to this computer", async (t) => {
  const asked = web(t, {});
  await assert.rejects(refreshTokens("http://127.0.0.1:9/token", { clientId: "c" }, "made-up", SERVER), /not secure/);
  await assert.rejects(registerClient({ issuer: "x", authorizationEndpoint: "x", tokenEndpoint: "x", registrationEndpoint: "http://127.0.0.1:9/r", resource: SERVER, issInResponse: false, clientIdMetadata: false }, "http://127.0.0.1:1/callback"), /not secure/);
  assert.equal(await revokeSignIn({ issuer: "http://127.0.0.1:9", tokenEndpoint: "http://127.0.0.1:9/token", clientId: "c", accessToken: "made-up", resource: SERVER }), "failed");
  assert.deepEqual(asked, []);
});
