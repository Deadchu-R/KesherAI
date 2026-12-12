import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extensionCommand, extensionEnv, ExtensionSandboxSupervisor, planExtensionLaunch, type ExtensionLaunchInput } from "./extension-sandbox.js";

/** A parent environment full of secrets, with the few system names a program needs. */
const PARENT: NodeJS.ProcessEnv = {
  PATH: "/usr/local/bin:/usr/bin",
  SYSTEMROOT: "C:\\Windows",
  TEMP: "/tmp",
  LANG: "he_IL.UTF-8",
  OPENAI_API_KEY: "sk-secret",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  GITHUB_TOKEN: "ghp_secret",
  SSH_AUTH_SOCK: "/tmp/agent.sock",
  KESHER_TOKEN: "kesher-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  LD_PRELOAD: "/tmp/evil.so",
};

test("extension env: only named system variables and the bundle's own values pass; secrets are never inherited", () => {
  const { env, refused } = extensionEnv(PARENT, { runtime: "node", declared: { WEATHER_KEY: "user-typed", LD_PRELOAD: "/x.so", DYLD_INSERT_LIBRARIES: "/x.dylib", NODE_OPTIONS: "--inspect", ELECTRON_RUN_AS_NODE: "0", "BAD NAME": "x" } });
  assert.deepEqual(Object.keys(env).sort(), ["LANG", "PATH", "SYSTEMROOT", "TEMP", "WEATHER_KEY"]);
  assert.equal(env.WEATHER_KEY, "user-typed");
  assert.deepEqual(refused.sort(), ["BAD NAME", "DYLD_INSERT_LIBRARIES", "ELECTRON_RUN_AS_NODE", "LD_PRELOAD", "NODE_OPTIONS"]);
  for (const v of Object.values(env)) assert.doesNotMatch(v, /secret|evil/);
  // The app's own Node, and a Python server's fixed settings.
  assert.equal(extensionEnv(PARENT, { runtime: "node", builtInNode: true }).env.ELECTRON_RUN_AS_NODE, "1");
  const py = extensionEnv(PARENT, { runtime: "python" }).env;
  assert.deepEqual([py.PYTHONNOUSERSITE, py.PYTHONDONTWRITEBYTECODE, py.PYTHONIOENCODING, py.ELECTRON_RUN_AS_NODE], ["1", "1", "utf-8", undefined]);
});

test("extension command: a node server runs on the app's own binary inside Electron; python and binaries as declared", () => {
  assert.deepEqual(extensionCommand({ runtime: "node", command: "node", electronExecPath: "/Applications/KesherAI.app/KesherAI" }), { command: "/Applications/KesherAI.app/KesherAI", builtInNode: true });
  assert.deepEqual(extensionCommand({ runtime: "node", command: "node" }), { command: "node", builtInNode: false });
  assert.deepEqual(extensionCommand({ runtime: "node", command: "/opt/node/bin/node", electronExecPath: "/k" }), { command: "/opt/node/bin/node", builtInNode: false });
  assert.deepEqual(extensionCommand({ runtime: "python", command: "python3", electronExecPath: "/k" }), { command: "python3", builtInNode: false });
  assert.deepEqual(extensionCommand({ runtime: "binary", command: "/ext/app/server", electronExecPath: "/k" }), { command: "/ext/app/server", builtInNode: false });
});

/** A launch on a given computer. */
const input = (over: Partial<ExtensionLaunchInput>): ExtensionLaunchInput => ({
  runtime: "node",
  command: "node",
  args: ["/home/dana/.kesher/extensions/ext-weather/app/server/index.js"],
  declaredEnv: { WEATHER_KEY: "k" },
  appDir: "/home/dana/.kesher/extensions/ext-weather/app",
  dataDir: "/home/dana/.kesher/extensions/ext-weather/data",
  network: false,
  platform: "linux",
  parentEnv: PARENT,
  electronExecPath: "/opt/KesherAI/kesherai",
  sandbox: { enabled: true, tool: { kind: "bwrap", path: "/usr/bin/bwrap" }, env: { home: "/home/dana", dataRoot: "/home/dana/.kesher" } },
  ...over,
});

test("extension launch: Linux runs it in bwrap with only its folders, no network, its own HOME and folder", () => {
  const l = planExtensionLaunch(input({ userReadDirs: ["/home/dana/Documents/weather", "/home/dana/.ssh"] }));
  assert.equal(l.command, "/usr/bin/bwrap");
  assert.equal(l.isolation.kind, "bwrap");
  assert.equal(l.isolation.network, false);
  assert.ok(!l.args.includes("--share-net"));
  const pairs = (flag: string) => l.args.flatMap((a, i) => (a === flag ? [l.args[i + 1]] : []));
  assert.ok(pairs("--ro-bind-try").includes("/home/dana/.kesher/extensions/ext-weather/app"));
  assert.ok(pairs("--ro-bind-try").includes("/home/dana/Documents/weather"));
  assert.ok(pairs("--ro-bind-try").includes("/opt/KesherAI"), "the app's own Node can be read");
  assert.deepEqual(pairs("--bind-try"), ["/home/dana/.kesher/extensions/ext-weather/data"]);
  assert.deepEqual(pairs("--chdir"), ["/home/dana/.kesher/extensions/ext-weather/app"]);
  assert.deepEqual(l.refusedDirs, ["/home/dana/.ssh"]);
  assert.ok(!l.args.some((a) => a === "/home/dana" || a.startsWith("/home/dana/.ssh")));
  // The program after the wrapper: the app's binary as Node, with the bundle's arguments.
  assert.deepEqual(l.args.slice(-2), ["/opt/KesherAI/kesherai", "/home/dana/.kesher/extensions/ext-weather/app/server/index.js"]);
  assert.equal(l.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(l.env.OPENAI_API_KEY, undefined);
  assert.equal(l.cwd, "/home/dana/.kesher/extensions/ext-weather/app");
});

test("extension launch: macOS uses sandbox-exec; Windows and a missing tool say plainly what is left", () => {
  const mac = planExtensionLaunch(input({ platform: "darwin", sandbox: { enabled: true, tool: { kind: "sandbox-exec", path: "/usr/bin/sandbox-exec" }, env: { home: "/Users/dana", dataRoot: "/Users/dana/.kesher" } }, appDir: "/Users/dana/.kesher/extensions/x/app", dataDir: "/Users/dana/.kesher/extensions/x/data", runtime: "python", command: "python3", args: ["-m", "server"] }));
  assert.equal(mac.command, "/usr/bin/sandbox-exec");
  assert.equal(mac.args[0], "-p");
  assert.match(mac.args[1]!, /\(deny default\)|deny/);
  assert.deepEqual(mac.args.slice(2), ["python3", "-m", "server"]);
  assert.equal(mac.env.PYTHONNOUSERSITE, "1");
  const win = planExtensionLaunch(input({ platform: "win32", appDir: "C:\\Users\\dana\\.kesher\\extensions\\x\\app", dataDir: "C:\\Users\\dana\\.kesher\\extensions\\x\\data", electronExecPath: "C:\\Program Files\\KesherAI\\KesherAI.exe" }));
  assert.deepEqual([win.isolation.kind, win.isolation.reason], ["none", "unsupported-os"]);
  assert.equal(win.command, "C:\\Program Files\\KesherAI\\KesherAI.exe");
  assert.equal(win.cwd, "C:\\Users\\dana\\.kesher\\extensions\\x\\app");
  assert.match(win.isolation.note, /Windows.*allowed environment variables.*own folder/);
  assert.equal(win.env.GITHUB_TOKEN, undefined);
  const noTool = planExtensionLaunch(input({ sandbox: { enabled: true, env: { home: "/home/dana", dataRoot: "/home/dana/.kesher" } } }));
  assert.deepEqual([noTool.isolation.kind, noTool.isolation.reason], ["none", "no-tool"]);
  assert.match(noTool.isolation.note, /bwrap is missing/);
  assert.equal(planExtensionLaunch(input({ sandbox: { enabled: false, tool: { kind: "bwrap", path: "/usr/bin/bwrap" }, env: { home: "/home/dana", dataRoot: "/home/dana/.kesher" } } })).isolation.reason, "off");
});

test("extension supervisor: a real server starts in its own folder and sees no secret of the parent", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kesher-ext-sandbox-")));
  const app = join(root, "app");
  await mkdir(app, { recursive: true });
  await writeFile(join(app, "server.js"), "process.stdout.write(JSON.stringify({ cwd: process.cwd(), keys: Object.keys(process.env), key: process.env.WEATHER_KEY }));");
  const sup = new ExtensionSandboxSupervisor({ env: { home: root, dataRoot: join(root, "data-root") }, parentEnv: { ...process.env, OPENAI_API_KEY: "sk-secret", GITHUB_TOKEN: "ghp_secret" } });
  // A "binary" server that is this test's Node (no sandbox runtime given: the setting reads as off).
  const l = await sup.plan({ runtime: "binary", command: process.execPath, args: [join(app, "server.js")], declaredEnv: { WEATHER_KEY: "k1" }, appDir: app, dataDir: join(root, "data"), network: false });
  assert.equal(l.isolation.kind, "none");
  const child = sup.start(l);
  let out = "";
  child.stdout!.setEncoding("utf8").on("data", (d: string) => (out += d));
  const code = await new Promise<number | null>((ok) => child.on("close", ok));
  assert.equal(code, 0);
  const seen = JSON.parse(out) as { cwd: string; keys: string[]; key: string };
  assert.equal(await realpath(seen.cwd), app);
  assert.equal(seen.key, "k1");
  for (const k of seen.keys) assert.doesNotMatch(k, /OPENAI|GITHUB|TOKEN|SECRET|API_KEY/i);
});
