import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { checkUserConfig, defaultPaths, ExtensionStore, McpbError, parseManifest, startCommand, type McpbManifest } from "./mcpb.js";
import type { McpServerConfig } from "./mcp.js";

const manifestJson = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    manifest_version: "0.2",
    name: "My Tool",
    display_name: "My Tool",
    version: "1.2.0",
    description: "Does a thing.",
    author: { name: "Someone" },
    server: {
      type: "node",
      entry_point: "server/index.js",
      mcp_config: {
        command: "node",
        args: ["${__dirname}/server/index.js", "${user_config.mode}", "${user_config.dirs}"],
        env: { API_KEY: "${user_config.api_key}", HOME_DIR: "${HOME}", EMPTY: "${user_config.nothing}" },
        platform_overrides: { win32: { command: "node.exe", env: { WIN: "1" } } },
      },
    },
    tools: [{ name: "do_it", description: "Does it" }],
    user_config: {
      api_key: { type: "string", title: "API key", sensitive: true, required: true },
      mode: { type: "string", title: "Mode", default: "fast" },
      dirs: { type: "directory", title: "Folders", multiple: true },
      nothing: { type: "string", title: "Nothing" },
      limit: { type: "number", title: "Limit", min: 1, max: 10 },
    },
    compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=18" } },
    ...over,
  });

const bundle = (m = manifestJson()) => zipSync({ "manifest.json": strToU8(m), "server/index.js": strToU8("// server") });

test("a manifest with manifest_version or the old dxt_version is accepted; the rest is checked", () => {
  assert.equal(parseManifest(manifestJson(), "linux").displayName, "My Tool");
  const old = JSON.parse(manifestJson()) as Record<string, unknown>;
  delete old.manifest_version;
  old.dxt_version = "0.1";
  assert.equal(parseManifest(JSON.stringify(old), "linux").spec, "0.1");
  delete old.dxt_version;
  assert.throws(() => parseManifest(JSON.stringify(old)), /manifest_version/);
  assert.throws(() => parseManifest("{nope"), /not valid JSON/);
  assert.throws(() => parseManifest(manifestJson({ server: { type: "ruby", entry_point: "a" } })), /server.type/);
  assert.throws(() => parseManifest(manifestJson({ server: { type: "node", entry_point: "../x.js" } })), /entry_point/);
  assert.throws(() => parseManifest(manifestJson({ user_config: { k: { type: "color" } } })), /unknown type/);
  assert.throws(() => parseManifest(manifestJson({ compatibility: { platforms: ["darwin"] } }), "linux"), /not for this computer/);
});

test("a server without mcp_config starts from its type", () => {
  const m = parseManifest(manifestJson({ server: { type: "python", entry_point: "main.py" } }), "linux");
  assert.deepEqual(startCommand(m, "/ext/app", {}, { platform: "linux", paths: defaultPaths("/h") }), { command: "python", args: ["/ext/app/main.py"], env: {} });
  const b = parseManifest(manifestJson({ server: { type: "binary", entry_point: "bin/tool" } }), "linux");
  assert.equal(startCommand(b, "/ext/app", {}, { platform: "linux" }).command, "/ext/app/bin/tool");
});

test("user_config: defaults, required, ranges, lists", () => {
  const m = parseManifest(manifestJson(), "linux");
  const bad = checkUserConfig(m.userConfig, { limit: 99 });
  assert.equal(bad.errors.api_key, "required");
  assert.equal(bad.errors.limit, "range");
  const ok = checkUserConfig(m.userConfig, { api_key: "k", dirs: ["/a", "/b"], limit: "3" });
  assert.deepEqual(ok.errors, {});
  assert.deepEqual(ok.values, { api_key: "k", mode: "fast", dirs: ["/a", "/b"], limit: 3 });
});

test("startCommand fills the placeholders, spreads a list, drops what is empty and applies the platform override", () => {
  const m = parseManifest(manifestJson(), "linux") as McpbManifest;
  const values = { api_key: "k", mode: "fast", dirs: ["/a", "/b"] };
  const paths = defaultPaths("/home/u");
  const linux = startCommand(m, "/ext/app", values, { platform: "linux", paths });
  assert.equal(linux.command, "node");
  assert.deepEqual(linux.args, ["/ext/app/server/index.js", "fast", "/a", "/b"]);
  assert.deepEqual(linux.env, { API_KEY: "k", HOME_DIR: "/home/u" });
  const win = startCommand(m, "C:/ext", values, { platform: "win32", paths });
  assert.equal(win.command, "node.exe");
  assert.equal(win.env.WIN, "1");
  // An optional list nobody filled in leaves no argument at all.
  assert.deepEqual(startCommand(m, "/x", { api_key: "k" }, { platform: "linux", paths }).args, ["/x/server/index.js"]);
});

/** A store with a fake MCP list and a fake seal (reversible, so a test can see whether a value was sealed). */
async function store() {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ext-"));
  const servers = new Map<string, McpServerConfig>();
  const host = { upsert: async (c: McpServerConfig) => void servers.set(c.id, c), remove: async (id: string) => void servers.delete(id) };
  const seal = { seal: (t: string) => `sealed:${Buffer.from(t).toString("base64")}`, unseal: (t: string) => (t.startsWith("sealed:") ? Buffer.from(t.slice(7), "base64").toString() : undefined) };
  return { dir, servers, store: new ExtensionStore(dir, host, seal, defaultPaths("/home/u")) };
}

test("install unpacks the bundle, adds a server that stays off until required settings are filled", async () => {
  const { dir, servers, store: s } = await store();
  const info = await s.install(bundle());
  assert.equal(info.id, "ext-my-tool");
  assert.equal(info.ready, false);
  assert.equal(await readFile(join(dir, info.id, "app", "server", "index.js"), "utf8"), "// server");
  const entry = servers.get(info.id)!;
  assert.equal(entry.enabled, false);
  assert.deepEqual(entry.managed, { kind: "extension", id: info.id });
  await s.approve(info.id, info.runHash);
  await assert.rejects(() => s.resolve(entry), /Fill in the settings first: API key/);
});

test("a sensitive setting is stored sealed, never shown again, and reaches the server only when it starts", async () => {
  const { dir, servers, store: s } = await store();
  const { id, runHash } = await s.install(bundle());
  await s.approve(id, runHash);
  const r = await s.configure(id, { api_key: "SECRET-123", mode: "slow", dirs: ["/d"] });
  assert.deepEqual(r.errors, {});
  assert.equal(r.info.ready, true);
  const field = r.info.fields.find((f) => f.key === "api_key")!;
  assert.equal(field.has, true);
  assert.equal(field.value, undefined);
  assert.equal(JSON.stringify(r.info).includes("SECRET-123"), false);
  const onDisk = await readFile(join(dir, id, "extension.json"), "utf8");
  assert.equal(onDisk.includes("SECRET-123"), false, "not written in plain");
  assert.match(onDisk, /sealed:/);
  const listed = servers.get(id)!;
  assert.equal(listed.enabled, true);
  assert.equal(JSON.stringify(listed).includes("SECRET-123"), false, "not in the MCP list either");
  const run = await s.resolve(listed);
  assert.equal(run.env!.API_KEY, "SECRET-123");
  assert.match(run.args![0]!, /app[\\/]server[\\/]index\.js$/);
  assert.deepEqual(run.args!.slice(1), ["slow", "/d"]);
  // Saving the form again with the placeholder keeps the secret.
  await s.configure(id, { api_key: "••••", mode: "fast" });
  assert.equal((await s.resolve(servers.get(id)!)).env!.API_KEY, "SECRET-123");
});

test("nothing runs before the user approves this exact bundle; a new version asks again", async () => {
  const { servers, store: s } = await store();
  const first = await s.install(bundle());
  await s.configure(first.id, { api_key: "k" });
  assert.equal(servers.get(first.id)!.enabled, false, "ready but not approved: stays off");
  await assert.rejects(() => s.resolve(servers.get(first.id)!), /Approve what this extension runs/);
  assert.equal(first.approved, false);
  assert.match(first.runs.command, /node/);
  await assert.rejects(() => s.approve(first.id, "0".repeat(64)), /changed/);
  assert.equal((await s.approve(first.id, first.runHash)).approved, true);
  assert.equal(servers.get(first.id)!.enabled, true);
  await s.resolve(servers.get(first.id)!);
  // The same bundle installed again keeps its approval; another version needs a new one.
  assert.equal((await s.install(bundle())).approved, true);
  const next = await s.install(bundle(manifestJson({ version: "9.9.9" })));
  assert.equal(next.approved, false);
  assert.notEqual(next.runHash, first.runHash);
  assert.equal(servers.get(first.id)!.enabled, false);
  // Taking the approval back stops it.
  await s.approve(first.id, next.runHash);
  assert.equal((await s.approve(first.id, undefined)).approved, false);
  assert.equal(servers.get(first.id)!.enabled, false);
});

test("bundleHash changes with any file's name or content", async () => {
  const { bundleHash } = await import("./mcpb.js");
  const a = new Map([["a.js", new Uint8Array([1])], ["b.js", new Uint8Array([2])]]);
  const b = new Map([["b.js", new Uint8Array([2])], ["a.js", new Uint8Array([1])]]);
  assert.equal(bundleHash(a), bundleHash(b), "order does not matter");
  assert.notEqual(bundleHash(a), bundleHash(new Map([["a.js", new Uint8Array([9])], ["b.js", new Uint8Array([2])]])));
  assert.notEqual(bundleHash(a), bundleHash(new Map([["c.js", new Uint8Array([1])], ["b.js", new Uint8Array([2])]])));
});

test("a value out of range is refused and nothing is saved; an update keeps the settings; uninstall removes everything", async () => {
  const { dir, servers, store: s } = await store();
  const { id } = await s.install(bundle());
  await s.configure(id, { api_key: "k", limit: 5 });
  const bad = await s.configure(id, { api_key: "k", limit: 50 });
  assert.equal(bad.errors.limit, "range");
  assert.equal((await s.list())[0]!.fields.find((f) => f.key === "limit")!.value, 5);
  const again = await s.install(bundle(manifestJson({ version: "1.3.0" })));
  assert.equal(again.version, "1.3.0");
  assert.equal(again.ready, true, "the saved key survived the update");
  await s.uninstall(id);
  assert.equal(servers.has(id), false);
  assert.deepEqual(await s.list(), []);
  void dir;
});

test("a bad bundle is refused with a readable message", async () => {
  const { store: s } = await store();
  await assert.rejects(() => s.install(zipSync({ "server/index.js": strToU8("x") })), /no manifest.json/);
  await assert.rejects(() => s.install(zipSync({ "manifest.json": strToU8(manifestJson()) })), /entry point/);
  await assert.rejects(() => s.install(zipSync({ "../manifest.json": strToU8(manifestJson()) })), McpbError);
  await assert.rejects(() => s.install(strToU8("plain text")), McpbError);
});

// The plan accepts only POSIX absolute paths and the store builds folders with the host's path rules, so this runs on
// hosts with POSIX paths (the Windows case is the runtime's own `unsupported-os`, covered by the plugin store's tests).
test("sandbox: an extension's server starts in the OS sandbox; new installs start with the network closed", { skip: process.platform === "win32" && "host paths are not POSIX" }, async () => {
  const { dir, servers, store: s } = await store();
  const { SandboxRuntime } = await import("./sandbox-runtime.js");
  s.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "/home/u", dataRoot: "/home/u/.kd" }, platform: "linux", find: () => "/usr/bin/bwrap", probe: async () => true }));
  const info = await s.install(bundle());
  assert.deepEqual(info.sandbox, { state: "on", tool: "bwrap", network: false });
  await s.configure(info.id, { api_key: "k", dirs: ["/work/notes"] });
  await s.approve(info.id, info.runHash);
  const cfg = await s.resolve(servers.get(info.id)!);
  const run = await s.sandboxServer(cfg, { PATH: "/usr/bin:/opt/tools/node/bin" });
  assert.equal(run.command, "/usr/bin/bwrap");
  const line = run.args!.join(" ");
  assert.ok(run.args!.includes("--unshare-all") && !run.args!.includes("--share-net"), "network closed");
  assert.ok(line.includes(`--bind-try ${join(dir, info.id, "data")}`), "writes its own data folder");
  assert.ok(line.includes("--bind-try /work/notes /work/notes"), "writes the folder its settings name");
  assert.ok(line.includes(join(dir, info.id, "app")) && !line.includes("extension.json"), "reads its bundle, not its saved settings");
  assert.ok(run.args!.includes("/opt/tools/node/bin"));
  assert.equal(run.env?.API_KEY, "k", "the environment is kept");
  // The user's switch opens the network at the next start; an update keeps the choice.
  assert.equal((await s.setNetwork(info.id, true)).sandbox.network, true);
  assert.ok((await s.sandboxServer(cfg, {})).args!.includes("--share-net"));
  assert.equal((await s.install(bundle())).sandbox.network, true);
  // A plugin's server, an HTTP server or a store without a sandbox is left alone.
  assert.equal((await s.sandboxServer({ ...cfg, managed: { kind: "plugin", id: "x:y" } }, {})).command, cfg.command);
  assert.equal((await s.sandboxServer({ ...cfg, transport: "http" }, {})).command, cfg.command);
  s.setSandbox(undefined);
  assert.equal((await s.sandboxServer(cfg, {})).command, cfg.command);
  await assert.rejects(() => s.setNetwork("ext-none", true), /No such extension/);
});

test("sandbox: an extension installed before sandboxing keeps its network; no tool is said, never hidden", async () => {
  const { dir, store: s } = await store();
  const { SandboxRuntime } = await import("./sandbox-runtime.js");
  const info = await s.install(bundle());
  // Saved before 07.12: no `network` field.
  const file = join(dir, info.id, "extension.json");
  const saved = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  delete saved.network;
  await writeFile(file, JSON.stringify(saved));
  s.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "/home/u", dataRoot: "/home/u/.kd" }, platform: "linux", find: () => undefined }));
  assert.deepEqual((await s.list())[0]!.sandbox, { state: "no-tool", network: true });
  s.setSandbox(new SandboxRuntime({ enabled: () => true, env: { home: "C:/Users/u", dataRoot: "C:/d" }, platform: "win32" }));
  assert.equal((await s.list())[0]!.sandbox.state, "unsupported-os");
  s.setSandbox(new SandboxRuntime({ enabled: () => false, env: { home: "/h", dataRoot: "/d" }, platform: "linux" }));
  assert.equal((await s.list())[0]!.sandbox.state, "off");
});

test("a signed bundle installs from the ZIP before its signature block, and the card says what the signature is", async () => {
  const { B_ZIP, SELF_P7 } = await import("./mcpb-signature.fixture.js");
  const sig = Buffer.from(SELF_P7, "base64");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(sig.length, 0);
  const file = Buffer.concat([Buffer.from(B_ZIP, "base64"), Buffer.from("MCPB_SIG_V1"), len, sig, Buffer.from("MCPB_SIG_END")]);
  const { dir, store: s } = await store();
  const info = await s.install(file);
  assert.equal(info.signature?.status, "self-signed");
  assert.equal(info.signature?.publisher, "Solo Dev");
  assert.equal(info.approved, false);
  assert.equal(await readFile(join(dir, info.id, "app", "server", "index.js"), "utf8"), "// server");
  assert.equal((await s.list()).find((x) => x.id === info.id)?.signature?.status, "self-signed");
  // An unsigned bundle says so too.
  assert.equal((await s.install(bundle())).signature?.status, "unsigned");
});

test("a signature that does not fit the file is refused with a message in both languages; nothing is installed", async () => {
  const { B_ZIP, SELF_P7 } = await import("./mcpb-signature.fixture.js");
  const sig = Buffer.from(SELF_P7, "base64");
  const len = Buffer.alloc(4);
  len.writeUInt32LE(sig.length, 0);
  const changed = Buffer.from(B_ZIP, "base64");
  changed[40] = changed[40]! ^ 1;
  const { store: s } = await store();
  await assert.rejects(
    () => s.install(Buffer.concat([changed, Buffer.from("MCPB_SIG_V1"), len, sig, Buffer.from("MCPB_SIG_END")])),
    (e: unknown) => e instanceof McpbError && /signature does not match/.test(e.message) && /החתימה/.test(e.he ?? ""),
  );
  assert.deepEqual(await s.list(), []);
});

test("a folder default of ${HOME} reaches the program as the real folder, whether or not the settings were saved", async () => {
  const { store: s, servers } = await store();
  const m = manifestJson({
    server: { type: "node", entry_point: "server/index.js", mcp_config: { command: "node", args: ["${user_config.folder}", "${user_config.typed}"], env: { DIR: "${user_config.folder}" } } },
    user_config: { folder: { type: "directory", title: "Folder", default: "${HOME}" }, typed: { type: "string", title: "Typed" } },
  });
  const { id, runHash } = await s.install(bundle(m));
  await s.approve(id, runHash);
  const home = defaultPaths("/home/u").home;
  const run = async () => await s.resolve(servers.get(id)!);
  assert.deepEqual((await run()).args, [home]);
  assert.equal((await run()).env!.DIR, home);
  // A saved default is filled the same; what the user typed stays as typed.
  await s.configure(id, { folder: "${HOME}", typed: "${HOME}/x" });
  assert.deepEqual((await run()).args, [home, "${HOME}/x"]);
  assert.equal((await s.list())[0]!.fields.find((f) => f.key === "folder")!.value, home);
});
