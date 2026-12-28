/** Golden cases for mcp_import.rs (CX1.3): mcp-import.ts. Made-up configs and values only. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { findMcpServers, importMcpServer, mcpSources, remoteBridge, serversIn } from "../../../packages/core/src/mcp-import.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

const url = "https://mcp.example.com/mcp";
const bridges: [string, string[]][] = [
  ["npx", ["-y", "mcp-remote", url]],
  ["C:\\example\\npx.CMD", ["--yes", "mcp-remote@latest", url, "--header", "Authorization: example", "--header", "X-A:${ENV}", "--header", "bad name: x", "--header", "Authorization:  second", "--header"]],
  ["/usr/bin/bunx.exe", ["mcp-remote@0.1.2", "HTTP://example.com/a"]],
  ["mcp-remote", [url, "--header", "K:v\nw", "--header", "E:", "--other", "Z:1"]],
  ["npx", ["mcp-remote", "https://example.com/sse"]],
  ["npx", ["mcp-remote", "https://example.com/x/sse//?a=1"]],
  ["npx", ["mcp-remote", "https://example.com/sse/.."]],
  ["npx", ["mcp-remote", "https://example.com/?/sse"]],
  ["npx", ["mcp-remote", "https://"]],
  ["npx", ["mcp-remote", "ftp://example.com"]],
  ["npx", ["mcp-remote"]],
  ["npx", ["mcp-remote-other", url]],
  ["npx", ["mcp-remote@", url]],
  ["node", ["mcp-remote", url]],
  ["pnpx", ["some-server"]],
];
for (const [command, args] of bridges) add("bridge", [command, args], remoteBridge(command, args) ?? null);

const home = "/example/home";
for (const appdata of [null, "/example/appdata", ""]) {
  const sources = mcpSources(home, appdata === null ? {} : { APPDATA: appdata });
  add("sources", [home, appdata], sources.map((s) => [s.app, relative("/example", s.file).split(sep)]));
}

const configs = [
  JSON.stringify({ mcpServers: { "My Server!": { command: "example-server", args: ["--a", 5, "b"], env: { KEY: "example-value", N: 1 } }, web: { url, headers: { "X-Key": "example-header" } }, gem: { httpUrl: "https://example.com/g" }, odd: { url: 5, serverUrl: "https://example.com/s" }, bridged: { command: "npx", args: ["-y", "mcp-remote", url, "--header", "A: b"], env: { T: "v" } }, ftp: { url: "ftp://example.com" }, nothing: {}, list: [1], "": { command: "x" }, both: { command: "c", url } } }),
  JSON.stringify({ mcpServers: null, servers: { vs: { type: "http", url }, "שרת": { command: "c" }, [`${"Long ".repeat(9)}`]: { command: "c" }, "-a-": { command: "c" } } }),
  JSON.stringify({ mcpServers: [], servers: { hidden: { command: "c" } } }),
  '{"mcpServers":{"twice":{"command":"a"},"twice":{"command":"b"},"10":{"command":"c"},"2":{"command":"d"}}}',
  "not json",
  "",
  "[]",
  "7",
];
for (const text of configs) {
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* skipped */
  }
  add("servers", text, serversIn(json).map((x) => x.name));
}

const root = mkdtempSync(join(tmpdir(), "golden-mcp-"));
const sources = configs.map((text, i) => {
  const file = join(root, `${i}.json`);
  writeFileSync(file, text);
  return { app: i < 2 ? "Cursor" : "Jan", file };
});
sources.push({ app: "Cursor", file: join(root, "missing.json") });
const found = await findMcpServers(sources);
add("find", null, found.map((f) => ({ ...f, file: sources.findIndex((s) => s.file === f.file) })));
const taken = new Set(["my-server", "my-server-2", "server"]);
for (const f of found) for (const secrets of [false, true]) add("import", [f.app, f.name, secrets], (await importMcpServer(f.app, f.name, secrets, taken, sources)) ?? null);
add("import", ["Cursor", "absent", true], (await importMcpServer("Cursor", "absent", true, taken, sources)) ?? null);
add("taken", null, [...taken]);
add("configs", null, configs);
rmSync(root, { recursive: true });

writeGolden("mcp-import", cases);
