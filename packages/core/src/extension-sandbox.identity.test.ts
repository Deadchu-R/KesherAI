/**
 * Writes and checks the golden cases of the Rust port `extension_sandbox` (made-up data only; nothing is run or read).
 * What `childEnv` and `planSandbox` are asked and answer is kept beside each case, so the Rust test can stand in for
 * them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { delimiter } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { childEnv } from "./child-env.js";
import { extensionCommand, extensionEnv, ExtensionSandboxSupervisor, planExtensionLaunch, type ExtensionLaunchInput, type ExtensionRuntime } from "./extension-sandbox.js";
import { planSandbox } from "./sandbox-plan.js";
import { runtimeDirs, SandboxRuntime } from "./sandbox-runtime.js";

type PlanAsk = Parameters<typeof planSandbox>[0];

const PARENT: Record<string, string> = {
  PATH: "/usr/local/bin:/usr/bin",
  SYSTEMROOT: "C:\\Windows",
  TEMP: "/tmp",
  LANG: "he_IL.UTF-8",
  OPENAI_API_KEY: "made-up-secret",
  GITHUB_TOKEN: "made-up-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  LD_PRELOAD: "/tmp/evil.so",
};

const PYTHON_ENV = { PYTHONNOUSERSITE: "1", PYTHONDONTWRITEBYTECODE: "1", PYTHONIOENCODING: "utf-8", PYTHONUNBUFFERED: "1" };

/** The `childEnv` call `extensionEnv` makes, with its answer. */
function childEnvPart(parent: Record<string, string>, runtime: string, declared: Record<string, string> = {}) {
  const kept: Record<string, string> = {};
  for (const [k, v] of Object.entries(declared)) {
    if (!/^(?:LD_|DYLD_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|PYTHONSTARTUP$|PYTHONHOME$|PYTHONINSPECT$)/i.test(k) && /^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) kept[k] = v;
  }
  const extra: Record<string, string> = { ...(runtime === "python" ? PYTHON_ENV : {}), ...kept };
  return { extra, out: childEnv(parent, extra) };
}

/** A `planSandbox` call with its answer, or the text it throws. */
function planPart(ask: PlanAsk) {
  try {
    return { ask, out: planSandbox(ask) };
  } catch (e) {
    return { ask, error: (e as Error).message };
  }
}

function envCase(parent: Record<string, string>, runtime: string, declared?: Record<string, string>, builtInNode?: boolean) {
  const out = extensionEnv(parent, { runtime: runtime as ExtensionRuntime, ...(declared ? { declared } : {}), ...(builtInNode ? { builtInNode } : {}) });
  return { fn: "extensionEnv", in: { parent, runtime, declared: declared ?? {}, builtInNode: builtInNode ?? false }, parts: { childEnv: childEnvPart(parent, runtime, declared) }, out };
}

function commandCase(runtime: string, command: string, electronExecPath?: string) {
  const out = extensionCommand({ runtime: runtime as ExtensionRuntime, command, ...(electronExecPath === undefined ? {} : { electronExecPath }) });
  return { fn: "extensionCommand", in: { runtime, command, electronExecPath: electronExecPath ?? null }, out };
}

const HOME = { home: "/made-up/dana", dataRoot: "/made-up/dana/.kesher" };
const EXT = "/made-up/dana/.kesher/extensions/ext-weather";
const BWRAP = { kind: "bwrap" as const, path: "/usr/bin/bwrap" };
const SEATBELT = { kind: "sandbox-exec" as const, path: "/usr/bin/sandbox-exec" };

const input = (over: Partial<ExtensionLaunchInput> = {}): ExtensionLaunchInput => ({
  runtime: "node",
  command: "node",
  args: [`${EXT}/app/server/index.js`],
  declaredEnv: { WEATHER_KEY: "k" },
  appDir: `${EXT}/app`,
  dataDir: `${EXT}/data`,
  network: false,
  platform: "linux",
  parentEnv: PARENT,
  electronExecPath: "/opt/KesherAI/kesherai",
  sandbox: { enabled: true, tool: BWRAP, env: HOME },
  ...over,
});

/** The calls `planExtensionLaunch` makes, checked against what it returns. */
function launchParts(i: ExtensionLaunchInput, out: ReturnType<typeof planExtensionLaunch> | undefined) {
  const c = extensionCommand({ runtime: i.runtime, command: i.command, ...(i.electronExecPath ? { electronExecPath: i.electronExecPath } : {}) });
  const child = childEnvPart(i.parentEnv as Record<string, string>, i.runtime, i.declaredEnv);
  const read = [i.appDir, ...(i.runtimeDirs ?? []), ...(i.userReadDirs ?? [])];
  if (c.builtInNode && i.electronExecPath) read.push(i.electronExecPath.replace(/[\\/][^\\/]+$/, ""));
  const plan = planPart({
    platform: i.platform,
    ...(i.sandbox.tool ? { tool: i.sandbox.tool } : {}),
    enabled: i.sandbox.enabled,
    policy: { readDirs: read, writeDirs: [i.dataDir, ...(i.userWriteDirs ?? [])], network: i.network, cwd: i.appDir, trusted: [i.appDir, i.dataDir] },
    env: i.sandbox.env,
    command: c.command,
    args: i.args,
  });
  if (out) {
    assert.deepEqual([out.command, out.args], [plan.out!.command, plan.out!.args]);
    assert.deepEqual(out.env, { ...child.out, ...(c.builtInNode ? { ELECTRON_RUN_AS_NODE: "1" } : {}) });
  }
  return { childEnv: child, planSandbox: plan };
}

function launchCase(over: Partial<ExtensionLaunchInput> = {}) {
  const i = input(over);
  try {
    const out = planExtensionLaunch(i);
    return { fn: "planExtensionLaunch", in: i, parts: launchParts(i, out), out };
  } catch (e) {
    return { fn: "planExtensionLaunch", in: i, parts: launchParts(i, undefined), error: (e as Error).message };
  }
}

/** `runtimeDirs` of a PATH made of these folders, joined the way this system joins them. */
function dirsCase(folders: string[] | null) {
  return { fn: "runtimeDirs", in: { folders }, out: runtimeDirs(folders?.join(delimiter)) };
}

interface Computer {
  platform: string;
  enabled: boolean;
  found: string | null;
  works: boolean;
}

/** A runtime on a made-up computer, and what it looked for. */
function fakeRuntime(c: Computer) {
  const looked: string[] = [];
  const probed: unknown[] = [];
  const runtime = new SandboxRuntime({
    enabled: () => c.enabled,
    env: HOME,
    platform: c.platform as NodeJS.Platform,
    find: (name) => {
      looked.push(name);
      return c.found ?? undefined;
    },
    probe: async (t) => {
      probed.push(t);
      return c.works;
    },
  });
  return { runtime, looked, probed };
}

async function runtimeCase(c: Computer, command = "python3", args = ["-m", "server"]) {
  const { runtime, looked, probed } = fakeRuntime(c);
  const tool = (await runtime.tool()) ?? null;
  const status = await runtime.status();
  const policy = { readDirs: ["/made-up/plugin", "relative"], writeDirs: ["/made-up/plugin-data"], network: true };
  const found = tool ?? undefined;
  const ask: PlanAsk = { platform: c.platform as NodeJS.Platform, ...(found ? { tool: found } : {}), enabled: c.enabled, policy, env: HOME, command, args };
  const part = planPart(ask);
  if (part.out) assert.deepEqual(await runtime.plan(command, args, policy), part.out);
  else await assert.rejects(runtime.plan(command, args, policy), { message: part.error });
  return { fn: "SandboxRuntime", in: { ...c, command, args, policy, env: HOME }, parts: { planSandbox: part }, out: { tool, status, looked, probed } };
}

async function supervisorCase(computer: Computer | null, platform: string, request: Partial<ExtensionLaunchInput>, electronExecPath?: string) {
  const runtime = computer ? fakeRuntime(computer).runtime : undefined;
  const supervisor = new ExtensionSandboxSupervisor({
    ...(runtime ? { runtime } : {}),
    env: HOME,
    platform: platform as NodeJS.Platform,
    parentEnv: PARENT,
    ...(electronExecPath === undefined ? {} : { electronExecPath }),
  });
  const { platform: _p, parentEnv: _e, sandbox: _s, electronExecPath: _x, ...i } = input(request);
  const out = await supervisor.plan(i);
  const tool = await runtime?.tool();
  const full: ExtensionLaunchInput = {
    ...i,
    platform: platform as NodeJS.Platform,
    parentEnv: PARENT,
    ...(electronExecPath ? { electronExecPath } : {}),
    sandbox: { enabled: computer?.enabled ?? false, ...(tool ? { tool } : {}), env: HOME },
  };
  return { fn: "supervisor", in: { computer, platform, request: i, parent: PARENT, env: HOME, electronExecPath: electronExecPath ?? null }, parts: launchParts(full, out), out };
}

async function cases() {
  const declared = { WEATHER_KEY: "user-typed", LD_PRELOAD: "/x.so", dyld_insert_libraries: "/x.dylib", NODE_OPTIONS: "--inspect", Node_Path: "/x", NODE_OPTIONS_2: "kept", ELECTRON_RUN_AS_NODE: "0", PYTHONHOME: "/x", "BAD NAME": "x", "1BAD": "x", "מפתח": "ערך", "": "empty", "LINE\n": "x", HEBREW_VALUE: "שלום \"עולם\"", PATH: "/made-up/bin" };
  const linux: Computer = { platform: "linux", enabled: true, found: "/usr/bin/bwrap", works: true };
  return [
    envCase(PARENT, "node", declared),
    envCase(PARENT, "node", undefined, true),
    envCase(PARENT, "python", { PYTHONIOENCODING: "cp1255", PYTHONSTARTUP: "/x.py", A: "" }),
    envCase(PARENT, "python", undefined, true),
    envCase(PARENT, "binary", {}),
    envCase({}, "ruby", JSON.parse('{"__proto__":"x","7":"seven","B":"b"}') as Record<string, string>),
    commandCase("node", "node", "/Applications/KesherAI.app/KesherAI"),
    commandCase("node", "node"),
    commandCase("node", "node", ""),
    commandCase("node", "/opt/node/bin/node", "/k"),
    commandCase("node", "Node", "/k"),
    commandCase("python", "python3", "/k"),
    commandCase("binary", "/ext/app/server", "/k"),
    commandCase("", "", "/k"),
    commandCase("node", "שרת", "/k"),
    launchCase({ userReadDirs: ["/made-up/dana/Documents/weather", "/made-up/dana/.ssh"] }),
    launchCase({ network: true, userWriteDirs: ["/made-up/dana/מסמכים", "/made-up/dana"], runtimeDirs: ["/made-up/tools/bin"], declaredEnv: { LD_PRELOAD: "x" } }),
    launchCase({ platform: "darwin", sandbox: { enabled: true, tool: SEATBELT, env: HOME }, runtime: "python", command: "python3", args: ["-m", "server"] }),
    launchCase({ platform: "darwin", sandbox: { enabled: true, env: HOME } }),
    launchCase({ platform: "darwin", network: true, sandbox: { enabled: true, tool: SEATBELT, env: { ...HOME, extraForbidden: ["/made-up/private"] } }, userReadDirs: ["/made-up/private"] }),
    launchCase({ platform: "win32", appDir: "C:\\made-up\\x\\app", dataDir: "C:\\made-up\\x\\data", electronExecPath: "C:\\Program Files\\KesherAI\\KesherAI.exe" }),
    launchCase({ platform: "freebsd" }),
    launchCase({ sandbox: { enabled: true, env: HOME } }),
    launchCase({ sandbox: { enabled: true, tool: SEATBELT, env: HOME } }),
    launchCase({ sandbox: { enabled: false, tool: BWRAP, env: HOME } }),
    launchCase({ electronExecPath: "kesherai" }),
    launchCase({ electronExecPath: "/kesherai" }),
    launchCase({ electronExecPath: "/opt/KesherAI/" }),
    launchCase({ electronExecPath: "", args: [], declaredEnv: {} }),
    launchCase({ command: "-rf" }),
    launchCase({ command: "", runtime: "binary" }),
    dirsCase(null),
    dirsCase([]),
    dirsCase([""]),
    dirsCase(["/usr/local/bin", "/usr", "/bin", "/sbin", "/lib64/x", "/libexec/tools/bin", "relative/bin", ""]),
    dirsCase(["/made-up/dana/.nvm/bin", "/made-up/dana/.nvm/lib", "/made-up/dana/.nvm/bin", "/opt/node/bin", "/opt/node/bin/", "/opt", "/", "/a//", "/a/b//", "/a/b/c"]),
    dirsCase(["/כלים/שלי/bin", "/usr\n/a/b"]),
    await runtimeCase(linux),
    await runtimeCase({ ...linux, enabled: false }),
    await runtimeCase({ ...linux, works: false }),
    await runtimeCase({ ...linux, found: null }),
    await runtimeCase({ ...linux, found: "" }),
    await runtimeCase({ platform: "darwin", enabled: true, found: "/usr/bin/sandbox-exec", works: true }),
    await runtimeCase({ ...linux, platform: "win32" }),
    await runtimeCase({ ...linux, platform: "win32", enabled: false }),
    await runtimeCase(linux, "-x", []),
    await supervisorCase(null, "linux", { runtime: "binary", command: "/made-up/server", args: [] }),
    await supervisorCase(linux, "linux", {}, "/opt/KesherAI/kesherai"),
    await supervisorCase({ ...linux, enabled: false }, "linux", {}, ""),
    await supervisorCase({ ...linux, works: false }, "linux", { runtime: "python", command: "python3", userReadDirs: ["/made-up/מזג"] }),
  ];
}

test("extension_sandbox gives the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("extension_sandbox", made);
  assert.deepEqual(
    readGolden("extension_sandbox").map((c) => JSON.stringify(c)),
    made.map((c) => JSON.stringify(c)),
  );
});
