/**
 * Identity cases for the Rust port `kesher-core/src/plugin_sandbox_tool.rs`. `KESHER_GOLDEN_WRITE=1` writes the
 * fixture. Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginSandboxText, pluginSandboxTools } from "./plugin-sandbox-tool.js";
import { checkDirs, forbiddenPaths, planSandbox, SandboxError } from "./sandbox-plan.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** A call with loose types: the cases hold wrong ones on purpose. */
const loose = <T>(f: T) => f as unknown as (...a: unknown[]) => unknown;

const env = { home: "/h/u", dataRoot: "/h/u/.kesherai" };
const plugins = "/h/u/.kesherai/claude-plugins";
const bwrap = { kind: "bwrap", path: "/usr/bin/bwrap" };
const mac = { kind: "sandbox-exec", path: "/usr/bin/sandbox-exec" };
const policy = { readDirs: [`${plugins}/plugins/p`], writeDirs: [`${plugins}/data/p`], network: false, trusted: [plugins] };

const plug = (name: unknown, state: unknown, network: unknown = false) => ({ name, sandbox: { state, network } });
const ext = (displayName: unknown, state: unknown, network: unknown = false) => ({ displayName, sandbox: { state, network } });
const win = { enabled: true, platform: "win32", active: false, reason: "unsupported-os" };
const linux = { enabled: true, platform: "linux", tool: "bwrap", active: true };

type Case = { fn: string; in: unknown; out: unknown };

async function cases(): Promise<Case[]> {
  const out: Case[] = [];

  const texts: { status?: unknown; plugins: unknown[]; extensions?: unknown[] }[] = [
    { status: win, plugins: [plug("a", "unsupported-os"), plug("b", "none")] },
    { status: linux, plugins: [plug("c", "on", true)] },
    { status: linux, plugins: [], extensions: [ext("Files", "on")] },
    { plugins: [] },
    { status: null, plugins: [plug("תוסף בדיקה", "off", true)], extensions: [ext("קבצים", "no-tool"), ext("x", "none")] },
    { status: 0, plugins: [plug("a", "none")] },
    { status: "", plugins: [] },
    { status: {}, plugins: [{ sandbox: {} }], extensions: [{ sandbox: {} }] },
    { status: { active: "yes" }, plugins: [plug(5, 1, "no"), plug(null, true, 0), plug(["a", null, "b"], {}, "")] },
    { status: { active: 0, reason: null }, plugins: [plug({}, "on", 1)], extensions: [ext(1.5, null, [])] },
  ];
  for (const t of texts) out.push({ fn: "text", in: t, out: loose(pluginSandboxText)(t.status, t.plugins, t.extensions) });

  const [tool] = pluginSandboxTools({ plugins: async () => [], status: async () => undefined });
  out.push({ fn: "tool", in: null, out: [{ risk: tool!.risk, spec: tool!.spec }] });

  const runs: { now: number; status: unknown; plugins: unknown; extensions?: unknown }[] = [
    { now: 7, status: null, plugins: [] },
    { now: 0, status: "fail", plugins: "fail", extensions: "fail" },
    { now: 1800000000000, status: linux, plugins: [plug("שלום", "on")], extensions: [ext("Files", "on", true)] },
    { now: 1.5, status: win, plugins: "fail", extensions: [ext("e", "unsupported-os")] },
  ];
  for (const r of runs) {
    const get = (v: unknown) => async () => {
      if (v === "fail") throw new Error("made up");
      return (v ?? undefined) as never;
    };
    const [t] = pluginSandboxTools({ plugins: get(r.plugins), status: get(r.status), now: () => r.now, ...(r.extensions === undefined ? {} : { extensions: get(r.extensions) }) });
    out.push({ fn: "run", in: r, out: await t!.run({}, {} as never) });
  }

  const envs = [
    env,
    { home: "/h/u/", dataRoot: "/srv//data/./x/../", extraForbidden: ["/opt/סודי/", "/h/u/.ssh"] },
    { home: "/", dataRoot: "/d" },
    { home: "", dataRoot: "" },
    { home: "../rel/./h", dataRoot: "..", extraForbidden: ["a/../..", "./", "//x//"] },
  ];
  for (const e of envs) out.push({ fn: "forbidden", in: e, out: forbiddenPaths(e) });

  const checks: { dirs: unknown[]; env: object; trusted?: string[] }[] = [
    { dirs: ["/h/u/.ssh", "/h/u/.ssh/keys", "/h/u", "/", "rel/x", "/h/u/proj", "/h/u/.kesherai/other"], env },
    { dirs: [`${plugins}/plugins/p`, "/h/u/.kesherai/secrets", "/h/u/.ssh"], env, trusted: [`${plugins}/`, "/h/u/.ssh"] },
    { dirs: [], env },
    { dirs: ["", null, true, 5, 1.5, ["a", null, 2], {}, "a\tb", "/a\nb", "/a\u007fb", `/${"a".repeat(3)}`, "x".repeat(250), "א".repeat(250)], env },
    { dirs: ["/פרויקט/שלום", "/פרויקט/שלום/", "/פרויקט//./שלום", "/a/b/../c", "/a/..", "/..", "/h/u/.sshx", "/h/u/.ssh/../proj", "/h/u/proj/../.aws"], env },
    { dirs: ["/h/u/.kesherai", "/h/u/.kesherai/x"], env, trusted: ["/h/u/.kesherai"] },
    { dirs: ["/x", "/"], env: { home: "/", dataRoot: "/d" } },
    { dirs: ["/opt/private", "/opt"], env: { ...env, extraForbidden: ["/opt/private"] } },
  ];
  for (const c of checks) out.push({ fn: "check", in: c, out: loose(checkDirs)(c.dirs, c.env, c.trusted) });

  const base = { platform: "linux", tool: bwrap, enabled: true, policy, env, command: "node", args: ["s.js"] };
  const mbase = { ...base, platform: "darwin", tool: mac };
  const plans: object[] = [
    base,
    { ...base, policy: { ...policy, network: true } },
    { ...base, policy: { ...policy, readDirs: [...policy.readDirs, "/h/u/.ssh", "/h/u"], cwd: "/h/u/.claude" } },
    { ...base, policy: { readDirs: ["/p", "/p/", "/both"], writeDirs: ["/both", 3], network: "true", cwd: "/start/" }, args: [] },
    { ...base, policy: { readDirs: [], writeDirs: [], network: 1, cwd: "" }, command: "פקודה", args: ["--x", "שלום עולם"] },
    { ...base, policy: { readDirs: [], writeDirs: [], network: false, cwd: 5 } },
    { ...base, policy: { readDirs: [], writeDirs: [], network: false, cwd: "rel" } },
    mbase,
    { ...mbase, policy: { ...policy, network: true, cwd: "/var/x" } },
    { ...mbase, policy: { ...policy, writeDirs: ['/data/a"b)(allow default', "/tmp/w", "/etc/x", "/private/etc", "/back\\slash"] } },
    { ...mbase, env: { home: "/", dataRoot: "/var/d" } },
    { ...base, enabled: false },
    { ...base, enabled: false, command: "-x" },
    { ...base, platform: "win32" },
    { ...base, platform: "freebsd" },
    { ...base, platform: "" },
    { ...base, tool: undefined },
    { ...base, tool: mac },
    { ...mbase, tool: bwrap },
    { ...base, command: "--unshare-net" },
    { ...base, command: "" },
    { ...base, command: "a\0b" },
  ];
  for (const p of plans) {
    let result: unknown;
    try {
      result = loose(planSandbox)(p);
    } catch (e) {
      if (!(e instanceof SandboxError)) throw e;
      result = { error: e.message };
    }
    out.push({ fn: "plan", in: p, out: result });
  }
  return out;
}

test("plugin-sandbox-tool identity cases", async () => {
  const all = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("plugin_sandbox_tool", all);
  assert.deepEqual(
    readGolden("plugin_sandbox_tool").map((c) => JSON.stringify(c)),
    all.map((c) => JSON.stringify(c)),
  );
});
