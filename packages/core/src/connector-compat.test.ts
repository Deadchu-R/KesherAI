import assert from "node:assert/strict";
import test from "node:test";
import { checkCompat, checkConnector, checkExtension, checkPlugin, compatText } from "./connector-compat.js";
import type { PluginInfo } from "./claude-plugin-store.js";
import type { ExtensionInfo } from "./mcpb.js";
import type { McpServerStatus } from "./mcp.js";

const plugin = (over: Partial<PluginInfo> = {}): PluginInfo => ({
  name: "acme",
  enabled: true,
  source: { kind: "folder", where: "x" },
  pinned: false,
  installedAt: "2026-12-01T00:00:00Z",
  adds: { skills: [{ name: "s", description: "d" }], commands: [], agents: [], mcp: [], hooks: [] },
  hooks: "none",
  hooksHash: "h",
  mcp: "none",
  mcpHash: "m",
  sandbox: { state: "none", network: false },
  fields: [],
  dependencies: [],
  ready: true,
  warnings: [],
  ...over,
} as PluginInfo);

const ext = (over: Partial<ExtensionInfo> = {}): ExtensionInfo => ({
  id: "e1",
  name: "e1",
  displayName: "Files",
  version: "1.0.0",
  description: "",
  type: "node",
  runtimes: {},
  tools: [{ name: "t" }],
  fields: [],
  ready: true,
  runs: { command: "node", args: [] },
  runHash: "h",
  approved: true,
  sandbox: { state: "on", tool: "bwrap", network: false },
  installedAt: "2026-12-01T00:00:00Z",
  ...over,
} as ExtensionInfo);

const status = (over: Partial<McpServerStatus> = {}): McpServerStatus => ({ id: "c", state: "ready", tools: [{ name: "a" }], ...over });
const conn = (st: McpServerStatus, enabled = true) => ({ id: "c", name: "Cloud", transport: "http" as const, enabled, status: st });

test("a plain plugin works; a todo is not a limit", () => {
  const ok = checkPlugin(plugin());
  assert.equal(ok.verdict, "works");
  assert.deepEqual(ok.todo, []);
  const waiting = checkPlugin(plugin({ enabled: false, hooks: "needs-approval", mcp: "needs-approval", ready: false, dependencies: [{ name: "lib", range: "", state: "missing" }] }));
  assert.equal(waiting.verdict, "works");
  assert.deepEqual(waiting.todo, ["turn-on", "approve-hooks", "approve-servers", "fill-settings", "install-dependency"]);
});

test("plugin parts KesherAI cannot use make it partly, with the reason", () => {
  const p = checkPlugin(plugin({
    adds: { skills: [], commands: [], agents: [], mcp: [], hooks: [{ event: "Stop", command: "ask", type: "prompt", timeoutMs: 1, used: true }] },
    warnings: ["Output styles (output-styles) are not used by KesherAI.", "The SubagentStop hook is not used by KesherAI.", "agents/x.md is bigger than 256 KB, so it was skipped."],
    dependencies: [{ name: "lib", range: "^2.0.0", state: "version", have: "1.0.0" }],
  }));
  assert.equal(p.verdict, "partly");
  assert.equal(p.reasons.find((r) => r.code === "hook-events")!.detail, "SubagentStop");
  assert.deepEqual(p.reasons.map((r) => r.code).sort(), ["dependency-version", "hook-events", "prompt-hooks", "skipped-files", "unused-parts"]);
  assert.equal(p.reasons.find((r) => r.code === "unused-parts")!.detail, "Output styles (output-styles)");
});

test("a plugin that brings nothing usable does not work", () => {
  const p = checkPlugin(plugin({ adds: { skills: [], commands: [], agents: [], mcp: [], hooks: [] } }));
  assert.equal(p.verdict, "not");
  assert.equal(p.reasons[0]!.code, "empty");
});

test("an unsandboxed plugin program is information, not a limit", () => {
  const p = checkPlugin(plugin({ sandbox: { state: "unsupported-os", network: false } }));
  assert.equal(p.verdict, "works");
  assert.equal(p.reasons[0]!.level, "info");
});

test("extensions: node works, python is partly, an invalid signature is partly, approval is a todo", () => {
  assert.equal(checkExtension(ext()).verdict, "works");
  const py = checkExtension(ext({ type: "python", runtimes: { python: ">=3.10" } }));
  assert.equal(py.verdict, "partly");
  assert.equal(py.reasons[0]!.detail, "python >=3.10");
  const bad = checkExtension(ext({ signature: { status: "invalid", reason: "digest\nmismatch" }, approved: false, ready: false }));
  assert.equal(bad.verdict, "partly");
  assert.equal(bad.reasons[0]!.detail, "digest mismatch");
  assert.deepEqual(bad.todo, ["approve-extension", "fill-settings"]);
  assert.equal(checkExtension(ext({ signature: { status: "self-signed" } })).verdict, "works");
});

test("connectors: ready works, sign-in and step-up are todos, error and off do not work, a long key is cut out", () => {
  assert.equal(checkConnector(conn(status())).verdict, "works");
  assert.equal(checkConnector(conn(status({ state: "ready", tools: [] }))).verdict, "partly");
  assert.equal(checkConnector(conn(status({ state: "ready", tools: [], asleep: true }))).verdict, "works");
  const si = checkConnector(conn(status({ state: "needs-sign-in", tools: [] })));
  assert.deepEqual([si.verdict, si.todo], ["not", ["sign-in"]]);
  assert.deepEqual(checkConnector(conn(status({ state: "needs-sign-in", tools: [], needsScope: "files.write" }))).todo, ["more-access"]);
  const err = checkConnector(conn(status({ state: "error", tools: [], error: `401 Bearer ${"a".repeat(60)}\nbody` })));
  assert.equal(err.verdict, "not");
  assert.ok(!err.reasons[0]!.detail!.includes("aaaa"));
  assert.ok(!err.reasons[0]!.detail!.includes("\n"));
  assert.deepEqual(checkConnector(conn(status({ state: "off", tools: [] }), false)).todo, ["turn-on"]);
});

test("the report skips servers of extensions and plugins, sorts worst first, counts and words it", () => {
  const r = checkCompat({
    plugins: [plugin({ name: "b" }), plugin({ name: "a", adds: { skills: [], commands: [], agents: [], mcp: [], hooks: [] } })],
    extensions: [ext()],
    connectors: [conn(status()), { ...conn(status()), id: "owned", name: "Owned", managed: { kind: "plugin", id: "b" } }],
  });
  assert.deepEqual(r.items.map((i) => i.name), ["a", "b", "Files", "Cloud"]);
  assert.deepEqual(r.summary, { works: 3, partly: 0, not: 1 });
  assert.match(compatText(r), /^3 work, 0 partly, 1 do not\./);
  assert.match(compatText(checkCompat({ plugins: [], extensions: [], connectors: [] })), /Nothing from Claude/);
});
