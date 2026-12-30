import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { graphName, loadMaterialDoc, MATERIAL_GRAPH_NOTE, materialGraphTool, type MaterialDocApi } from "./material-graph-tool.js";
import { uefnProjects, uefnTools, VERSE_NOTE } from "./uefn-tools.js";

const slash = (path: string) => path.replaceAll("\\", "/");
const root = "home/Documents/Fortnite Projects";
const content = (name: string) => `${root}/${name}/Plugins/${name}/Content`;
const graph = { version: 1, name: "Rock", nodes: [{ id: "out" }, { id: "color" }], links: [{}] };
const changed = { ...graph, nodes: [...graph.nodes, { id: "r" }] };
const issues = { ok: false, issues: [{ en: "בעיה" }], unsupported: [{ id: "r", cls: "Float", en: "unsupported" }] };
const ops = [{ op: "add", cls: "Float", id: "r", x: 0, y: 200, props: { value: 0.9 } }, { op: "connect", from: "r", to: "out", in: "Roughness" }];

type Entry = { name: string; directory?: true };
type Scenario = {
  files?: Record<string, string>;
  dirs?: Record<string, Entry[]>;
  real?: Record<string, string>;
  project?: string;
  starter?: unknown;
  applied?: unknown;
  validate?: unknown;
  unity?: unknown;
  unreal?: unknown;
  loadError?: string;
  expandedOps?: number;
  realRoot?: boolean;
  home?: string;
};

const cwd = process.platform === "win32" ? "Q:\\sandbox" : "/sandbox";
const project = join(cwd, "Game");
const virtualPath = (path: string) => {
  const value = slash(path);
  const base = slash(cwd);
  if (value === base.slice(0, -"sandbox".length)) return "/";
  return value.startsWith(`${base}/`) ? value.slice(base.length + 1) : value;
};

async function fake<T>(scenario: Scenario, run: (api: MaterialDocApi, trace: unknown[]) => Promise<T>) {
  const trace: unknown[] = [];
  const files = { ...scenario.files };
  const record = (op: string, path: string, ...rest: unknown[]) => {
    const key = virtualPath(path);
    trace.push([op, key, ...rest]);
    return key;
  };
  const { mkdir, writeFile, open, rename, stat, readFile, realpath, readdir } = fsp;
  const { existsSync } = fs;
  const fakeApi = {
    starterDoc(...args: unknown[]) { trace.push(["starter", ...args]); return scenario.starter ?? graph; },
    applyMaterialOps(doc: unknown, list: unknown[]) {
      trace.push(["apply", doc, ...(scenario.expandedOps ? [list.length, list[0], list.at(-1)] : [list])]);
      return scenario.applied ?? { doc: changed, results: list.map(() => ({ ok: true })) };
    },
    validateMaterialDoc(...args: unknown[]) { trace.push(["validate", ...args]); return scenario.validate ?? { ok: true, issues: [] }; },
    exportShaderGraph(...args: unknown[]) { trace.push(["unity", ...args]); return scenario.unity ?? { ok: true, text: "shader שלום" }; },
    unrealMaterialCommand(...args: unknown[]) { trace.push(["unreal", ...args]); return scenario.unreal ?? { ok: true, args: { name: "שלום" }, command: "material" }; },
  };
  const pending = new Map<string, string>();
  const patches = {
    mkdir: async (path: string, options: unknown) => { record("mkdir", path, options); },
    writeFile: async (path: string, value: string, ...options: unknown[]) => { files[record("write", path, value, ...options)] = value; },
    // The tool saves safely (temporary file, flush, rename); the trace keeps it as the one write the Rust host does.
    stat: async () => { throw new Error("missing"); },
    open: async (path: string) => ({ writeFile: async (value: string) => { pending.set(path, value); }, sync: async () => {}, close: async () => {} }),
    rename: async (from: string, to: string) => { const value = pending.get(from)!; files[record("write", to, value, "utf8")] = value; },
    readFile: async (path: string, encoding: string) => {
      const key = record("read", path, encoding);
      if (!Object.hasOwn(files, key)) throw new Error("missing");
      return files[key];
    },
    realpath: async (path: string) => {
      const key = record("realpath", path);
      return join(cwd, scenario.real?.[key] ?? key);
    },
    readdir: async (path: string, options?: unknown) => {
      const key = record(options ? "entries" : "names", path);
      const entries = scenario.dirs?.[key];
      if (!entries) throw new Error("missing");
      return options ? entries.map((e) => ({ name: e.name, isDirectory: () => Boolean(e.directory) })) : entries.map((e) => e.name);
    },
  };
  Object.assign(fsp, patches);
  fs.existsSync = (path) => Object.hasOwn(scenario.dirs ?? {}, record("exists", String(path)));
  syncBuiltinESMExports();
  try {
    return { result: await run(fakeApi as MaterialDocApi, trace), trace };
  } finally {
    Object.assign(fsp, { mkdir, writeFile, open, rename, stat, readFile, realpath, readdir });
    fs.existsSync = existsSync;
    syncBuiltinESMExports();
  }
}

async function result(run: () => Promise<unknown>) {
  try { return await run(); }
  catch (error) { return { error: (error as Error).message }; }
}

const projectDirs = {
  [root]: [{ name: "Arena" }, { name: "Skipped" }, { name: "עולם" }],
  [content("Arena")]: [{ name: "game", directory: true }, { name: "skip.VERSE" }, { name: "readme.txt" }, { name: "root.verse" }],
  [`${content("Arena")}/game`]: [{ name: "my_device.verse" }],
  [content("עולם")]: [],
} satisfies NonNullable<Scenario["dirs"]>;

const depthDirs: NonNullable<Scenario["dirs"]> = { [root]: [{ name: "Arena" }] };
for (let depth = 0; depth <= 7; depth++) {
  depthDirs[`${content("Arena")}${"/deep".repeat(depth)}`] = [{ name: `level${depth}.verse` }, { name: "deep", directory: true }];
}

test("material graph and UEFN identity", async () => {
  const cases: unknown[] = [{ kind: "notes", expected: [MATERIAL_GRAPH_NOTE, VERSE_NOTE] }];
  for (const input of [undefined, null, "", "../../evil name", "Rock_01-b", "NUL", "com1", "Console", "LPT0", "COM10", "שלום-X", "שלום", "x".repeat(83), ["a", null, 3], { name: "x" }, false, 42]) {
    cases.push({ kind: "name", input, expected: graphName(input) });
  }

  const modulePath = "plugins/model-editor/ui/material-doc.js";
  const api = await loadMaterialDoc(join(import.meta.dirname, "../../..", modulePath));
  const methods = ["starterDoc", "applyMaterialOps", "validateMaterialDoc", "exportShaderGraph", "unrealMaterialCommand"] as const;
  cases.push({ kind: "load", input: modulePath, expected: methods.map((method) => typeof api[method]) });
  await assert.rejects(loadMaterialDoc(join(import.meta.dirname, "../../..", "plugins/missing #שלום%.js")), { code: "ERR_MODULE_NOT_FOUND" });
  const urlFile = "plugins/missing #שלום%.js";
  cases.push({ kind: "loadError", input: urlFile, expected: { error: "ERR_MODULE_NOT_FOUND" }, fileUrl: pathToFileURL(join(cwd, urlFile)).href.replace(pathToFileURL(cwd).href, "file:///<cwd>") });

  const materialCases: [string, Record<string, unknown>, Scenario][] = [
    ["add and connect", { name: "Rock", ops }, {}],
    ["continue with failed op", { name: "Rock", ops: [{ op: "add", cls: "Nope" }] }, { files: { "graphs/Rock.material-graph.json": JSON.stringify(changed) }, applied: { doc: changed, results: [{ ok: false, op: "add", error: 'Unknown node "Nope"' }] } }],
    ["reset", { name: "Rock", reset: true }, { files: { "graphs/Rock.material-graph.json": JSON.stringify(changed) } }],
    ["Unity", { name: "../Escape", export: "unity" }, { project: "Game" }],
    ["Unreal", { name: "Escape", export: "unreal" }, {}],
    ["Unity without a project", { name: "X", export: "unity" }, { unity: issues }],
    ["Unity lexical refusal", { name: "X", export: "unity" }, { project: "/", realRoot: true }],
    ["Unity link refusal", { name: "NUL", export: "unity" }, { project: "Game", real: { "Game/Assets/KesherAI/Shaders": "elsewhere/Shaders" } }],
    ["Unity failures", { name: "A b", export: "unity" }, { project: "Game", unity: issues }],
    ["Unreal failures", { name: "שלום", export: "unreal" }, { unreal: issues, validate: issues }],
    ["Unreal absent command and truncated args", { name: "Long", export: "unreal" }, { unreal: { ok: true, args: "א".repeat(6001) } }],
    ["wrong types", { name: ["May", 7], reset: "true", ops: "add", export: true }, {}],
    ["empty input and null save", {}, { files: { "graphs/Material.material-graph.json": "null" } }],
    ["empty save", { name: "Rock" }, { files: { "graphs/Rock.material-graph.json": "" } }],
    ["old save with index keys and repeated members", { name: "Rock" }, { files: { "graphs/Rock.material-graph.json": '{"name":"old","4":4.0,"nodes":[],"2":2,"links":[],"name":"Rock","version":1e0}' } }],
    ["wrong type save", { name: "Rock" }, { files: { "graphs/Rock.material-graph.json": "[]" } }],
    ["lazy load error", {}, { loadError: "missing module" }],
    ["operation cap", { name: "Rock" }, { expandedOps: 205 }],
    ["failed operation display cap", { name: "Rock", ops: [{}] }, { applied: { doc: graph, results: Array.from({ length: 10 }, (_, index) => ({ ok: false, op: index, error: "בעיה" })) } }],
  ];
  for (const [label, input, scenario] of materialCases) {
    const expected = await fake(scenario, async (plugin, trace) => {
      const tool = materialGraphTool({
        dir: "graphs",
        load: async () => {
          trace.push(["load"]);
          if (scenario.loadError) throw new Error(scenario.loadError);
          return plugin;
        },
        unityProject: () => {
          trace.push(["project"]);
          if (scenario.realRoot) return join(cwd, "..");
          return scenario.project === "Game" ? project : undefined;
        },
      });
      const actual = scenario.expandedOps ? { ...input, ops: Array.from({ length: scenario.expandedOps }, (_, index) => ({ index })) } : input;
      return { risk: tool.risk, spec: tool.spec, preview: await tool.preview!(actual), run: await result(() => tool.run(actual, {} as never)) };
    });
    cases.push({ kind: "material", label, input, scenario, expected });
  }

  const discovery: Scenario[] = [{}, { dirs: projectDirs }, { home: "בית", dirs: { "בית/Documents/Fortnite Projects": [{ name: "עולם" }], "בית/Documents/Fortnite Projects/עולם/Plugins/עולם/Content": [] } }];
  for (const scenario of discovery) {
    const expected = await fake(scenario, async () => (await uefnProjects(scenario.home ?? "home")).map((p) => ({ name: p.name, path: slash(p.path), content: slash(p.content) })));
    cases.push({ kind: "projects", scenario, expected });
  }

  const verseCases: [string, number, Record<string, unknown>, Scenario][] = [
    ["no projects", 0, {}, {}],
    ["list projects and files", 0, {}, { dirs: projectDirs }],
    ["directory depth cap", 0, {}, { dirs: depthDirs }],
    ["file cap stops recursion", 0, {}, { dirs: { [root]: [{ name: "Arena" }], [content("Arena")]: [
      ...Array.from({ length: 201 }, (_, index) => ({ name: `v${index}.verse` })), { name: "deep", directory: true }, { name: "last.verse" },
    ], [`${content("Arena")}/deep`]: [{ name: "skipped.verse" }] } }],
    ["write to a case-insensitive project", 1, { project: "arena", file: "game/my_device.verse", action: "write", text: "my_device := class(creative_device):\n" }, { dirs: projectDirs }],
    ["read capped Hebrew text", 1, { project: "עולם", file: "./שלום.VERSE", action: "read" }, { dirs: projectDirs, files: { [`${content("עולם")}/שלום.VERSE`]: "א".repeat(20_001) } }],
    ["missing file", 1, { project: "Arena", file: "a.verse", action: "read" }, { dirs: projectDirs }],
    ["parent traversal", 1, { project: "Arena", file: "../../x.verse", action: "write" }, { dirs: projectDirs }],
    ["double dot name", 1, { project: "Arena", file: "..x.verse", action: "read" }, { dirs: projectDirs }],
    ["wrong extension", 1, { project: "Arena", file: "a.txt", action: "write" }, { dirs: projectDirs }],
    ["extension lookalikes", 1, { project: "Arena", file: "a.verſe", action: "write" }, { dirs: projectDirs }],
    ["unknown project", 1, { project: "Nope", file: "a.verse", action: "read" }, { dirs: projectDirs }],
    ["wrong types and default write", 1, { project: ["Arena"], file: "/game/../x.VERSE", action: false, text: { a: 1 } }, { dirs: projectDirs }],
    ["empty input", 1, {}, { dirs: projectDirs }],
    ["write preview limit", 1, { project: "Nope", file: "שלום.verse", action: "write", text: "א".repeat(3001) }, { dirs: projectDirs }],
  ];
  for (const [label, index, input, scenario] of verseCases) {
    const expected = await fake(scenario, async () => {
      const tool = uefnTools("home")[index]!;
      const run = await result(() => tool.run(input, {} as never));
      if (index === 0 && run && typeof run === "object" && "output" in run && typeof run.output === "string" && run.output.includes("Arena:")) run.output = slash(run.output);
      return { risk: tool.risk, spec: tool.spec, preview: await tool.preview?.(input), run };
    });
    cases.push({ kind: "uefn", label, index, input, scenario, expected });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("material_graph_tool", cases);
  assert.deepEqual(readGolden("material_graph_tool").map((item) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
});
