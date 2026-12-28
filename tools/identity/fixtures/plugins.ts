/**
 * CX2.1 (docs/RUST_TASKS.md): a recording of what the plugin and extension host refuses and what it says about a
 * bundle's signature, as the TypeScript does it today. Made-up plugins and bundles in temporary folders; the test
 * certificates of `mcpb-signature.fixture.ts`; no real program, account or network.
 *
 * Writes `plugins.jsonl`; `packages/core/src/plugins.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `signatures` (every signature case with a test root and a fixed time), `extensions` (install, approval and start of
 * made-up bundles), `launch` (environment, sandbox command line and refused folders per system) and `host` (made-up
 * plugins loaded in their own process, and what each permission set refuses). Temporary folders read as `<root>`,
 * with `/` on every system.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/plugins.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - Files: the plugin roots and their `kesher-plugin.json`, each plugin's data folder, the extensions folder
 *   (`<id>/app/`, `<id>/extension.json`), real paths (links followed).
 * - Processes: one per plugin with its message channel (the JavaScript runner), the file permission flags of Node, the
 *   extension's server; the environment to take the allowed names from.
 * - The OS sandbox tool (bwrap, sandbox-exec) and its setting.
 * - Signatures: the certificate roots of the computer, the clock.
 * - The sealing of sensitive settings; the MCP list (`upsert`, `remove`).
 */
import { X509Certificate } from "node:crypto";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProviderRegistry } from "../../../packages/providers/src/index.js";
import { KesherConfigSchema } from "../../../packages/core/src/config.js";
import { planExtensionLaunch } from "../../../packages/core/src/extension-sandbox.js";
import { B_ZIP, CA_PEM, CHAIN_CA_PEM, CHAIN_P7, LEAF_P7, SELF_P7, TLSLEAF_P7, WEB_CHAIN_P7 } from "../../../packages/core/src/mcpb-signature.fixture.js";
import { checkMcpbSignature } from "../../../packages/core/src/mcpb-signature.js";
import { ExtensionStore, type ExtensionInfo } from "../../../packages/core/src/mcpb.js";
import { PluginHost } from "../../../packages/core/src/plugins.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = await mkdtemp(join(tmpdir(), "plugins-rec-"));
const places = [realpathSync.native(root), realpathSync(root), root];
/** A text without this computer's folders. */
const norm = (s: string): string => {
  let out = s;
  for (const p of places) for (const v of [p, p.replaceAll("\\", "/")]) out = out.replaceAll(v, "<root>");
  return out.includes("<root>") ? out.replaceAll("\\", "/") : out;
};
const clean = (v: unknown): unknown => (typeof v === "string" ? norm(v) : Array.isArray(v) ? v.map(clean) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v);
const attempt = async (fn: () => unknown): Promise<unknown> => {
  try {
    return { ok: await fn() };
  } catch (e) {
    return { refused: (e as Error).message };
  }
};

// --- signatures -----------------------------------------------------------------------------------------------------

const zip = Buffer.from(B_ZIP, "base64");
function signed(content: Uint8Array, sig: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32LE(sig.length, 0);
  return Buffer.concat([content, Buffer.from("MCPB_SIG_V1"), len, sig, Buffer.from("MCPB_SIG_END")]);
}
const p7 = (b64: string) => Buffer.from(b64, "base64");
const changed = Buffer.from(zip);
changed[40] = changed[40]! ^ 1;
const badLength = Buffer.from(signed(zip, p7(LEAF_P7)));
badLength.writeUInt32LE(5, zip.length + 11);
const bundles: Record<string, Buffer> = {
  unsigned: zip,
  signed: signed(zip, p7(LEAF_P7)),
  websiteCertificate: signed(zip, p7(TLSLEAF_P7)),
  selfSigned: signed(zip, p7(SELF_P7)),
  changedAfterSigning: signed(changed, p7(LEAF_P7)),
  wrongLength: badLength,
  notASignature: signed(zip, Buffer.from("not a signature at all")),
  cutSignature: signed(zip, p7(LEAF_P7).subarray(0, 300)),
  bytesAfterBlock: Buffer.concat([signed(zip, p7(LEAF_P7)), Buffer.from("x")]),
  chain: signed(zip, p7(CHAIN_P7)),
  websiteChain: signed(zip, p7(WEB_CHAIN_P7)),
};
const testRoots = [new X509Certificate(CA_PEM), new X509Certificate(CHAIN_CA_PEM)];
const at = (iso: string) => Date.parse(iso);
const check = (bytes: Buffer, roots: X509Certificate[], now: string) => {
  const r = checkMcpbSignature(bytes, { roots, now: at(now) });
  return { signature: r.signature, contentBytes: r.content.length };
};
const signatures = {
  t: "signatures",
  trusted: Object.fromEntries(Object.entries(bundles).map(([k, b]) => [k, check(b, testRoots, "2027-06-01T00:00:00Z")])),
  noRoots: Object.fromEntries(["signed", "selfSigned", "chain"].map((k) => [k, check(bundles[k]!, [], "2027-06-01T00:00:00Z")])),
  otherTimes: {
    signedBeforeItsStart: check(bundles.signed!, testRoots, "2020-01-01T00:00:00Z"),
    chainAfterIntermediateEnds: check(bundles.chain!, testRoots, "2040-01-01T00:00:00Z"),
  },
};

// --- extensions -----------------------------------------------------------------------------------------------------

const listed: Obj[] = [];
const store = new ExtensionStore(
  join(root, "extensions"),
  {
    upsert: async (c) => void listed.push({ upsert: c.id, enabled: c.enabled, command: c.command, managed: c.managed }),
    remove: async (id) => void listed.push({ remove: id }),
  },
  { seal: (t) => `sealed:${[...t].reverse().join("")}`, unseal: (t) => (t.startsWith("sealed:") ? [...t.slice(7)].reverse().join("") : undefined) },
  { home: join(root, "home"), desktop: join(root, "home", "Desktop"), documents: join(root, "home", "Documents"), downloads: join(root, "home", "Downloads") },
);
const brief = (i: ExtensionInfo) => ({ id: i.id, version: i.version, ready: i.ready, approved: i.approved, sandbox: i.sandbox, runs: i.runs, fields: i.fields.map((f) => ({ key: f.key, has: f.has, ...(f.value === undefined ? {} : { value: f.value }) })), ...(i.signature ? { signature: i.signature.status } : {}) });
const manifest = (over: Obj = {}): Obj => ({
  manifest_version: "0.2",
  name: "example",
  version: "1.0.0",
  description: "An example.",
  author: { name: "Example" },
  server: {
    type: "node",
    entry_point: "server/index.js",
    mcp_config: { command: "node", args: ["${__dirname}/server/index.js", "${user_config.folder}"], env: { EXAMPLE_KEY: "${user_config.key}", NODE_OPTIONS: "--require x", LD_PRELOAD: "x", "BAD NAME": "x", DESKTOP_DIR: "${DESKTOP}" } },
  },
  user_config: { key: { type: "string", title: "Key", required: true, sensitive: true }, folder: { type: "string", title: "Folder", default: "${HOME}" } },
  ...over,
});
const files = (m: Obj, extra: Record<string, string> = {}) => new Map<string, Uint8Array>(Object.entries({ "manifest.json": JSON.stringify(m), "server/index.js": "// an example\n", ...extra }).map(([k, v]) => [k, Buffer.from(v)]));

const installs: Obj = {};
for (const k of ["unsigned", "signed", "selfSigned", "changedAfterSigning"]) {
  installs[k] = await attempt(async () => brief(await store.install(bundles[k]!)));
  await store.uninstall("ext-signed-tool");
}
const badBundles: Obj = {
  notAZip: await attempt(() => store.install(Buffer.from("not a zip"))),
  noManifest: await attempt(() => store.installFiles(new Map([["a.txt", Buffer.from("a")]]))),
  manifestNotJson: await attempt(() => store.installFiles(new Map([["manifest.json", Buffer.from("{")]]))),
  noEntry: await attempt(() => store.installFiles(new Map([["manifest.json", Buffer.from(JSON.stringify(manifest()))]]))),
  entryOutside: await attempt(() => store.installFiles(files(manifest({ server: { type: "node", entry_point: "../index.js", mcp_config: { command: "node", args: [] } } })))),
  unknownType: await attempt(() => store.installFiles(files(manifest({ server: { type: "shell", entry_point: "server/index.js", mcp_config: { command: "sh", args: [] } } })))),
  fileOutside: await attempt(() => store.installFiles(files(manifest(), { "../outside.txt": "x" }))),
};
const before = listed.length;
const steps: Obj = {};
steps.install = await attempt(async () => brief(await store.installFiles(files(manifest()))));
const hash = (await store.list())[0]!.runHash;
const cfg = { id: "ext-example", name: "example", transport: "stdio" as const, command: "mcpb", args: [], env: {}, enabled: true, managed: { kind: "extension" as const, id: "ext-example" } };
const resolve = () => attempt(async () => {
  const r = await store.resolve(cfg);
  return { command: r.command, args: r.args, env: r.env, cwd: r.cwd };
});
steps.startBeforeApproval = await resolve();
steps.approveWrongHash = await attempt(async () => brief(await store.approve("ext-example", "0".repeat(64))));
steps.approve = await attempt(async () => brief(await store.approve("ext-example", hash)));
steps.startWithoutRequiredSetting = await resolve();
steps.configure = await attempt(async () => brief((await store.configure("ext-example", { key: "made-up" })).info));
steps.start = await resolve();
steps.sameFilesAgain = await attempt(async () => brief(await store.installFiles(files(manifest()))));
steps.newFiles = await attempt(async () => brief(await store.installFiles(files(manifest(), { "server/more.js": "// more\n" }))));
steps.startAfterNewFiles = await resolve();
steps.approveOldHash = await attempt(async () => brief(await store.approve("ext-example", hash)));
steps.takeBack = await attempt(async () => brief(await store.approve("ext-example", undefined)));
await store.uninstall("ext-example");
steps.startAfterUninstall = await resolve();
const extensions = { t: "extensions", installs, badBundles, steps, mcpList: listed.slice(before) };

// --- launch ---------------------------------------------------------------------------------------------------------

const parentEnv = { PATH: "/usr/bin", HOME: "/home/example", LANG: "en_US.UTF-8", SYSTEMROOT: "C:\\Windows", MADE_UP_API_KEY: "made-up", SSH_AUTH_SOCK: "/tmp/agent", AWS_SECRET_ACCESS_KEY: "made-up" };
const input = {
  runtime: "python" as const,
  command: "python3",
  args: ["server.py"],
  declaredEnv: { EXAMPLE: "1", ELECTRON_RUN_AS_NODE: "1", DYLD_INSERT_LIBRARIES: "x", PYTHONHOME: "x", node_path: "x" },
  appDir: "/home/example/.kesher/extensions/example/app",
  dataDir: "/home/example/.kesher/extensions/example/data",
  userReadDirs: ["/home/example/notes", "/home/example/.ssh", "/", "/home/example"],
  userWriteDirs: ["/home/example/out", "/home/example/.kesher"],
  network: false,
  parentEnv,
};
const sandboxEnv = { home: "/home/example", dataRoot: "/home/example/.kesher" };
const cases: Array<[string, NodeJS.PlatformName, boolean, boolean]> = [
  ["linux", "linux", true, true],
  ["linuxNoTool", "linux", true, false],
  ["linuxOff", "linux", false, true],
  ["mac", "darwin", true, true],
  ["windows", "win32", true, false],
];
const launch = {
  t: "launch",
  ...Object.fromEntries(
    await Promise.all(
      cases.map(async ([name, platform, enabled, tool]) => [
        name,
        await attempt(() => planExtensionLaunch({ ...input, platform: platform as NodeJS.Platform, sandbox: { enabled, env: sandboxEnv, ...(tool ? { tool: { kind: platform === "darwin" ? "sandbox-exec" : "bwrap", path: `/usr/bin/${platform === "darwin" ? "sandbox-exec" : "bwrap"}` } as never } : {}) } })),
      ]),
    ),
  ),
  dashCommand: await attempt(() => planExtensionLaunch({ ...input, command: "--all", platform: "linux", sandbox: { enabled: true, env: sandboxEnv, tool: { kind: "bwrap", path: "/usr/bin/bwrap" } as never } })),
};

// --- the plugin host ------------------------------------------------------------------------------------------------

const code = `
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const what = {
  seesKey: () => process.env.MADE_UP_API_KEY !== undefined,
  readOwn: (c) => require("node:fs").readFileSync(c.dir + "/kesher-plugin.json", "utf8").length > 0,
  writeData: (c) => (require("node:fs").writeFileSync(c.data + "/note.txt", "a"), "written"),
  writeOwn: (c) => (require("node:fs").writeFileSync(c.dir + "/note.txt", "a"), "written"),
  readOutside: (c) => require("node:fs").readFileSync(c.outside, "utf8"),
  readOutsidePromise: (c) => require("node:fs/promises").readFile(c.outside, "utf8"),
  readStreamOutside: (c) => (new (require("node:fs").ReadStream)(c.outside), "opened"),
  writeOutside: (c) => (require("node:fs").appendFileSync(c.outside, "b"), "written"),
  renameOut: (c) => require("node:fs").renameSync(c.data + "/note.txt", c.outside),
  fetch: () => fetch("http://127.0.0.1:9/"),
  connect: () => require("node:net").connect(9, "127.0.0.1"),
  request: () => require("node:http").request("http://127.0.0.1:9/"),
  lookup: () => require("node:dns").lookup("example.invalid", () => {}),
  udp: () => require("node:dgram").createSocket("udp4"),
  spawn: () => require("node:child_process").spawn(process.execPath, ["-e", "0"]),
  exec: () => (require("node:child_process").execSync("echo a"), "ran"),
  worker: () => new (require("node:worker_threads").Worker)("0", { eval: true }),
  native: () => process.dlopen({ exports: {} }, "none.node"),
  binding: () => process.binding("fs"),
};
export default {
  activate(ctx) {
    ctx.registerTool({
      name: "try_" + ctx.pluginId,
      description: "Tries one thing.",
      inputSchema: { type: "object" },
      async run(c) {
        const r = await what[c.what](c);
        return { output: String(r) };
      },
    });
  },
};
`;
// One root per plugin, so the order (which of two same ids wins) does not depend on the file system's listing.
const plugins = join(root, "roots");
const folders: string[] = [];
const data = join(root, "data");
const outside = join(root, "outside.txt");
await writeFile(outside, "outside");
const add = async (folder: string, m: Obj | string, main = code) => {
  const dir = join(plugins, folder, folder);
  folders.push(folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "kesher-plugin.json"), typeof m === "string" ? m : JSON.stringify(m));
  await writeFile(join(dir, "index.mjs"), main);
};
const plugin = (id: string, permissions: string[], over: Obj = {}): Obj => ({ id, name: id, version: "1.0.0", kesher: { apiVersion: 1 }, main: "index.mjs", permissions, ...over });
const sets: Record<string, string[]> = { bare: [], netonly: ["network"], shellonly: ["shell"], filesonly: ["filesystem"] };
for (const [id, permissions] of Object.entries(sets)) await add(id, plugin(id, permissions));
await add("z-again", plugin("bare", []));
await add("newer", plugin("newer", [], { kesher: { apiVersion: 99 } }));
await add("noshell", plugin("noshell", [], { programs: [{ id: "x", name: "x", description: "x", command: "x" }] }));
await add("broken", "{");
await add("example-off", plugin("example-off", []));
await add("noexport", plugin("noexport", []), "export const a = 1;\n");
await add("throws", plugin("throws", []), 'export default { activate() { require("x"); } };\n');
await add("eager", plugin("eager", []), 'import { connect } from "node:net";\nexport default { activate() { connect(9, "127.0.0.1"); } };\n');

process.env.MADE_UP_API_KEY = "made-up";
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => undefined;
const host = new PluginHost(new ProviderRegistry(), KesherConfigSchema.parse({}), data);
const tries: Obj = {};
let loaded: unknown;
try {
  await host.loadAll(folders.map((f) => join(plugins, f)));
  loaded = host.list().map((p) => ({ id: p.manifest.id, status: p.status, ...(p.error ? { error: p.error } : {}), ...(p.isolation ? { isolation: p.isolation } : {}) }));
  const whats: Record<string, string[]> = {
    bare: ["seesKey", "readOwn", "writeData", "writeOwn", "readOutside", "readOutsidePromise", "readStreamOutside", "writeOutside", "renameOut", "fetch", "connect", "request", "lookup", "udp", "spawn", "exec", "worker", "native", "binding"],
    netonly: ["readOutside", "spawn", "native", "binding"],
    shellonly: ["connect", "exec", "readOutside", "binding"],
    filesonly: ["readOutside", "writeData", "fetch", "spawn"],
  };
  for (const [id, list] of Object.entries(whats)) {
    const tool = host.tools.get(`try_${id}`);
    const c = { dir: join(plugins, id, id), data: join(data, "plugin-data", id), outside };
    const out: Obj = {};
    for (const what of list) out[what] = tool ? await attempt(async () => ((await tool.run({ ...c, what }, new AbortController().signal)) as { output: string }).output) : "no tool";
    tries[id] = out;
  }
} finally {
  await host.deactivateAll();
  Object.assign(console, quiet);
}

writeGolden("plugins", [signatures, extensions, launch, { t: "host", loaded, tries }].map(clean));
await rm(root, { recursive: true, force: true, maxRetries: 5 });
// A plugin that failed to start leaves its process waiting for messages; leaving here ends them too.
process.exit(0);
