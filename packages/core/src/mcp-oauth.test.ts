import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest, type IncomingMessage, type Server } from "node:http";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { authorizeUrl, clientAuth, discoverAuth, isSafeAuthUrl, KESHER_CLIENT_ID_URL, mergeScopes, metadataDocumentClient, parseChallenge, pkceChallenge, pickAuthMethod, pkcePair, registerClient, resourceMatches, startLoopback, stateMatches, type AuthDiscovery } from "./mcp-oauth.js";
import { McpManager, mcpResultText, readAuthStore, writeAuthStore } from "./mcp.js";
import { useSecretBox } from "./config.js";
import { fileSecretBox } from "./secret-file.js";
import { waitFor } from "./test-util.js";

// ---------- a fake OAuth 2.1 authorization server + MCP server, on 127.0.0.1 (no real network) ----------

interface FakeOpts {
  /** What the protected resource metadata says (overrides). */
  prm?: Record<string, unknown> | null;
  /** What the authorization server metadata says (overrides). */
  as?: Record<string, unknown> | null;
  /** Serve the PRM only at the root well-known address. */
  prmAtRootOnly?: boolean;
  /** Serve the AS metadata only as OpenID configuration. */
  oidcOnly?: boolean;
  /** Send `iss` with the code. */
  iss?: boolean;
  /** Access tokens last this many seconds. */
  expiresIn?: number;
  /** A tool that needs this scope; a token without it gets 403 insufficient_scope (step-up). */
  adminScope?: string;
  /** Registration hands out a secret, and the token endpoint accepts it only as HTTP Basic (client_secret_basic). */
  basicOnly?: boolean;
}

interface Fake {
  base: string;
  srv: Server;
  registered: number;
  /** The valid access token now. */
  access: string;
  /** Refresh tokens issued, in order (only the last one is valid: rotation). */
  refreshes: string[];
  refreshCalls: number;
  /** Every request's form body to /token. */
  tokenForms: URLSearchParams[];
  /** The Authorization header of every request to /token ("" when none). */
  tokenAuth: string[];
  /** The scope the current access token was granted. */
  scope: string;
  close(): void;
}

const bodyOf = (req: IncomingMessage) => new Promise<string>((ok) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => ok(b)); });

async function fake(o: FakeOpts = {}): Promise<Fake> {
  const codes = new Map<string, { challenge: string; redirect: string; resource: string; client: string; scope: string }>();
  let n = 0;
  const f = { registered: 0, access: "", refreshes: [] as string[], refreshCalls: 0, tokenForms: [] as URLSearchParams[], tokenAuth: [] as string[], scope: "" } as Fake;
  const json = (res: import("node:http").ServerResponse, v: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };
  const issue = (res: import("node:http").ServerResponse) => {
    n++;
    f.access = `access-secret-${n}`;
    const r = `refresh-secret-${n}`;
    f.refreshes.push(r);
    json(res, { access_token: f.access, token_type: "Bearer", refresh_token: r, expires_in: o.expiresIn ?? 3600 });
  };
  const srv = createServer(async (req, res) => {
    const base = f.base;
    const url = new URL(req.url!, base);
    const p = url.pathname;
    const prm = o.prm === null ? null : (JSON.parse(JSON.stringify({ resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["tools"], ...o.prm }).replaceAll("$BASE", base)) as Record<string, unknown>);
    const as = o.as === null ? null : { issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, code_challenge_methods_supported: ["S256"], ...(o.iss ? { authorization_response_iss_parameter_supported: true } : {}), ...(o.basicOnly ? { token_endpoint_auth_methods_supported: ["client_secret_basic"] } : {}), ...o.as };
    if (p === "/.well-known/oauth-protected-resource/mcp" && prm && !o.prmAtRootOnly) return json(res, prm);
    if (p === "/.well-known/oauth-protected-resource" && prm && o.prmAtRootOnly) return json(res, prm);
    if (p === "/.well-known/oauth-authorization-server" && as && !o.oidcOnly) return json(res, as);
    if (p === "/.well-known/openid-configuration" && as && o.oidcOnly) return json(res, as);
    if (p === "/register" && req.method === "POST") {
      const r = JSON.parse(await bodyOf(req)) as { redirect_uris: string[]; token_endpoint_auth_method: string };
      assert.match(r.redirect_uris[0]!, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
      assert.equal(r.token_endpoint_auth_method, "none");
      f.registered++;
      return json(res, { client_id: `client-${f.registered}`, ...(o.basicOnly ? { client_secret: "reg-secret" } : {}) }, 201);
    }
    if (p === "/authorize") {
      // The "browser": the user approves at once; back to the loopback with the code.
      const q = url.searchParams;
      assert.equal(q.get("code_challenge_method"), "S256");
      const code = `code-${codes.size + 1}`;
      codes.set(code, { challenge: q.get("code_challenge")!, redirect: q.get("redirect_uri")!, resource: q.get("resource")!, client: q.get("client_id")!, scope: q.get("scope") ?? "" });
      const back = new URL(q.get("redirect_uri")!);
      back.search = new URLSearchParams({ code, state: q.get("state")!, ...(o.iss ? { iss: base } : {}) }).toString();
      res.writeHead(302, { location: back.toString() });
      return void res.end();
    }
    if (p === "/token" && req.method === "POST") {
      const form = new URLSearchParams(await bodyOf(req));
      f.tokenForms.push(form);
      f.tokenAuth.push(req.headers.authorization ?? "");
      if (o.basicOnly && (req.headers.authorization !== `Basic ${Buffer.from(`client-${f.registered}:reg-secret`).toString("base64")}` || form.has("client_secret") || form.has("client_id"))) return json(res, { error: "invalid_client" }, 401);
      if (form.get("grant_type") === "authorization_code") {
        const c = codes.get(form.get("code")!);
        codes.delete(form.get("code")!);
        if (!c || pkceChallenge(form.get("code_verifier") ?? "") !== c.challenge || c.redirect !== form.get("redirect_uri") || c.resource !== form.get("resource") || c.client !== (form.get("client_id") ?? `client-${f.registered}`)) return json(res, { error: "invalid_grant" }, 400);
        f.scope = c.scope;
        return issue(res);
      }
      if (form.get("grant_type") === "refresh_token") {
        f.refreshCalls++;
        if (form.get("refresh_token") !== f.refreshes[f.refreshes.length - 1]) return json(res, { error: "invalid_grant", error_description: "used or unknown" }, 400);
        return issue(res);
      }
      return json(res, { error: "unsupported_grant_type" }, 400);
    }
    if (p === "/mcp") {
      if (!f.access || req.headers.authorization !== `Bearer ${f.access}`) {
        res.writeHead(401, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="tools"` });
        return void res.end();
      }
      const m = JSON.parse(await bodyOf(req)) as { id?: number; method: string; params?: { name?: string } };
      if (m.id === undefined) return void res.writeHead(202).end();
      if (o.adminScope && m.params?.name === "admin" && !f.scope.split(" ").includes(o.adminScope)) {
        res.writeHead(403, { "www-authenticate": `Bearer error="insufficient_scope", scope="tools ${o.adminScope}", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
        return void res.end();
      }
      const result = m.method === "initialize" ? { serverInfo: { name: "fake" } } : m.method === "tools/list" ? { tools: [{ name: "kesher_tasks", annotations: { readOnlyHint: true } }] } : { content: [{ type: "text", text: `ran ${m.params?.name}` }] };
      return json(res, { jsonrpc: "2.0", id: m.id, result });
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  f.base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  f.srv = srv;
  f.close = () => { srv.close(); srv.closeAllConnections(); };
  return f;
}

/** Plays the browser: opens the consent page and follows its redirect to the loopback listener. */
async function approve(consent: string): Promise<Response> {
  const r = await fetch(consent, { redirect: "manual" });
  return fetch(r.headers.get("location")!);
}

// ---------- the pieces ----------

test("challenge, PKCE and safe addresses", () => {
  assert.deepEqual(parseChallenge('Bearer error="invalid_token", resource_metadata="https://x.dev/.well-known/oauth-protected-resource/mcp", scope="a b"'), { error: "invalid_token", resourceMetadata: "https://x.dev/.well-known/oauth-protected-resource/mcp", scope: "a b" });
  assert.deepEqual(parseChallenge(null), {});
  // RFC 7636 appendix B.
  assert.equal(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const p = pkcePair();
  assert.equal(p.verifier.length, 43);
  assert.match(p.verifier, /^[A-Za-z0-9_-]+$/);
  assert.equal(p.challenge, pkceChallenge(p.verifier));
  assert.notEqual(pkcePair().verifier, p.verifier);
  assert.ok(isSafeAuthUrl("https://mcp.example.com/mcp"));
  assert.ok(isSafeAuthUrl("http://127.0.0.1:9/x") && isSafeAuthUrl("http://localhost/x"));
  assert.ok(!isSafeAuthUrl("http://example.com/x") && !isSafeAuthUrl("https://u:p@example.com") && !isSafeAuthUrl("javascript:alert(1)"));
  assert.ok(resourceMatches("https://a.dev", "https://a.dev/mcp") && resourceMatches("https://a.dev/mcp/", "https://a.dev/mcp"));
  assert.ok(!resourceMatches("https://evil.dev/mcp", "https://a.dev/mcp") && !resourceMatches("https://a.dev/other", "https://a.dev/mcp"));
});

test("authorize URL carries PKCE S256, state, resource (RFC 8707) and scope", () => {
  const d: AuthDiscovery = { issuer: "https://as.dev", authorizationEndpoint: "https://as.dev/authorize?tenant=1", tokenEndpoint: "https://as.dev/token", resource: "https://a.dev/mcp", scope: "tools", issInResponse: false, clientIdMetadata: false };
  const u = new URL(authorizeUrl(d, { clientId: "c" }, { redirectUri: "http://127.0.0.1:5/callback", state: "s", challenge: "ch" }));
  assert.equal(u.searchParams.get("tenant"), "1");
  for (const [k, v] of Object.entries({ response_type: "code", client_id: "c", state: "s", code_challenge: "ch", code_challenge_method: "S256", resource: "https://a.dev/mcp", scope: "tools" })) assert.equal(u.searchParams.get(k), v);
});

test("discovery: header address, well-known with path, root, OpenID fallback, and an older server without metadata", async () => {
  const a = await fake();
  const d = await discoverAuth(`${a.base}/mcp`, { resourceMetadata: `${a.base}/.well-known/oauth-protected-resource/mcp`, scope: "tools" });
  assert.equal(d.tokenEndpoint, `${a.base}/token`);
  assert.equal(d.resource, `${a.base}/mcp`);
  assert.equal(d.scope, "tools");
  assert.equal((await discoverAuth(`${a.base}/mcp`)).registrationEndpoint, `${a.base}/register`, "well-known with the path");
  a.close();
  const b = await fake({ prmAtRootOnly: true, oidcOnly: true });
  assert.equal((await discoverAuth(`${b.base}/mcp`)).authorizationEndpoint, `${b.base}/authorize`, "root PRM + OpenID configuration");
  b.close();
  const c = await fake({ prm: null });
  const dc = await discoverAuth(`${c.base}/mcp`);
  assert.equal(dc.issuer, c.base, "no PRM: the server's own origin");
  assert.equal(dc.resource, `${c.base}/mcp`);
  c.close();
});

test("discovery refuses: a resource for another address, a swapped issuer, insecure endpoints, no S256, no endpoints, http server", async () => {
  const cases: Array<[FakeOpts, RegExp]> = [
    [{ prm: { resource: "http://127.0.0.1:1/elsewhere" } }, /different address/],
    [{ as: { issuer: "https://evil.example" } }, /different issuer/],
    [{ as: { token_endpoint: "http://evil.example/token" } }, /not secure/],
    [{ as: { code_challenge_methods_supported: ["plain"] } }, /PKCE S256/],
    [{ as: null }, /does not say how to sign in/],
    [{ prm: { authorization_servers: ["http://as.example.com"] } }, /not secure/],
  ];
  for (const [opts, err] of cases) {
    const f = await fake(opts);
    await assert.rejects(discoverAuth(`${f.base}/mcp`), err);
    f.close();
  }
  await assert.rejects(discoverAuth("http://example.com/mcp"), /secure/);
});

test("dynamic client registration: a public client for the loopback address; refused or missing says what to do", async () => {
  const f = await fake();
  const d = await discoverAuth(`${f.base}/mcp`);
  assert.deepEqual(await registerClient(d, "http://127.0.0.1:4567/callback"), { clientId: "client-1" });
  await assert.rejects(registerClient({ ...d, registrationEndpoint: `${f.base}/nope` }, "http://127.0.0.1:1/callback"), /refused to register/);
  const { registrationEndpoint: _r, ...noReg } = d;
  await assert.rejects(registerClient(noReg, "http://127.0.0.1:1/callback"), /OAuth client ID/);
  f.close();
});

test("loopback: 127.0.0.1, random port, single use; a wrong state is refused; wrong Host or path changes nothing", async () => {
  const lb = await startLoopback({ state: "good" });
  assert.match(lb.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
  assert.equal((await fetch(lb.redirectUri.replace("/callback", "/other"))).status, 404);
  // DNS rebinding: a request whose Host is not 127.0.0.1:<port>.
  const port = new URL(lb.redirectUri).port;
  const rebind = await new Promise<number>((ok) => {
    const r = httpRequest({ host: "127.0.0.1", port, path: "/callback?state=good&code=x", headers: { host: `evil.example:${port}` } }, (res) => ok(res.statusCode!));
    r.end();
  });
  assert.equal(rebind, 404);
  const bad = await fetch(`${lb.redirectUri}?state=wrong&code=stolen`);
  assert.equal(bad.status, 400);
  await assert.rejects(lb.code, /did not match \(state\)/);
  // Single use: the listener is closed after the first answer.
  await assert.rejects(fetch(`${lb.redirectUri}?state=good&code=x`));

  const ok = await startLoopback({ state: "s2", issuer: "https://as.dev" });
  await fetch(`${ok.redirectUri}?state=s2&code=c&iss=${encodeURIComponent("https://evil.dev")}`);
  await assert.rejects(ok.code, /different server \(iss\)/);

  const cancel = await startLoopback({ state: "s3" });
  await fetch(`${cancel.redirectUri}?state=s3&error=access_denied`);
  await assert.rejects(cancel.code, /cancelled/);

  const slow = await startLoopback({ state: "s4", waitMs: 30 });
  await assert.rejects(slow.code, /too long/);
});

test("sign-in file: sealed with the system box (no token in the file), readable again, older plain files still read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  try {
    const text = writeAuthStore({ signIns: { a: { accessToken: "access-xyz", tokenEndpoint: "https://as/t", clientId: "c", resource: "r" } }, clientSecrets: { a: "client-secret-xyz" } });
    assert.ok(!text.includes("access-xyz") && !text.includes("client-secret-xyz"));
    assert.equal(readAuthStore(text).signIns.a!.accessToken, "access-xyz");
    assert.equal(readAuthStore(text).clientSecrets.a, "client-secret-xyz");
  } finally {
    useSecretBox(undefined);
  }
  assert.deepEqual(readAuthStore(JSON.stringify({ a: { accessToken: "old" } })).signIns, { a: { accessToken: "old" } });
  assert.deepEqual(readAuthStore("not json"), { signIns: {}, clientSecrets: {} });
});

// ---------- end to end through McpManager ----------

test("end to end: 401 → discovery → DCR → PKCE → loopback → token → tools → refresh with rotation → sign in again", async () => {
  const f = await fake({ iss: true });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  const logged: string[] = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "hub", name: "KesherAI hub", transport: "http", url: `${f.base}/mcp`, enabled: true });
    await assert.rejects(mcp.connect("hub"));
    assert.equal(mcp.statusOf("hub").state, "needs-sign-in");

    const { url, done } = await mcp.startSignIn("hub");
    const consent = new URL(url);
    assert.equal(consent.searchParams.get("resource"), `${f.base}/mcp`);
    assert.equal(consent.searchParams.get("scope"), "tools");
    assert.equal(f.registered, 1);
    assert.equal((await approve(url)).status, 200);
    assert.equal(await done, "KesherAI hub");
    await mcp.connect("hub");
    assert.equal(mcp.statusOf("hub").state, "ready");
    assert.deepEqual(mcp.statusOf("hub").tools.map((t) => t.name), ["kesher_tasks"]);
    assert.equal(mcpResultText(await mcp.call("hub", "kesher_tasks", {})).text, "ran kesher_tasks");

    // The access token is no longer taken (expired on the service): the 401 refreshes once, with rotation.
    f.access = "rotated-away";
    assert.equal(mcpResultText(await mcp.call("hub", "kesher_tasks", {})).text, "ran kesher_tasks");
    assert.equal(f.refreshCalls, 1);
    const lastForm = f.tokenForms[f.tokenForms.length - 1]!;
    assert.equal(lastForm.get("refresh_token"), "refresh-secret-1");
    assert.equal(lastForm.get("resource"), `${f.base}/mcp`);
    // The rotated refresh token is the one used next time (the old one is now refused by the service).
    f.access = "gone-again";
    await mcp.call("hub", "kesher_tasks", {});
    assert.equal(f.tokenForms[f.tokenForms.length - 1]!.get("refresh_token"), "refresh-secret-2");

    // What a screen (the phone too) gets: who and until when, never a token or client secret.
    const shown = JSON.stringify(mcp.list());
    assert.ok(mcp.list()[0]!.signIn?.canRefresh);
    assert.equal(mcp.list()[0]!.signIn?.issuer, new URL(f.base).host);
    for (const secret of [f.access, ...f.refreshes]) assert.ok(!shown.includes(secret), "no token in the list");
    // On disk: sealed.
    const file = await readFile(join(dir, "mcp-auth.json"), "utf8");
    for (const secret of [f.access, ...f.refreshes]) assert.ok(!file.includes(secret), "no token in the file");

    // The service stops taking the refresh token: the sign-in is forgotten and the connector asks again.
    f.refreshes.push("nobody-has-this");
    f.access = "expired";
    await assert.rejects(mcp.call("hub", "kesher_tasks", {}));
    assert.equal(mcp.statusOf("hub").state, "needs-sign-in");
    assert.equal(mcp.list()[0]!.signedIn, false);
  } finally {
    for (const k of Object.keys(orig) as Array<keyof typeof orig>) console[k] = orig[k];
    useSecretBox(undefined);
    mcp.close();
    f.close();
  }
  const all = logged.join("\n");
  for (const secret of ["access-secret", "refresh-secret", "code-1"]) assert.ok(!all.includes(secret), `no ${secret} in the logs`);
});

test("CIMD: a server that accepts a client metadata document gets KesherAI's https address as the id, no registration", async () => {
  assert.equal(metadataDocumentClient({ clientIdMetadata: false }), undefined);
  assert.deepEqual(metadataDocumentClient({ clientIdMetadata: true }), { clientId: KESHER_CLIENT_ID_URL });
  assert.match(KESHER_CLIENT_ID_URL, /^https:\/\/[^/]+\/kesherai-client\.json$/);
  const f = await fake({ as: { client_id_metadata_document_supported: true } });
  assert.equal((await discoverAuth(`${f.base}/mcp`)).clientIdMetadata, true);
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "cimd", name: "CIMD", transport: "http", url: `${f.base}/mcp`, enabled: true });
    const { url, done } = await mcp.startSignIn("cimd");
    assert.equal(new URL(url).searchParams.get("client_id"), KESHER_CLIENT_ID_URL);
    assert.equal(f.registered, 0, "no dynamic registration");
    assert.equal((await approve(url)).status, 200);
    assert.equal(await done, "CIMD");
    assert.equal(f.tokenForms[0]!.get("client_id"), KESHER_CLIENT_ID_URL);
    await mcp.connect("cimd");
    assert.equal(mcp.statusOf("cimd").state, "ready");
  } finally {
    mcp.close();
    f.close();
  }
});

test("a server's own OAuth client id skips registration; its secret is kept sealed, not in mcp.json or the list", async () => {
  const f = await fake();
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "own", name: "Own", transport: "http", url: `${f.base}/mcp`, enabled: true, oauth: { clientId: "my-app", clientSecret: "shh-secret" } });
    assert.ok(!(await readFile(join(dir, "mcp.json"), "utf8")).includes("shh-secret"));
    assert.ok(!JSON.stringify(mcp.list()).includes("shh-secret"));
    assert.equal(mcp.list()[0]!.hasClientSecret, true);
    // Saving again without the secret (e.g. turning it on) keeps it.
    await mcp.upsert({ ...mcp.list()[0]!, enabled: false });
    assert.equal(mcp.list()[0]!.hasClientSecret, true);
    const { url, done } = await mcp.startSignIn("own");
    assert.equal(new URL(url).searchParams.get("client_id"), "my-app");
    assert.equal(f.registered, 0);
    await approve(url);
    await done;
    assert.equal(f.tokenForms[0]!.get("client_secret"), "shh-secret");
    // A second sign-in closes the first one's listener.
    const first = await mcp.startSignIn("own");
    const second = await mcp.startSignIn("own");
    await assert.rejects(fetch(new URL(first.url).searchParams.get("redirect_uri")!));
    await assert.rejects(first.done, /stopped/);
    second.done.catch(() => undefined);
    await mcp.remove("own");
  } finally {
    mcp.close();
    f.close();
  }
});

test("step-up and state: insufficient_scope is read, scopes merge, state compares in constant time", () => {
  assert.deepEqual(parseChallenge('Bearer error="insufficient_scope", scope="a b"'), { error: "insufficient_scope", scope: "a b" });
  assert.equal(mergeScopes("a b", undefined, "b c", ""), "a b c");
  assert.equal(mergeScopes(undefined, ""), undefined);
  assert.equal(stateMatches("abc", "abc"), true);
  assert.equal(stateMatches("abd", "abc"), false);
  assert.equal(stateMatches("ab", "abc"), false);
  assert.equal(stateMatches(null, "abc"), false);
});

test("step-up: a 403 insufficient_scope keeps the sign-in and other tools; signing in again asks for more, with the same client", async () => {
  const f = await fake({ adminScope: "admin" });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "hub", name: "Hub", transport: "http", url: `${f.base}/mcp`, enabled: true });
    const first = await mcp.startSignIn("hub");
    await approve(first.url);
    await first.done;
    await mcp.connect("hub");
    assert.equal(f.scope, "tools");
    await assert.rejects(mcp.call("hub", "admin", {}), (e: Error & { insufficientScope?: boolean }) => e.insufficientScope === true);
    const st = mcp.statusOf("hub");
    assert.equal(st.state, "ready", "the sign-in stays");
    assert.equal(st.needsScope, "tools admin");
    assert.equal(mcpResultText(await mcp.call("hub", "kesher_tasks", {})).text, "ran kesher_tasks", "other tools keep working");

    const again = await mcp.startSignIn("hub");
    assert.equal(new URL(again.url).searchParams.get("scope"), "tools admin");
    assert.equal(f.registered, 1, "the registered client is used again (its loopback port was free)");
    await approve(again.url);
    await again.done;
    await mcp.connect("hub");
    assert.equal(mcpResultText(await mcp.call("hub", "admin", {})).text, "ran admin");
    assert.equal(mcp.statusOf("hub").needsScope, undefined);
  } finally {
    useSecretBox(undefined);
    mcp.close();
    f.close();
  }
});

test("refresh is single-flight: five calls with an expiring token make one refresh (rotation is not spent twice)", async () => {
  const f = await fake({ expiresIn: 30 });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "hub", name: "Hub", transport: "http", url: `${f.base}/mcp`, enabled: true });
    const s = await mcp.startSignIn("hub");
    await approve(s.url);
    await s.done;
    await mcp.connect("hub");
    const before = f.refreshCalls;
    const out = await Promise.all(Array.from({ length: 5 }, () => mcp.call("hub", "kesher_tasks", {})));
    assert.equal(out.length, 5);
    assert.equal(f.refreshCalls - before, 1);
  } finally {
    useSecretBox(undefined);
    mcp.close();
    f.close();
  }
});

test("two KesherAI processes on one sign-in file: the second takes the rotated token from disk instead of spending the old one", async () => {
  const f = await fake({ expiresIn: 30 });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  const a = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  let b: McpManager | undefined;
  try {
    await a.load();
    await a.upsert({ id: "hub", name: "Hub", transport: "http", url: `${f.base}/mcp`, enabled: false });
    const s = await a.startSignIn("hub");
    await approve(s.url);
    await s.done;
    // The second process reads the file now: it holds refresh-secret-1 in memory.
    b = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
    await b.load();
    // A turned-off connector refuses calls. It is turned on in memory, after both loaded, so that neither process
    // connects by itself and the order of token use stays the one this test sets.
    for (const m of [a, b]) (m as unknown as { servers: { enabled: boolean }[] }).servers[0]!.enabled = true;
    await a.connect("hub");
    await a.call("hub", "kesher_tasks", {});
    assert.equal(f.refreshes.length >= 2, true, "the first process rotated the refresh token");
    await b.connect("hub");
    assert.equal(mcpResultText(await b.call("hub", "kesher_tasks", {})).text, "ran kesher_tasks");
    // No refresh was sent with a spent token, and both processes are still signed in.
    // Each refresh used the newest refresh token of its moment (a spent one would be refused, and the sign-in lost).
    const used = f.tokenForms.filter((x) => x.get("grant_type") === "refresh_token").map((x) => x.get("refresh_token"));
    assert.deepEqual(used, f.refreshes.slice(0, used.length));
    assert.equal(b.list().find((x) => x.id === "hub")?.signedIn, true);
    assert.equal(mcpResultText(await a.call("hub", "kesher_tasks", {})).text, "ran kesher_tasks");
    assert.equal(a.list().find((x) => x.id === "hub")?.signedIn, true);
    const file = await readFile(join(dir, "mcp-auth.json"), "utf8");
    for (const secret of [f.access, ...f.refreshes]) assert.ok(!file.includes(secret), "the file stays sealed");
  } finally {
    useSecretBox(undefined);
    a.close();
    b?.close();
    f.close();
  }
});

test("a chat tool call that needs a sign-in waits for it and runs again by itself; stopping the chat ends the wait", async () => {
  const f = await fake({ adminScope: "admin" });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  useSecretBox(fileSecretBox(join(dir, "key")));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "hub", name: "Hub", transport: "http", url: `${f.base}/mcp`, enabled: true });
    const waiting = mcp.callAfterSignIn("hub", "kesher_tasks", {});
    await waitFor(() => mcp.statusOf("hub").state === "needs-sign-in");
    assert.equal(mcp.statusOf("hub").state, "needs-sign-in");
    const s = await mcp.startSignIn("hub");
    await approve(s.url);
    await s.done;
    assert.equal(mcpResultText(await waiting).text, "ran kesher_tasks");
    // Step-up while signed in: the same wait, for more access.
    const more = mcp.callAfterSignIn("hub", "admin", {});
    await waitFor(async () => mcp.statusOf("hub").needsScope === "tools admin");
    assert.equal(mcp.statusOf("hub").needsScope, "tools admin");
    const s2 = await mcp.startSignIn("hub");
    await approve(s2.url);
    await s2.done;
    assert.equal(mcpResultText(await more).text, "ran admin");
    // The user stops the chat: the wait ends with the sign-in error.
    const ac = new AbortController();
    f.access = "";
    f.refreshes.push("nobody-has-this");
    const stopped = mcp.callAfterSignIn("hub", "kesher_tasks", {}, ac.signal);
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    await assert.rejects(stopped);
  } finally {
    useSecretBox(undefined);
    mcp.close();
    f.close();
  }
});

test("client authentication: post by default, basic when the server lists only that, and the registration answer wins", async () => {
  assert.equal(pickAuthMethod(undefined), "post");
  assert.equal(pickAuthMethod([]), "post");
  assert.equal(pickAuthMethod(["client_secret_basic", "client_secret_post"]), "post");
  assert.equal(pickAuthMethod(["client_secret_basic"]), "basic");
  assert.equal(pickAuthMethod(["private_key_jwt"]), "post");
  assert.deepEqual(clientAuth({ clientId: "a", clientSecret: "b" }), { headers: {}, fields: { client_id: "a", client_secret: "b" } });
  assert.deepEqual(clientAuth({ clientId: "a" }), { headers: {}, fields: { client_id: "a" } });
  // Basic: id and secret form-encoded first (a space is +, a colon is %3A), nothing in the body.
  const b = clientAuth({ clientId: "a b", clientSecret: "x:y", authMethod: "basic" });
  assert.deepEqual(b.fields, {});
  assert.equal(b.headers.authorization, `Basic ${Buffer.from("a+b:x%3Ay").toString("base64")}`);
  // A public client never sends a header, whatever the method.
  assert.deepEqual(clientAuth({ clientId: "a", authMethod: "basic" }).headers, {});
});

test("a client secret goes in an Authorization header when the server lists only client_secret_basic (sign-in, refresh, sign-out)", async () => {
  const f = await fake({ basicOnly: true });
  const dir = await mkdtemp(join(tmpdir(), "kesher-oauth-"));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  try {
    await mcp.load();
    await mcp.upsert({ id: "b", name: "B", transport: "http", url: `${f.base}/mcp`, enabled: true });
    const { url, done } = await mcp.startSignIn("b");
    await approve(url);
    await done;
    const basic = `Basic ${Buffer.from("client-1:reg-secret").toString("base64")}`;
    assert.equal(f.tokenAuth[0], basic);
    assert.equal(f.tokenForms[0]!.has("client_secret"), false);
    // The refresh uses the saved method too (an expired access token on the service).
    await mcp.connect("b");
    f.access = "expired";
    await mcp.call("b", "kesher_tasks", {});
    assert.equal(f.refreshCalls, 1);
    assert.equal(f.tokenAuth[f.tokenAuth.length - 1], basic);
    assert.equal(f.tokenForms[f.tokenForms.length - 1]!.has("client_secret"), false);
  } finally {
    mcp.close();
    f.close();
  }
});

test("discovery takes the first listed sign-in server that is secure and answers", async () => {
  // An insecure first entry and a silent second one are skipped; the third answers.
  const f = await fake({ prm: { authorization_servers: ["http://insecure.example", "$BASE/nothing-here", "$BASE"] } });
  try {
    assert.equal((await discoverAuth(`${f.base}/mcp`)).issuer, f.base);
  } finally {
    f.close();
  }
});
