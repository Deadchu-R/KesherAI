import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { strFromU8, unzipSync } from "fflate";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { BUILTIN_SKILLS, seedBuiltinSkills } from "./builtin-skills.js";
import { buildManifest, buildMcpb, findBridgeFile, mcpbFromDisk } from "./claude-extension.js";

const url = "http://127.0.0.1:7420/mcp";
const tools = [
  { name: "kesher_tasks", description: "Lists the task inbox." },
  { name: "kesher_task_action", description: "Run, queue, stop or assign a task. ".repeat(20) },
];
const options = { version: "0.6.499", url, tools };

function archive(bytes: Uint8Array) {
  const contents = unzipSync(bytes);
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    dosTime: header.getUint32(10, true),
    entries: Object.entries(contents).map(([name, data]) => ({
      name,
      data: name === "manifest.json" ? strFromU8(data) : Array.from(data),
    })),
  };
}

test("built-in skills and Claude extension golden cases", async (t) => {
  const cases: unknown[] = [];
  const add = (op: string, input: unknown, output: unknown) => cases.push({ op, in: input, out: output });
  add("catalog", null, BUILTIN_SKILLS);

  const dir = "skills";
  const state = new Map<string, string>();
  const calls: string[][] = [];
  const packaged = resolve("resources", "mcp-bridge.cjs");
  const repo = fileURLToPath(new URL("../../../apps/desktop/resources/mcp-bridge.cjs", import.meta.url));
  const label = (path: string) => path === packaged ? "packaged" : path === repo ? "repo" : path.replaceAll("\\", "/");
  const bridge = new Map<string, Buffer>();
  const resources = Object.getOwnPropertyDescriptor(process, "resourcesPath");
  const oldTz = process.env.TZ;
  const missing = () => Object.assign(new Error("missing file"), { code: "ENOENT" });
  t.mock.method(files, "readFile", async (path: string, encoding?: string) => {
    calls.push(["read", label(path)]);
    const value = encoding === "utf8" ? state.get(path) : bridge.get(path);
    if (value === undefined) throw missing();
    return value;
  });
  t.mock.method(files, "mkdir", async (path: string, settings: { recursive: boolean }) => {
    calls.push(["mkdir", label(path), String(settings.recursive)]);
  });
  t.mock.method(files, "writeFile", async (path: string, value: string) => {
    calls.push(["write", label(path)]);
    state.set(path, value);
  });
  t.mock.method(fs, "existsSync", (path: string) => {
    calls.push(["exists", label(path)]);
    return bridge.has(path) || (path === packaged && failRead);
  });
  let failRead = false;
  syncBuiltinESMExports();
  try {
    process.env.TZ = "UTC";
    const edited = "---\nname: vfx-specialist\ndescription: \"mine\"\n---\nטקסט שלי\n";
    const old = "<!-- kesher-builtin: materials-specialist v0 -->\nold";
    const seedCases = [
      [],
      BUILTIN_SKILLS.map((s) => [s.name, ""]),
      [["vfx-specialist", edited], ["materials-specialist", old], ["level-design-specialist", "<!-- kesher-builtin: other v01"]],
      [["materials-specialist", "<!-- kesher-builtin: עברית v0"], ["vfx-specialist", "prefix <!-- kesher-builtin: other-name v9suffix"]],
    ];
    for (const [index, initial] of seedCases.entries()) {
      if (index !== 1) {
        state.clear();
        for (const [name, value] of initial) state.set(join(dir, name!, "SKILL.md"), value!);
      }
      calls.length = 0;
      const written = await seedBuiltinSkills(dir);
      add("seed", { initial: index === 1 ? "previous" : initial }, {
        written,
        calls: calls.slice(),
        files: BUILTIN_SKILLS.map(({ name }) => [name, state.get(join(dir, name, "SKILL.md"))]),
      });
    }

    for (const input of [
      options,
      { version: "dev", url: "", tools: [] },
      { version: "١.2.3", url: "", tools: [] },
      { version: "1.2.3-suffix", url: "כתובת", tools: [{ name: "כלי", description: "א".repeat(239) + "🙂" }] },
    ]) {
      add("manifest", input, JSON.stringify(buildManifest(input), null, 2));
    }
    for (const data of ["// גשר\n", [0, 255, 128, 10], []]) {
      const bytes = typeof data === "string" ? data : Uint8Array.from(data);
      const first = buildMcpb({ ...options, bridge: bytes });
      assert.deepEqual(buildMcpb({ ...options, bridge: bytes }), first);
      add("archive", { ...options, bridge: data }, archive(first));
    }

    for (const input of [
      { resources: true, packaged: [1, 255], repo: [2] },
      { resources: true, packaged: null, repo: [2] },
      { resources: false, packaged: [1], repo: [2] },
      { resources: true, packaged: null, repo: null },
      { resources: true, packaged: null, repo: [2], failRead: true },
    ]) {
      Object.defineProperty(process, "resourcesPath", { configurable: true, value: input.resources ? resolve("resources") : "" });
      bridge.clear();
      if (input.packaged) bridge.set(packaged, Buffer.from(input.packaged));
      if (input.repo) bridge.set(repo, Buffer.from(input.repo));
      failRead = input.failRead ?? false;
      calls.length = 0;
      const found = findBridgeFile();
      add("find", input, { found: found ? label(found) : null, calls: calls.slice() });
      calls.length = 0;
      const bundle = await mcpbFromDisk(options).catch((error: NodeJS.ErrnoException) => {
        assert.equal(error.code, "ENOENT");
        return "ENOENT" as const;
      });
      add("disk", { ...input, ...options }, {
        bundle: bundle === "ENOENT" ? bundle : bundle ? archive(bundle) : null,
        calls: calls.slice(),
      });
    }
  } finally {
    if (resources) Object.defineProperty(process, "resourcesPath", resources);
    else Reflect.deleteProperty(process, "resourcesPath");
    if (oldTz === undefined) delete process.env.TZ;
    else process.env.TZ = oldTz;
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("builtin_skills", cases);
  assert.deepEqual(readGolden("builtin_skills").map((entry: unknown) => JSON.stringify(entry)), cases.map((entry) => JSON.stringify(entry)));
});
