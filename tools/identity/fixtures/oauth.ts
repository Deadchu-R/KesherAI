/**
 * CX3.1 (docs/RUST_TASKS.md): a recording of the connector sign-in (MCP authorization: OAuth 2.1 + PKCE): what is
 * accepted, how `state` and `iss` are checked, how tokens are saved, renewed and cancelled, as the TypeScript does it
 * today. One fake server on 127.0.0.1 is both the connector and its sign-in service; made-up data only.
 *
 * Writes `oauth.jsonl`; `packages/core/src/oauth.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `rules` (the pure checks), `discovery` (metadata documents), `listener` (the one-shot callback), `signIn` (whole
 * flows: registration, code, sealed file, renewal, sign-out) and `routes`. Ports read as `<server>` and `<back>`;
 * random values are checked and replaced; times are only said to be there.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/oauth.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - HTTP to the service: metadata (GET), registration, token and revocation (POST), with time limits.
 * - A listener on 127.0.0.1 for one answer of the browser, its time limit.
 * - Random bytes (state, PKCE verifier), SHA-256, a constant-time comparison, the clock (token expiry).
 * - The sealed sign-in file (`mcp-auth.json`) and the system's sealing; the server list (`mcp.json`).
 * - Opening the consent page (this computer's browser, or the PC's browser pane for the owner's phone).
 */
import { createServer, request, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import Fastify from "../../../packages/core/node_modules/fastify/fastify.js";
import { unsealText, useSecretBox } from "../../../packages/core/src/config.js";
import { McpManager } from "../../../packages/core/src/mcp.js";
import { asMetadataUrls, clientAuth, discoverAuth, isSafeAuthUrl, mergeScopes, parseChallenge, pickAuthMethod, pkceChallenge, resourceMatches, startLoopback, stateMatches } from "../../../packages/core/src/mcp-oauth.js";
import { mcpRoutes } from "../../../packages/core/src/routes/mcp.js";
import type { KesherServices } from "../../../packages/core/src/services.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const attempt = async (fn: () => unknown): Promise<unknown> => {
  try {
    return { ok: (await fn()) ?? null };
  } catch (e) {
    return { refused: (e as Error).message };
  }
};

/** What the fake service does now. */
const behaviour: {
  prm?: Obj | null;
  as?: Obj;
  register?: Obj | number;
  expiresIn?: number;
  tokenError?: [number, Obj];
  tokenExtra?: Obj;
  revoke?: number;
} = {};
const seen: string[] = [];
let issued = 0;
let current = "";
let origin = "";
let challengeSent = "";

const asDefault = (): Obj => ({
  issuer: origin,
  authorization_endpoint: `${origin}/authorize`,
  token_endpoint: `${origin}/token`,
  registration_endpoint: `${origin}/register`,
  revocation_endpoint: `${origin}/revoke`,
  code_challenge_methods_supported: ["S256"],
  authorization_response_iss_parameter_supported: true,
});

const service = createServer((req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    const path = req.url ?? "/";
    const json = (status: number, v: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(v));
    if (path === "/mcp") {
      if (req.method === "DELETE") return void res.writeHead(200).end();
      const m = JSON.parse(body) as { id?: number; method: string; params?: Obj };
      const auth = req.headers.authorization;
      seen.push(`mcp ${m.method} ${auth ?? "(no key)"}`);
      if (auth !== `Bearer ${current}`) return void json(401, { error: "invalid_token" }, { "www-authenticate": `Bearer resource_metadata="${origin}/prm", scope="notes.read"` });
      if (m.id === undefined) return void res.writeHead(202).end();
      const result = m.method === "initialize" ? { protocolVersion: m.params!.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "example", version: "1.0" } } : m.method === "tools/list" ? { tools: [{ name: "read", description: "Reads.", inputSchema: { type: "object" } }] } : { content: [{ type: "text", text: "a page" }] };
      return void json(200, { jsonrpc: "2.0", id: m.id, result });
    }
    if (path.startsWith("/.well-known/") || path === "/prm") {
      seen.push(`get ${path}`);
      const doc = path === "/prm" || path.includes("oauth-protected-resource") ? behaviour.prm : path === "/.well-known/oauth-authorization-server" ? (behaviour.as ?? asDefault()) : undefined;
      return void (doc ? json(200, doc) : json(404, {}));
    }
    if (path === "/register") {
      const sent = JSON.parse(body) as Obj;
      seen.push(`register ${JSON.stringify(sent)}`);
      if (typeof behaviour.register === "number") return void json(behaviour.register, { error: "access_denied", error_description: "made-up refusal" });
      return void json(201, behaviour.register ?? { client_id: "example-client" });
    }
    const form = Object.fromEntries(new URLSearchParams(body));
    if (form.code_verifier) form.code_verifier = pkceChallenge(form.code_verifier) === challengeSent ? "(matches the challenge)" : "(does not match)";
    seen.push(`post ${path} ${JSON.stringify(form)}${req.headers.authorization ? ` with ${req.headers.authorization}` : ""}`);
    if (path === "/revoke") return void res.writeHead(behaviour.revoke ?? 200).end();
    if (path === "/token") {
      if (behaviour.tokenError) return void json(...behaviour.tokenError);
      current = `access-${++issued}`;
      const idToken = `x.${Buffer.from(JSON.stringify({ name: "Example Person" })).toString("base64url")}.x`;
      return void json(200, { access_token: current, refresh_token: `refresh-${issued}`, token_type: "Bearer", id_token: idToken, ...(behaviour.expiresIn ? { expires_in: behaviour.expiresIn } : {}), ...behaviour.tokenExtra });
    }
    json(404, {});
  });
});
await new Promise<void>((ok) => service.listen(0, "127.0.0.1", ok));
origin = `http://127.0.0.1:${(service.address() as AddressInfo).port}`;

/** A text without this run's ports: the service's first, then any other loopback port is a sign-in's listener. */
const norm = (s: string) =>
  [[origin, "<server>"], [encodeURIComponent(origin), "<server>"], [origin.slice(7), "<server>"]]
    .reduce((out, [from, to]) => out.replaceAll(from!, to!), s)
    .replace(/http(:|%3A)(\/\/|%2F%2F)127\.0\.0\.1(:|%3A)\d+/g, "<back>")
    .replace(/127\.0\.0\.1:\d+/g, "<back>");
const clean = (v: unknown): unknown => (typeof v === "string" ? norm(v) : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
const took = () => seen.splice(0);

// --- rules ----------------------------------------------------------------------------------------------------------

const rules = {
  t: "rules",
  safe: ["https://a.example/x", "http://127.0.0.1:1/x", "http://localhost/x", "http://[::1]/x", "http://a.example/x", "https://u:p@a.example/", "file:///x", "not a url"].map((u) => [u, isSafeAuthUrl(u)]),
  challenge: ['Bearer resource_metadata="https://a.example/prm", scope="a b", error="invalid_token"', "Bearer scope=a, error=insufficient_scope", "Basic", ""].map((h) => [h, parseChallenge(h)]),
  scopes: [mergeScopes("a b", undefined, "b c"), mergeScopes(undefined, "  ") ?? null],
  state: [stateMatches(null, "abc"), stateMatches("abc", "abc"), stateMatches("abd", "abc"), stateMatches("abcd", "abc"), stateMatches("", "abc")],
  pkce: pkceChallenge("example-verifier-example-verifier-example"),
  method: [pickAuthMethod(), pickAuthMethod(["client_secret_basic"]), pickAuthMethod(["client_secret_basic", "client_secret_post"]), pickAuthMethod(["none"])],
  clientAuth: [clientAuth({ clientId: "a b" }), clientAuth({ clientId: "a b", clientSecret: "s:t" }), clientAuth({ clientId: "a b", clientSecret: "s:t", authMethod: "basic" })],
  resource: [["https://a.example", "https://a.example/mcp"], ["https://a.example/mcp/", "https://a.example/mcp"], ["https://a.example/m", "https://a.example/mcp"], ["https://b.example", "https://a.example/mcp"], ["x", "https://a.example"]].map(([r, s]) => [r, s, resourceMatches(r!, s!)]),
  metadata: [asMetadataUrls("https://a.example"), asMetadataUrls("https://a.example/tenant/")],
};

// --- discovery ------------------------------------------------------------------------------------------------------

const discovery: Obj = { t: "discovery" };
const look = async (name: string, set: typeof behaviour, challenge: Obj = {}) => {
  Object.assign(behaviour, { prm: undefined, as: undefined }, set);
  discovery[name] = { answer: await attempt(() => discoverAuth(`${origin}/mcp`, challenge)), asked: took() };
};
const prm = () => ({ resource: `${origin}/mcp`, authorization_servers: ["http://elsewhere.invalid", origin], scopes_supported: ["notes.read", "notes.write"] });
await look("noResourceDocument", { prm: null });
await look("resourceDocument", { prm: prm() });
await look("challengeFirst", { prm: prm() }, { resourceMetadata: `${origin}/prm`, scope: "asked" });
await look("otherResource", { prm: { ...prm(), resource: "https://other.example/mcp" } });
await look("insecureIssuer", { prm: { authorization_servers: ["http://elsewhere.invalid"] } });
await look("otherIssuer", { as: { ...asDefault(), issuer: "https://other.example" } });
await look("insecureEndpoint", { as: { ...asDefault(), token_endpoint: "http://elsewhere.invalid/token" } });
await look("noPkce", { as: { ...asDefault(), code_challenge_methods_supported: ["plain"] } });
await look("noEndpoints", { as: { issuer: origin } });
discovery.insecureServer = await attempt(() => discoverAuth("http://elsewhere.invalid/mcp"));

// --- the callback listener ------------------------------------------------------------------------------------------

/** A request to the listener as a browser would send it (`host` may be forged). */
const hit = (back: string, query: string, o: { path?: string; method?: string; host?: string } = {}) =>
  new Promise<unknown>((done) => {
    const u = new URL(back);
    const r = request({ host: "127.0.0.1", port: u.port, path: `${o.path ?? "/callback"}${query}`, method: o.method ?? "GET", agent: false, headers: o.host ? { host: o.host } : {} }, (res) => {
      let text = "";
      res.on("data", (d) => (text += d));
      res.on("end", () => done({ status: res.statusCode, title: /<title>([^<]*)/.exec(text)?.[1] ?? null, ...(res.headers["cache-control"] ? { cache: res.headers["cache-control"], referrer: res.headers["referrer-policy"] } : {}) }));
    });
    r.on("error", () => done("closed"));
    r.end();
  });
const listener: Obj = { t: "listener" };
const listen = async (name: string, requests: Array<[string, Parameters<typeof hit>[2]?]>, issuer?: string) => {
  const lb = await startLoopback({ state: "the-state", ...(issuer ? { issuer } : {}) });
  const code = attempt(() => lb.code);
  const answers: unknown[] = [];
  for (const [q, o] of requests) answers.push(await hit(lb.redirectUri, q, o));
  lb.close();
  listener[name] = { answers, code: await code };
};
await listen("good", [["?code=c1&state=the-state"], ["?code=c2&state=the-state"]]);
await listen("otherPathMethodHost", [["?code=c&state=the-state", { path: "/other" }], ["?code=c&state=the-state", { host: "elsewhere.invalid" }], ["?code=c&state=the-state", { method: "POST" }], ["?code=c&state=the-state"]]);
await listen("wrongState", [["?code=c&state=other"], ["?code=c&state=the-state"]]);
await listen("noState", [["?code=c"]]);
await listen("wrongIssuer", [["?code=c&state=the-state&iss=https%3A%2F%2Fother.example"]], "https://a.example");
await listen("rightIssuer", [["?code=c&state=the-state&iss=https%3A%2F%2Fa.example"]], "https://a.example");
await listen("cancelled", [["?error=access_denied&state=the-state"]]);
await listen("serviceError", [["?error=server_error&error_description=made-up&state=the-state"]]);
await listen("closedBeforeAnswer", []);
const late = await startLoopback({ state: "s", waitMs: 20 });
// The listener's timer does not keep the program running by itself.
const hold = setTimeout(() => undefined, 2000);
listener.timeOut = await attempt(() => late.code);
clearTimeout(hold);

// --- whole sign-ins -------------------------------------------------------------------------------------------------

useSecretBox({ seal: (t) => Buffer.from(t).toString("base64"), unseal: (t) => Buffer.from(t, "base64").toString("utf8") });
const root = await mkdtemp(join(tmpdir(), "oauth-rec-"));
let made = 0;
const signInSteps: Obj = {};
/** The sign-in file: that no token is readable in it, and what is in it once opened. */
async function saved(dir: string) {
  const raw = await readFile(join(dir, "mcp-auth.json"), "utf8").catch(() => "");
  if (!raw) return null;
  const file = JSON.parse(raw) as { sealed?: string };
  const open = JSON.parse(unsealText(file.sealed ?? "") ?? "{}") as { signIns?: Record<string, Obj>; clients?: Record<string, Obj> };
  const times = (o: Record<string, Obj> = {}) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([n, x]) => [n, n === "at" || n === "expiresAt" ? "(time)" : x]))]));
  return { keys: Object.keys(file), readable: /access-|refresh-|verifier/.test(raw), signIns: times(open.signIns), clients: times(open.clients) };
}
const connected = async (mcp: McpManager) => {
  for (let n = 0; n < 400 && mcp.statusOf("example").state !== "ready"; n++) await new Promise((r) => setTimeout(r, 10));
  return mcp.statusOf("example").state;
};
const info = (mcp: McpManager) => {
  const i = mcp.signInInfo("example");
  return i ? { ...i, ...(i.expiresAt ? { expiresAt: "(time)" } : {}), ...(i.since ? { since: "(time)" } : {}) } : null;
};
async function start(more: Obj = {}, set: typeof behaviour = {}) {
  for (const k of Object.keys(behaviour)) delete behaviour[k as keyof typeof behaviour];
  Object.assign(behaviour, { prm: prm() }, set);
  current = "";
  issued = 0;
  const dir = join(root, String(++made));
  const mcp = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  await mcp.upsert({ id: "example", name: "Example", transport: "http", url: `${origin}/mcp`, enabled: true, ...more });
  await mcp.connect("example").catch(() => undefined);
  const before = mcp.statusOf("example").state;
  took();
  return { dir, mcp, before };
}
/** Starts a sign-in and answers the consent page as the browser would. */
async function consent(mcp: McpManager, answer = (state: string) => `?code=example-code&state=${state}&iss=${encodeURIComponent(origin)}`) {
  const flow = await attempt(() => mcp.startSignIn("example"));
  const { ok } = flow as { ok?: { url: string; done: Promise<string> } };
  if (!ok) return { start: flow };
  const q = Object.fromEntries(new URL(ok.url).searchParams);
  const back = q.redirect_uri!;
  challengeSent = q.code_challenge!;
  const state = q.state!;
  const done = attempt(() => ok.done);
  const page = await hit(back, answer(state));
  return { page: ok.url.split("?")[0], query: { ...q, state: /^[\w-]{22}$/.test(state) ? "(16 random bytes)" : state, code_challenge: /^[\w-]{43}$/.test(q.code_challenge!) ? "(SHA-256)" : q.code_challenge }, answer: page, done: await done };
}

{
  const { dir, mcp, before } = await start({}, { expiresIn: 3600 });
  const flow = await consent(mcp);
  const state = await connected(mcp);
  signInSteps.plain = { before, flow, state, info: info(mcp), saved: await saved(dir), asked: took() };
  // The service replaces the token: two calls at once get a 401, and the refresh token is spent once.
  current = "gone";
  const both = await Promise.all([1, 2].map(() => attempt(async () => (await mcp.call("example", "read", {})).content)));
  signInSteps.staleToken = { both, saved: await saved(dir), asked: took().sort() };
  behaviour.tokenError = [400, { error: "temporarily_unavailable" }];
  current = "gone";
  signInSteps.refreshFails = { call: await attempt(() => mcp.call("example", "read", {})), info: info(mcp), saved: await saved(dir), asked: took() };
  behaviour.tokenError = [400, { error: "invalid_grant", error_description: "made-up" }];
  signInSteps.refreshInvalid = { call: await attempt(() => mcp.call("example", "read", {})), info: info(mcp), saved: await saved(dir), asked: took() };
  mcp.close();
}
for (const [name, set] of [["signOutRevoked", {}], ["signOutFails", { revoke: 500 }], ["signOutNoEndpoint", { as: { ...asDefault(), revocation_endpoint: undefined } }]] as Array<[string, typeof behaviour]>) {
  const { dir, mcp } = await start({}, set);
  await consent(mcp);
  await connected(mcp);
  took();
  const result = await mcp.signOut("example");
  await new Promise((r) => setTimeout(r, 200));
  signInSteps[name] = { result, saved: await saved(dir), asked: took().filter((l) => !l.startsWith("mcp ")) };
  mcp.close();
}
{
  const { dir, mcp } = await start({ oauth: { clientId: "own-client", clientSecret: "own-secret", scope: "own.scope" } }, { as: { ...asDefault(), token_endpoint_auth_methods_supported: ["client_secret_basic"] } });
  const flow = await consent(mcp);
  await connected(mcp);
  signInSteps.ownClient = { flow, saved: await saved(dir), asked: took() };
  mcp.close();
}
{
  const { dir, mcp } = await start({}, { expiresIn: 30 });
  await consent(mcp);
  signInSteps.expiresWithinAMinute = { state: await connected(mcp), saved: await saved(dir), asked: took() };
  mcp.close();
}
for (const [name, set, answer] of [
  ["forgedState", {}, () => "?code=x&state=forged"],
  ["noIssuer", {}, (s: string) => `?code=x&state=${s}`],
  ["codeRefused", { tokenError: [400, { error: "invalid_grant" }] }, undefined],
  ["notABearer", { tokenExtra: { token_type: "mac" } }, undefined],
  ["noToken", { tokenExtra: { access_token: "" } }, undefined],
  ["registrationRefused", { register: 403 }, undefined],
  ["registrationWithoutId", { register: {} }, undefined],
] as Array<[string, typeof behaviour, ((s: string) => string) | undefined]>) {
  const { dir, mcp } = await start({}, set);
  const flow = await consent(mcp, answer);
  signInSteps[name] = { flow, info: info(mcp), saved: await saved(dir), asked: took() };
  mcp.close();
}

// --- routes ---------------------------------------------------------------------------------------------------------

const { mcp } = await start();
const app = Fastify();
await app.register(async (a: unknown) => mcpRoutes(a as never, { mcp } as unknown as KesherServices));
const route = async (url: string, remoteAddress: string, payload: Obj = {}) => {
  const r = await app.inject({ method: "POST", url, remoteAddress, payload });
  const body = r.json() as Obj;
  return { status: r.statusCode, body: typeof body.url === "string" ? { url: body.url.split("?")[0] } : body };
};
const routes = {
  t: "routes",
  signInFromAnotherDevice: await route("/api/mcp/servers/example/sign-in", "192.0.2.7"),
  signInFromAnotherDeviceOnPc: await route("/api/mcp/servers/example/sign-in", "192.0.2.7", { where: "pc-browser" }),
  signInUnknown: await route("/api/mcp/servers/none/sign-in", "127.0.0.1"),
  signInHere: await route("/api/mcp/servers/example/sign-in", "127.0.0.1"),
  signOut: await route("/api/mcp/servers/example/sign-out", "127.0.0.1"),
};
await app.close();
mcp.close();

writeGolden("oauth", [rules, discovery, listener, { t: "signIn", ...signInSteps }, routes].map(clean));
await rm(root, { recursive: true, force: true, maxRetries: 5 });
// An unfinished sign-in of the route part is still listening.
process.exit(0);
