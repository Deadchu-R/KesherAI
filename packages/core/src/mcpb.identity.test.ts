/**
 * The cases of `apps/kesherd/crates/kesher-core/tests/mcpb.rs`: the TypeScript's answers, which the Rust port must give
 * byte for byte. `KESHER_GOLDEN_WRITE=1` writes the fixture again. Made-up data only.
 */
import assert from "node:assert/strict";
import { sep } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { checkUserConfig, defaultPaths, McpbError, parseManifest, parseUserConfig } from "./mcpb.js";

const good: Record<string, unknown> = {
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
      args: ["${__dirname}/server/index.js", "${user_config.mode}", 7],
      env: { API_KEY: "${user_config.api_key}", N: 1, HOME_DIR: "${HOME}" },
      platform_overrides: { linux: {}, win32: { command: "node.exe", env: { WIN: "1" } }, darwin: { command: " ", args: [], env: [] } },
    },
  },
  tools: [{ name: "do_it", description: "Does it" }, { name: " " }, "x", null, { name: "bare" }],
  user_config: {
    api_key: { type: "string", title: "API key", sensitive: true, required: true },
    mode: { type: "string", title: "Mode", default: "fast" },
    dirs: { type: "directory", title: "Folders", multiple: true },
    limit: { type: "number", title: "Limit", min: 1, max: 10 },
  },
  compatibility: { platforms: ["darwin", "win32", "linux"], runtimes: { node: ">=18", bad: 3 } },
};

const withKeys = (over: Record<string, unknown>) => JSON.stringify({ ...good, ...over });
const server = (over: Record<string, unknown>) => withKeys({ server: { type: "node", entry_point: "a.js", ...over } });

const manifests: Array<[string, string]> = [
  [withKeys({}), "linux"],
  [withKeys({}), "freebsd"],
  [withKeys({ manifest_version: undefined, dxt_version: "0.1" }), "linux"],
  [withKeys({ manifest_version: 2, dxt_version: undefined }), "linux"],
  ["", "linux"],
  ["{nope", "linux"],
  ["[]", "linux"],
  ["null", "linux"],
  ["\ufeff{}", "linux"],
  ["{}", "linux"],
  [withKeys({ name: "   " }), "linux"],
  [withKeys({ name: 5 }), "linux"],
  [withKeys({ version: "" }), "linux"],
  [withKeys({ description: null }), "linux"],
  [withKeys({ server: "node" }), "linux"],
  [server({ type: "ruby" }), "linux"],
  [server({ entry_point: "" }), "linux"],
  [server({ entry_point: "../x.js" }), "linux"],
  [server({ entry_point: "/x.js" }), "linux"],
  [server({ entry_point: "c:x.js" }), "linux"],
  [server({ entry_point: "a\\b.js" }), "linux"],
  [server({ entry_point: "a./b.js" }), "linux"],
  [server({ entry_point: "  dir/a.js/  " }), "linux"],
  [server({}), "linux"],
  [server({ type: "python" }), "linux"],
  [server({ type: "binary", entry_point: "bin/כלי" }), "linux"],
  [server({ mcp_config: {} }), "linux"],
  [server({ mcp_config: { command: " run ", args: "x", env: "y", platform_overrides: [] } }), "linux"],
  [withKeys({ name: `  ${"ש".repeat(130)}  `, display_name: "כלי לדוגמה", description: "עושה משהו.", author: { name: "מישהו" } }), "linux"],
  [withKeys({ display_name: 1, author: "Someone", tools: "none", compatibility: [] }), "linux"],
  [withKeys({ compatibility: { platforms: ["darwin", "darwin", "win32"] } }), "linux"],
  [withKeys({ compatibility: { platforms: ["amiga", 3], runtimes: [] } }), "linux"],
  [withKeys({ user_config: { k: { type: "color" } } }), "linux"],
  [withKeys({ user_config: { k: { type: "color" } }, compatibility: { platforms: ["darwin"] } }), "linux"],
  ['{"manifest_version":"1","name":"a","name":"b","version":"1","description":"d","server":{"type":"node","entry_point":"a.js","mcp_config":{"env":{"z":"1","2":"two","__proto__":"p"}}}}', "linux"],
];

const lists: unknown[] = [
  undefined,
  null,
  "text",
  [{ type: "string" }],
  {},
  { a: { type: "string" }, b: { type: "number", default: 3.5, min: -1, max: 1e21 }, c: { type: "boolean", default: false }, d: { type: "directory", default: ["${HOME}", "x"] }, e: { type: "file", default: [] } },
  { a: { type: "string", title: "  ", description: " ", required: "true", sensitive: 1, multiple: null, default: null, min: "1" } },
  { a: { type: "string", default: ["x", 1] } },
  { a: { type: "string", default: {} } },
  { "_a.b-c": { type: "string", title: "כותרת", description: "תיאור ".repeat(120) } },
  { ["a".repeat(64)]: { type: "string" } },
  { ["a".repeat(65)]: { type: "string" } },
  { "1a": { type: "string" } },
  { "a b": { type: "string" } },
  { "a\nb": { type: "string" } },
  { "ab\n": { type: "string" } },
  { שם: { type: "string" } },
  { "": { type: "string" } },
  { a: "string" },
  { a: [] },
  { a: {} },
  { a: { type: "String" } },
  { z: { type: "string" }, "5": { type: "string" } },
  JSON.parse('{"__proto__":{"type":"string"},"constructor":{"type":"string"}}'),
  Object.fromEntries(Array.from({ length: 55 }, (_, i) => [`k${i}`, { type: i < 50 ? "string" : "none" }])),
];

const settings = {
  s: { type: "string", required: true },
  d: { type: "string", default: "${HOME}/in" },
  n: { type: "number", min: 1, max: 10 },
  nd: { type: "number", default: 4 },
  b: { type: "boolean" },
  bd: { type: "boolean", default: true, required: true },
  l: { type: "directory", multiple: true, default: ["${HOME}/a", "b"], required: true },
  o: { type: "file" },
};
const givens: Array<Record<string, unknown>> = [
  {},
  { s: "", d: null, n: "", l: [] },
  { s: "שלום ${HOME}", d: "${HOME}/in", n: "3", nd: "0x10", b: "true", bd: false, l: ["${HOME}/a", "b"], o: "${HOME}" },
  { s: 12.5, d: "other ${HOME}", n: 99, nd: "abc", b: "yes", bd: 1, l: "one", o: true },
  { s: false, n: 0, nd: " 7 ", b: true, l: [1, null, true, ["x", "y"], {}], o: ["a", "b"] },
  { s: { a: 1 }, n: true, nd: [], l: ["b"], o: 1e21 },
  { s: "x".repeat(4100), n: 10, nd: "Infinity", l: Array.from({ length: 120 }, (_, i) => String(i)) },
  { s: [""], n: [5], nd: null, b: 0 },
];
const checks: Array<[unknown, Record<string, unknown>]> = [
  ...givens.map((g): [unknown, Record<string, unknown>] => [settings, g]),
  [{}, { a: 1 }],
  [{ constructor: { type: "string" }, toString: { type: "number", required: true }, valueOf: { type: "boolean" }, hasOwnProperty: { type: "string", multiple: true } }, {}],
  [{ constructor: { type: "string", default: "d" } }, { constructor: "mine" }],
];

const expand = (text: string) => text.replaceAll("${HOME}", "/made/up");
/** The fixture holds `/` on every system. */
const slashes = (path: string) => (sep === "\\" ? path.replaceAll("\\", "/") : path);

/** What a call gives, or the error it throws. */
function answer(run: () => unknown): unknown {
  try {
    return { ok: run() };
  } catch (error) {
    assert.ok(error instanceof McpbError);
    return { error: error.message, he: error.he };
  }
}

function cases(): unknown[] {
  const errors: Array<[string, string?]> = [["No such extension."], [""], ["No.", "אין תוסף כזה."]];
  return [
    ...errors.map(([message, he]) => {
      const e = new McpbError(message, he);
      return { fn: "error", message, he, out: { message: e.message, he: e.he } };
    }),
    ...manifests.map(([text, platform]) => ({ fn: "manifest", text, platform, out: answer(() => parseManifest(text, platform)) })),
    ...lists.map((list) => ({ fn: "userConfig", list, out: answer(() => parseUserConfig(list)) })),
    ...checks.map(([list, given]) => ({ fn: "check", list, given, out: checkUserConfig(parseUserConfig(list), given, expand) })),
    ...[{ type: "string", default: "${HOME}" }].map((d) => ({ fn: "check", list: { d }, given: {}, out: checkUserConfig(parseUserConfig({ d }), {}) , plain: true })),
    ...["/made/up", "/made/up/", "", "/made/דוגמה", "made up"].map((home) => {
      const p = defaultPaths(home);
      return { fn: "paths", home, out: { home: p.home, desktop: slashes(p.desktop), documents: slashes(p.documents), downloads: slashes(p.downloads) } };
    }),
  ];
}

test("the .mcpb manifest and settings checks match the Rust fixture", () => {
  const now = cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("mcpb", now);
  assert.deepEqual(
    readGolden("mcpb").map((c) => JSON.stringify(c)),
    now.map((c) => JSON.stringify(c)),
  );
});
