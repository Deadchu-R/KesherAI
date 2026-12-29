/** The cases the Rust port of claude-plugin-store.ts (part 1) must answer the same way. Made-up data; git is faked. */
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock, test } from "node:test";
import { gitAddress, isCloneUrl, parseMarketplace, parseMarketplaceSource, PluginError, runGit } from "./claude-plugin-store.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ADDRESSES = [
  "", " ", "acme/tools", "  acme/tools.git  ", "acme/tools.git.git", "a.b_c-d/e.f", "../..", "acme/", "/tools", "a/b/c",
  "https://example.test/a/b.git", "https://example.test", "HTTPS://Example.test:443/a?b=1#c", "https://example.test:8443/a",
  "https://[::1]/a", " https://example.test/a ", "https://example.test/שלום", "http://x.test/a", "file:///etc", "ext::sh -c id",
  "-oProxyCommand=x", "git@github.com:a/b.git", "https://u:p@x.test/a", "https://u@x.test/a", "a b", "https://x.test/a b",
  "https://x.test/a\n", "https://", "https://x.test:99999/a", "ssh://x.test/a", "שלום", "משתמש/כלי", "not an address",
];

const SOURCES: Array<[unknown, string?]> = [
  ["./plugins/a"], ["./"], ["./../out"], ["./a/..\\b"], ["a"], ["a", "./plugins"], ["a", "plugins//"], ["a", "/"], ["a", ".hidden"], ["a", ""],
  ["", "./plugins"], ["/abs", "./plugins"], ["\\abs", "./plugins"], ["C:x", "./plugins"], ["../a", "./plugins"], ["תוספים/כלי", "./שלום"], ["./שלום"],
  [null], [undefined], [0], [7], [true], [false], [[]], [{}], [["x"]],
  [{ source: "npm", package: "x" }], [{ source: "pip" }], [{ source: "svn" }], [{ source: "x".repeat(40) }], [{ source: "מקור" }], [{ source: "" }],
  [{ source: "github", repo: "acme/remote", ref: "v1", sha: "0123456789abcdef" }], [{ source: "github", url: "https://x.test/a" }],
  [{ source: "github", repo: 5 }], [{ source: "github", repo: "https://git.test/x.git" }], [{ source: "url", url: "https://git.test/x.git" }],
  [{ url: "acme/tools" }], [{ source: 3, url: "acme/tools" }], [{ source: "git", url: "http://git.test/x" }], [{ source: "url", url: "file:///x" }],
  [{ source: "git-subdir", url: "acme/mono", path: "tools/x", ref: "main" }], [{ source: "git-subdir", url: "acme/mono", path: "" }],
  [{ source: "git-subdir", url: "acme/mono", path: "/x" }], [{ source: "git-subdir", url: "acme/mono", path: "d:\\x" }],
  [{ source: "git-subdir", url: "acme/mono", path: "a/../b" }], [{ source: "git-subdir", url: "acme/mono", path: 4, ref: 4, sha: 4 }],
  [{ url: "acme/x", ref: "r".repeat(150), sha: "ABCDEF0", path: "תיקייה" }], [{ url: "acme/x", ref: "", sha: "abc123" }],
  [{ url: "acme/x", sha: "a".repeat(64) }], [{ url: "acme/x", sha: "a".repeat(65) }], [{ url: "acme/x", sha: "g".repeat(10) }],
];

const HE = "תיאור ";
const many = (n: number, source: string) => Array.from({ length: n }, (_, i) => ({ name: `p${i}`, source }));
const MARKETS: unknown[] = [
  null, 5, "x", [], {}, { name: "x" }, { plugins: [] }, { name: 5, plugins: [] }, { name: "   ", plugins: [] }, { name: "x", plugins: {} },
  { name: "x", plugins: [] }, { name: "שלום", plugins: [] }, { name: "  My  שלום Market!! ", plugins: [] }, { name: "K".repeat(80), plugins: [] },
  { name: "m", owner: "Acme", plugins: [] }, { name: "m", owner: { name: "" }, plugins: [] }, { name: "m", owner: { name: HE.repeat(30) }, plugins: [] },
  { name: "m", owner: { name: 3 }, metadata: { pluginRoot: 3 }, plugins: [null, 5, "x", [], {}, { name: "" }, { name: 2, source: "./a" }] },
  { name: "m", metadata: { pluginRoot: "  ./plugins/  " }, plugins: [{ name: "Bare Name", source: "bare" }, { name: "none" }, { name: "npm", source: { source: "npm" } }] },
  { name: "m", metadata: { pluginRoot: "   " }, plugins: [{ name: "bare", source: "bare" }] },
  { name: "m", metadata: [], plugins: [{ name: "a", source: "./a", description: HE.repeat(80), version: "9".repeat(50), category: HE.repeat(10) }] },
  { name: "m", plugins: [{ name: "a", source: "./a", description: 1, version: "", category: null }] },
  {
    name: "m",
    plugins: [{
      name: "inline", source: "./a", strict: false, homepage: "https://example.test", hooks: { PreToolUse: [] }, description: "d",
      commands: ["./c.md"], mcpServers: { api: { command: "run", args: [1.5, 2] } }, author: { name: "שלום" }, agents: null, extra: 1,
      userConfig: { b: 1, a: 2, "10": 3, "2": 4 }, settings: { x: 1 },
    }],
  },
  {
    name: "m",
    plugins: [{
      name: "deps", source: "./a",
      dependencies: ["b", "b@other", " C d@My Market ", "--e--@", "@m", "שלום", 5, null, ["x"], {}, { name: 4 }, { name: "f", version: "  ^1.2.0 " }, { name: "g@m@n", version: 2 }, { name: "h", version: "v".repeat(60) }],
    }, { name: "lots", source: "./a", dependencies: Array.from({ length: 45 }, (_, i) => `d${i}`) }, { name: "late", source: "./a", dependencies: [...Array.from({ length: 40 }, () => "same"), "never"] }, { name: "notlist", source: "./a", dependencies: "b" }],
  },
  { name: "m", plugins: many(105, "nope") },
  { name: "m", plugins: many(505, "./a").map((p, i) => (i < 497 ? {} : p)) },
];

/** An entry whose own definition is `length` UTF-16 units of JSON: kept up to 200 KB (built here, not kept in the file). */
const bigEntry = (length: number, fill: string) => ({ name: "m", plugins: [{ name: "big", source: "./a", skills: fill.repeat(length - '{"skills":""}'.length) }] });

type Outcome = { error?: string; stderr?: string; out?: string };
const GIT: Array<{ args: string[]; cwd?: string; outcome: Outcome }> = [
  { args: ["rev-parse", "HEAD"], cwd: "made-up/dir", outcome: { out: "abc1234\n" } },
  { args: [], outcome: { out: "" } },
  { args: ["clone", "--", "https://example.test/a.git", "שלום"], outcome: { error: "spawn git ENOENT", stderr: "" } },
  { args: ["fetch"], outcome: { error: "Command failed: git fetch", stderr: "one\ntwo\nfatal: שלום\n" } },
  { args: ["fetch"], outcome: { error: "  Command failed: git fetch\r\nlast  ", stderr: "" } },
  { args: ["fetch"], outcome: { error: "x", stderr: "   \n " } },
  { args: ["fetch"], outcome: { error: "x", stderr: `a\n\n${"ש".repeat(400)}` } },
];

/** Runs `runGit` over a fake `execFile`: what it asked for and what it answered. */
async function gitCase(c: (typeof GIT)[number]): Promise<unknown> {
  let call: unknown;
  const fake = (program: string, args: string[], o: { cwd?: string; timeout: number; maxBuffer: number; env: Record<string, string>; windowsHide: boolean }, done: (e: Error | null, out: string, err: string) => void) => {
    call = { program, args, cwd: o.cwd, timeout: o.timeout, maxBuffer: o.maxBuffer, prompt: o.env.GIT_TERMINAL_PROMPT, windowsHide: o.windowsHide };
    done(c.outcome.error === undefined ? null : new Error(c.outcome.error), c.outcome.out ?? "", c.outcome.stderr ?? "");
  };
  const mocked = mock.method(childProcess, "execFile", fake as unknown as typeof childProcess.execFile);
  syncBuiltinESMExports();
  try {
    const out = await runGit(c.args, c.cwd).then((ok) => ({ ok }), (e: unknown) => ({ error: (e as Error).message, plugin: e instanceof PluginError }));
    return { fn: "runGit", in: c, call, out };
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

function market(json: unknown): unknown {
  try {
    return parseMarketplace(json);
  } catch (e) {
    assert.ok(e instanceof PluginError);
    return { error: e.message };
  }
}

test("claude_plugin_store golden cases", async () => {
  const cases: unknown[] = [];
  for (const a of ADDRESSES) cases.push({ fn: "gitAddress", in: a, out: gitAddress(a) ?? null }, { fn: "isCloneUrl", in: a, out: isCloneUrl(a) });
  for (const [src, pluginRoot] of SOURCES) cases.push({ fn: "parseMarketplaceSource", in: { src, pluginRoot }, out: parseMarketplaceSource(src, pluginRoot) });
  for (const json of MARKETS) cases.push({ fn: "parseMarketplace", in: json, out: market(json) });
  for (const [length, fill] of [[204_800, "a"], [204_801, "a"], [204_800, "ש"], [204_801, "ש"]] as const) {
    cases.push({ fn: "bigInline", in: { length, fill }, out: parseMarketplace(bigEntry(length, fill)).plugins[0]!.inline !== undefined });
  }
  for (const c of GIT) cases.push(await gitCase(c));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("claude_plugin_store", cases);
  assert.deepEqual(readGolden("claude_plugin_store").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
