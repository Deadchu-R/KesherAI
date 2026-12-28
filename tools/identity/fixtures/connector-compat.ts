/** Golden cases for connector_compat.rs (CX1.4): connector-compat.ts. Made-up data only. */
import { checkCompat, checkConnector, checkExtension, checkPlugin, compatText, type CompatInput } from "../../../packages/core/src/connector-compat.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

type Plugin = CompatInput["plugins"][number];
type Extension = CompatInput["extensions"][number];
type Connector = CompatInput["connectors"][number];

const hook = (event: string, used: boolean, type?: string) => ({ event, command: "x", timeoutMs: 1, used, ...(type ? { type } : {}) });
const plugin = (over: object = {}, adds: object = {}) =>
  ({ name: "demo", enabled: true, ready: true, hooks: "none", mcp: "none", sandbox: { state: "on" }, warnings: [], dependencies: [], adds: { skills: [{}], commands: [], agents: [], mcp: [], hooks: [], ...adds }, ...over }) as unknown as Plugin;
const plugins = [
  plugin(),
  plugin({ name: "Empty", enabled: false, ready: false }, { skills: [] }),
  plugin({ name: "hooks", hooks: "needs-approval", mcp: "needs-approval", sandbox: { state: "no-tool" }, warnings: ["The Stop hook is not used by KesherAI.", "The Other_1 hook is not used by KesherAI", "The  hook is not used by KesherAI", "The a-b hook is not used by KesherAI", "Agents are not used by KesherAI.", "Output styles are not used by KesherAI", "LSP is not used by KesherAI.", "a.md was skipped", "a prompt hook was skipped", "x not used by KesherAI.."] }, { hooks: [hook("PreToolUse", false), hook("Stop", false), hook("A", true, "prompt"), hook("B", false, "prompt"), ...["C", "D", "E", "F", "G"].map((e) => hook(e, false))] }),
  plugin({ name: "deps", dependencies: [{ name: "one", range: "^2", state: "version" }, { name: "two", range: "1".repeat(200), state: "version" }, { name: "three", range: "*", state: "disabled" }], sandbox: { state: "none" }, warnings: ["x".repeat(230) + " are not used by KesherAI."] }),
  plugin({ name: "אבג", dependencies: [{ name: "m", range: "*", state: "missing" }, { name: "ok", range: "*", state: "ok" }], sandbox: { state: "off" } }, { agents: [{}, {}], mcp: [{}], commands: [{}, {}, {}] }),
];
for (const p of plugins) add("plugin", p, checkPlugin(p));

const extension = (over: object = {}) => ({ id: "ext", displayName: "Ext", type: "node", runtimes: {}, tools: [{ name: "a" }], sandbox: { state: "on" }, approved: true, ready: true, ...over }) as unknown as Extension;
const long = `Bad\n\n key sk_${"a1B2".repeat(9)} and ${"z".repeat(31)}-${"y".repeat(32)} then\u00a0more ${"word ".repeat(40)}`;
const extensions = [
  extension(),
  extension({ id: "py", displayName: "b", type: "python", runtimes: { python: ">=3.10" }, approved: false, ready: false, tools: undefined }),
  extension({ id: "py2", displayName: "B", type: "python", sandbox: { state: "unsupported-os" } }),
  extension({ id: "bin", displayName: "a", type: "binary", signature: { status: "invalid", reason: long } }),
  extension({ id: "s1", displayName: "A", signature: { status: "invalid", reason: "" } }),
  extension({ id: "s2", displayName: "a b", signature: { status: "untrusted" } }),
  extension({ id: "s3", displayName: "a_b", signature: { status: "self-signed" } }),
  extension({ id: "s4", displayName: "a-b", signature: { status: "signed" } }),
  extension({ id: "s5", displayName: "אבג 2" }),
  extension({ id: "s6", displayName: "Zed 10" }),
  extension({ id: "s7", displayName: "zed 9" }),
];
for (const x of extensions) add("extension", x, checkExtension(x));

const connectors: Connector[] = [];
let n = 0;
for (const enabled of [true, false]) {
  for (const status of [
    { state: "off" }, { state: "connecting" }, { state: "ready", tools: [{}] }, { state: "ready" }, { state: "ready", asleep: true }, { state: "needs-sign-in" }, { state: "needs-sign-in", needsScope: "read" }, { state: "error", error: long }, { state: "error", error: "" }, { state: "error" }, { state: "ready", tools: [{}], needsScope: "write" }, { state: "off", needsScope: "w" },
  ]) {
    connectors.push({ id: `c${n}`, name: `C ${n++}`, transport: "http", enabled, status: { id: "x", tools: [], ...status } } as unknown as Connector);
  }
}
connectors.push({ id: "m", name: "managed", transport: "stdio", enabled: true, managed: "plugin", status: { id: "m", state: "ready", tools: [] } } as unknown as Connector);
for (const c of connectors) add("connector", c, checkConnector(c));

const many = Array.from({ length: 205 }, (_, i) => extension({ id: `m${i}`, displayName: `n${204 - i}` }));
const inputs: CompatInput[] = [
  { plugins: [], extensions: [], connectors: [] },
  { plugins, extensions, connectors },
  { plugins: [], extensions: many, connectors: connectors.slice(-1) },
  { plugins: [plugins[0]!], extensions: [], connectors: [] },
];
for (const input of inputs) {
  const report = checkCompat(input);
  add("compat", input, { report, text: compatText(report) });
}

writeGolden("connector-compat", cases);
