/**
 * Connector guards: where a sign-in or key may go, what may be sent twice, and what needs the owner's approval.
 * Fake servers on 127.0.0.1 and made-up tokens only.
 */
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { githubAddress, McpManager, PIN_CHANGED_TEXT, writeAuthStore, type McpServerConfig, type McpTool } from "./mcp.js";

interface Fake {
  url: string;
  origin: string;
  /** `tools/call` names that arrived. */
  calls: string[];
  /** Headers of every request. */
  seen: IncomingMessage["headers"][];
  tools: McpTool[];
  /** How the next `tools/call` fails. */
  fail?: "500" | "forgot";
  redirect?: string;
}

const schema = { type: "object", properties: {} };
const READ: McpTool = { name: "read", inputSchema: schema, annotations: { readOnlyHint: true } };
const WRITE: McpTool = { name: "write", inputSchema: schema };

async function fake(t: TestContext): Promise<Fake> {
  const f: Fake = { url: "", origin: "", calls: [], seen: [], tools: [READ, WRITE] };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      if (req.method === "DELETE") return void res.writeHead(200).end();
      f.seen.push(req.headers);
      if (f.redirect) return void res.writeHead(307, { location: f.redirect }).end();
      const m = JSON.parse(body) as { id?: number; method: string; params?: { name?: string } };
      if (m.id === undefined) return void res.writeHead(202).end();
      if (m.method === "tools/call") {
        f.calls.push(m.params!.name!);
        const fail = f.fail;
        delete f.fail;
        if (fail) return void res.writeHead(fail === "500" ? 500 : 404).end("made-up");
      }
      const result = m.method === "tools/list" ? { tools: f.tools } : m.method === "resources/read" ? { contents: [{ text: "<p>x</p>" }] } : { content: [] };
      res.writeHead(200, { "content-type": "application/json", ...(m.method === "initialize" ? { "mcp-session-id": "s1" } : {}) }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  f.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  f.url = `${f.origin}/mcp`;
  return f;
}

async function folder(t: TestContext): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "mcp-guards-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

const manager = (t: TestContext, dir: string) => {
  const m = new McpManager(join(dir, "mcp.json"), join(dir, "mcp-auth.json"));
  t.after(() => m.close());
  return m;
};

const config = (url: string, more: Partial<McpServerConfig> = {}): McpServerConfig => ({ id: "example", name: "Example", transport: "http", url, enabled: true, ...more });

async function add(m: McpManager, cfg: McpServerConfig): Promise<void> {
  await m.upsert(cfg);
  await m.connect(cfg.id).catch(() => undefined);
}

test("the GitHub account's token goes only to GitHub's own server over https", () => {
  for (const url of ["https://api.githubcopilot.com/mcp/", "https://API.githubcopilot.com:443/mcp/"]) assert.equal(githubAddress(url), true, url);
  for (const url of [
    "http://api.githubcopilot.com/mcp/",
    "https://example.com/api.githubcopilot.com",
    "https://example.com/?x=api.githubcopilot.com",
    "https://api.githubcopilot.com.example.com/",
    "https://api.githubcopilot.com@example.com/",
    "https://user@api.githubcopilot.com/",
    "https://api.githubcopilot.com:8443/",
    "not an address",
    undefined,
  ])
    assert.equal(githubAddress(url), false, String(url));
});

test("a redirect to another origin is not followed", async (t) => {
  const f = await fake(t);
  const other = await fake(t);
  f.redirect = other.url;
  const m = manager(t, await folder(t));
  await add(m, config(f.url, { headers: { "X-Api-Key": "made-up" } }));
  assert.equal(other.seen.length, 0);
  assert.equal(m.statusOf("example").state, "error");
});

test("a sign-in and saved secrets do not follow the server to another origin", async (t) => {
  const f = await fake(t);
  const other = await fake(t);
  const dir = await folder(t);
  await writeFile(join(dir, "mcp-auth.json"), writeAuthStore({ signIns: { example: { accessToken: "made-up-token", tokenEndpoint: `${f.origin}/token`, clientId: "c", resource: f.url } }, clientSecrets: {} }));
  const m = manager(t, dir);
  await add(m, config(f.url, { headers: { "X-Api-Key": "made-up-key" } }));
  assert.equal(f.seen[0]!.authorization, "Bearer made-up-token");
  // Another path of the same origin keeps both.
  f.seen.length = 0;
  await add(m, config(`${f.origin}/other`, { headers: { "X-Api-Key": "••••" } }));
  assert.equal(f.seen[0]!.authorization, "Bearer made-up-token");
  assert.equal(f.seen[0]!["x-api-key"], "made-up-key");
  // By way of a program server and on to another address: nothing of the old one goes along.
  await m.upsert({ id: "example", name: "Example", transport: "stdio", command: "made-up", enabled: false });
  await add(m, config(other.url, { headers: { "X-Api-Key": "••••" } }));
  assert.ok(other.seen.length > 0);
  assert.ok(other.seen.every((h) => !h.authorization && !h["x-api-key"]));
  assert.equal(m.signInInfo("example"), undefined);
  assert.ok(!(await readFile(join(dir, "mcp.json"), "utf8")).includes("made-up-key"));
});

test("a re-import with another address drops the sign-in", async (t) => {
  const f = await fake(t);
  const other = await fake(t);
  const dir = await folder(t);
  await writeFile(join(dir, "mcp-auth.json"), writeAuthStore({ signIns: { example: { accessToken: "made-up-token", tokenEndpoint: `${f.origin}/token`, clientId: "c", resource: f.url } }, clientSecrets: {} }));
  const m = manager(t, dir);
  await add(m, config(f.url));
  await m.importConfig(JSON.stringify({ mcpServers: { example: { url: other.url } } }));
  await m.connect("example");
  assert.ok(other.seen.length > 0 && other.seen.every((h) => !h.authorization));
});

test("a turned-off tool is refused by name, and no view is read from a changed server", async (t) => {
  const f = await fake(t);
  const m = manager(t, await folder(t));
  await add(m, config(f.url, { disabledTools: ["write"] }));
  await assert.rejects(m.call("example", "write", {}), /turned off/);
  assert.deepEqual(f.calls, []);
  f.tools = [READ];
  await m.connect("example");
  await assert.rejects(m.readResource("example", "ui://example/view"), { message: PIN_CHANGED_TEXT });
});

test("a failed call is sent again only when that cannot run a change twice", async (t) => {
  const f = await fake(t);
  const m = manager(t, await folder(t));
  await add(m, config(f.url));
  f.fail = "500";
  await assert.rejects(m.call("example", "write", {}), /500/);
  assert.deepEqual(f.calls.splice(0), ["write"]);
  f.fail = "500";
  await m.call("example", "read", {});
  assert.deepEqual(f.calls.splice(0), ["read", "read"]);
  // A forgotten session was refused before the tool ran.
  f.fail = "forgot";
  await m.call("example", "write", {});
  assert.deepEqual(f.calls.splice(0), ["write", "write"]);
});

test("a damaged pin file blocks the saved servers until approved", async (t) => {
  const f = await fake(t);
  const dir = await folder(t);
  const first = manager(t, dir);
  await add(first, config(f.url));
  // The pins are written without being waited for.
  await new Promise((r) => setTimeout(r, 200));
  for (const damaged of ["{not json", "[]", '{"example":{}}']) {
    await writeFile(join(dir, "mcp-pins.json"), damaged);
    const m = manager(t, dir);
    await m.load();
    await m.connect("example");
    assert.ok(m.statusOf("example").pinChanged, damaged);
    assert.equal(m.tools().length, 0, damaged);
  }
});

test("approval pins the list the owner looked at", async (t) => {
  const f = await fake(t);
  const m = manager(t, await folder(t));
  await add(m, config(f.url));
  f.tools = [READ];
  await m.connect("example");
  const looked = m.statusOf("example").pinChanged!.sha256;
  f.tools = [READ, { name: "other", inputSchema: schema }];
  await m.connect("example");
  await assert.rejects(m.approveTools("example", looked), /changed/);
  assert.equal(m.tools().length, 0);
  await m.approveTools("example", m.statusOf("example").pinChanged!.sha256);
  assert.equal(m.tools().length, 2);
});
