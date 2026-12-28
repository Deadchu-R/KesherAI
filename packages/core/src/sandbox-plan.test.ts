import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDirs, forbiddenPaths, planSandbox, SandboxError, type SandboxPolicy } from "./sandbox-plan.js";
import { SandboxRuntime } from "./sandbox-runtime.js";

const env = { home: "/home/u", dataRoot: "/home/u/.kesherai" };
const bwrap = { kind: "bwrap" as const, path: "/usr/bin/bwrap" };
const mac = { kind: "sandbox-exec" as const, path: "/usr/bin/sandbox-exec" };
const policy: SandboxPolicy = { readDirs: ["/home/u/.kesherai/claude-plugins/plugins/p"], writeDirs: ["/home/u/.kesherai/claude-plugins/data/p"], network: false, trusted: ["/home/u/.kesherai/claude-plugins"] };
const plan = (p: Partial<Parameters<typeof planSandbox>[0]> = {}) => planSandbox({ platform: "linux", tool: bwrap, enabled: true, policy, env, command: "node", args: ["s.js"], ...p });

test("forbidden list holds ssh, claude, credentials and the data folder", () => {
  const f = forbiddenPaths(env);
  for (const p of ["/home/u/.ssh", "/home/u/.claude", "/home/u/.aws", "/home/u/.config/gcloud", "/home/u/.kesherai"]) assert.ok(f.includes(p), p);
});

test("checkDirs refuses forbidden folders, their parents and relative paths", () => {
  const r = checkDirs(["/home/u/.ssh", "/home/u/.ssh/keys", "/home/u", "/", "rel/x", "/home/u/proj", "/home/u/.kesherai/other"], env);
  assert.deepEqual(r.ok, ["/home/u/proj"]);
  assert.deepEqual(r.refused.map((x) => x.why), ["forbidden", "forbidden", "contains-forbidden", "contains-forbidden", "not-absolute", "forbidden"]);
});

test("a trusted folder inside the data folder is allowed, a sibling is not; trust never opens .ssh", () => {
  const t = ["/home/u/.kesherai/claude-plugins"];
  assert.deepEqual(checkDirs(["/home/u/.kesherai/claude-plugins/plugins/p"], env, t).ok, ["/home/u/.kesherai/claude-plugins/plugins/p"]);
  assert.equal(checkDirs(["/home/u/.kesherai/secrets"], env, t).ok.length, 0);
  assert.equal(checkDirs(["/home/u/.ssh"], env, ["/home/u/.ssh"]).ok.length, 0);
});

test("bwrap: namespaces, no network by default, only the granted folders", () => {
  const p = plan();
  assert.equal(p.kind, "bwrap");
  assert.equal(p.command, "/usr/bin/bwrap");
  assert.ok(p.args.includes("--unshare-all") && !p.args.includes("--share-net"));
  assert.ok(p.args.join(" ").includes("--bind-try /home/u/.kesherai/claude-plugins/data/p /home/u/.kesherai/claude-plugins/data/p"));
  assert.ok(!p.args.some((a) => a === "/home/u" || a.includes(".ssh")));
  assert.deepEqual(p.args.slice(-2), ["node", "s.js"]);
  assert.equal(plan({ policy: { ...policy, network: true } }).args.includes("--share-net"), true);
});

test("bwrap: a refused folder is listed and not mounted; cwd falls back to the root", () => {
  const p = plan({ policy: { ...policy, readDirs: [...policy.readDirs, "/home/u/.ssh", "/home/u"], cwd: "/home/u/.claude" } });
  assert.equal(p.refused.length, 3);
  assert.ok(!p.args.includes("--chdir"));
  assert.ok(!p.args.some((a) => a.includes(".ssh") || a.includes(".claude")));
});

test("sandbox-exec: deny default, the forbidden folders denied last, network only when asked", () => {
  const p = plan({ platform: "darwin", tool: mac });
  assert.equal(p.kind, "sandbox-exec");
  assert.deepEqual(p.args.slice(0, 1), ["-p"]);
  assert.ok(p.profile!.startsWith("(version 1)\n(deny default)"));
  assert.ok(!p.profile!.includes("(allow network*)"));
  const last = p.profile!.split("\n").at(-1)!;
  assert.ok(last.startsWith("(deny file-read* file-write*") && last.includes('"/home/u/.ssh"') && last.includes('"/home/u/.kesherai"'));
  assert.ok(plan({ platform: "darwin", tool: mac, policy: { ...policy, network: true } }).profile!.includes("(allow network*)"));
});

test("sandbox-exec: a quote in a folder name cannot break the profile", () => {
  const p = plan({ platform: "darwin", tool: mac, policy: { ...policy, writeDirs: ['/data/a"b)(allow default'] } });
  assert.ok(p.profile!.includes('"/data/a\\"b)(allow default"'));
});

test("no sandbox: off, Windows, no tool - each with its reason and the plain command", () => {
  assert.equal(plan({ enabled: false }).reason, "off");
  const w = plan({ platform: "win32" });
  assert.deepEqual([w.kind, w.reason, w.command, w.args], ["none", "unsupported-os", "node", ["s.js"]]);
  assert.equal(plan({ tool: undefined }).reason, "no-tool");
  assert.equal(plan({ tool: mac }).reason, "no-tool");
});

test("Windows plugin server: never claims a sandbox, whatever tool or policy it gets, and keeps the plain command", () => {
  for (const tool of [bwrap, mac, undefined]) {
    const w = plan({ platform: "win32", tool, policy: { ...policy, network: true } });
    assert.deepEqual([w.kind, w.reason, w.command, w.args, w.refused, w.profile], ["none", "unsupported-os", "node", ["s.js"], [], undefined]);
  }
  // Off wins over the OS: the reason stays "off" so the settings view says why.
  assert.equal(plan({ platform: "win32", enabled: false }).reason, "off");
});

test("a command that starts with a dash is refused", () => {
  assert.throws(() => plan({ command: "--unshare-net" }), SandboxError);
});

test("SandboxRuntime: status and plan with fakes", async () => {
  let on = true;
  const mk = (probe: boolean, found = true) => new SandboxRuntime({ enabled: () => on, env, platform: "linux", find: () => (found ? "/usr/bin/bwrap" : undefined), probe: async () => probe });
  assert.deepEqual(await mk(true).status(), { enabled: true, platform: "linux", tool: "bwrap", active: true });
  assert.equal((await mk(false).status()).reason, "no-tool");
  assert.equal((await mk(true, false).status()).active, false);
  const rt = mk(true);
  assert.equal((await rt.plan("node", [], policy)).kind, "bwrap");
  on = false;
  assert.equal((await rt.status()).reason, "off");
  assert.equal((await new SandboxRuntime({ enabled: () => true, env, platform: "win32" }).status()).reason, "unsupported-os");
});
