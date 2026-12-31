import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  vfxBudgetNote, vfxDiff, unityVfxCs, unityVfxTuneCs, textureSettingsCs, unityPendingVfx,
  unityBuildTools, NIAGARA_TEMPLATES, unrealBuildTools,
} from "./engine-build-tools.js";

test("engine build tools 2 match their Rust fixture", async (t) => {
  const cases: { kind: string; label: string; input: unknown; result: unknown }[] = [];
  const add = (kind: string, label: string, input: unknown, result: unknown) => cases.push({ kind, label, input, result });

  add("NIAGARA_TEMPLATES", "templates", null, NIAGARA_TEMPLATES);
  add("unityBuildTools", "tools", null, unityBuildTools({ project: "C:/proj", need: () => undefined, evalCs: async () => "ok" }).map((t) => ({ name: t.spec.name, description: t.spec.description, risk: t.risk, askFirst: t.askFirst?.({}) })));
  add("unrealBuildTools", "tools", null, unrealBuildTools({}).map((t) => ({ name: t.spec.name, description: t.spec.description, risk: t.risk, askFirst: t.askFirst?.({}) })));

  const specs = [
    { name: "Fire", preset: "fire", rate: 60, lifetime: 1.2, speed: 1.5, size: 0.5, color: "#ffb030", colorEnd: "#ff3000", gravity: -0.2, looping: true, duration: 5, max: 2000, burst: 0, shape: "cone", position: [1, 2, 3] },
    { name: "Sparks", preset: "sparks", rate: 400, lifetime: 2, speed: 8, size: 0.2, color: "#ffd700", colorEnd: "#ff8800", gravity: -9.8, looping: false, duration: 3, max: 2000, burst: 30, shape: "sphere", position: [0, 0, 0] },
    { name: "Dust", preset: "dust", rate: 10, lifetime: 3, speed: 0.5, size: 1, color: "#cbb", colorEnd: "#cbb", gravity: 0, looping: true, duration: 10, max: 100, burst: 0, shape: "box", position: [5, 0, -2] },
  ];
  for (const spec of specs) {
    add("vfxBudgetNote", spec.name, spec, vfxBudgetNote(spec));
    add("vfxDiff", spec.name, { engine: "unity", spec, target: undefined, undo: "undo" }, vfxDiff("unity", spec, undefined, "undo"));
    add("vfxDiff", `${spec.name} tune`, { engine: "unreal", spec, target: "Hero", undo: "undo" }, vfxDiff("unreal", spec, "Hero", "undo"));
    add("unityVfxCs", spec.name, spec, unityVfxCs(spec));
    add("unityVfxTuneCs", spec.name, { target: "Hero", spec }, unityVfxTuneCs("Hero", spec));
    add("unityPendingVfx", spec.name, { project: "C:/proj", name: spec.name }, unityPendingVfx("C:/proj", spec.name).replaceAll("\\", "/")); // A file path: recorded with `/`.
  }

  const attachSpec = { ...specs[0], attachTo: "Hero" };
  add("unityVfxCs", "attach", attachSpec, unityVfxCs(attachSpec));

  const textureCases = [
    { paths: ["Assets/tex/a.png"], kind: "color", maxSize: 2048, compression: "normal", mipmaps: true },
    { paths: ["Assets/tex/n.png"], kind: "normal", maxSize: 1024, compression: "high", mipmaps: false },
    { paths: ["Assets/tex/s.png"], kind: "sprite", maxSize: 512, compression: "low", mipmaps: true },
    { paths: ["Assets/tex/m.png"], kind: "mask", maxSize: 4096, compression: "none", mipmaps: true },
  ];
  for (const c of textureCases) {
    add("textureSettingsCs", c.kind, c, textureSettingsCs(c.paths, c as never));
  }

  // Every tool's schema, preview and run, against fake editors.
  const dir = await mkdtemp(join(tmpdir(), "kesher-build-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const vfx = { preset: "fire", name: "NS_אש Fire 2", position: [1, 2, 3], rate: 700 };
  const plan = { cell: 2, level: "/Game/Maps/Arena", items: [{ shape: "floor", cell: [0, 0], span: [4, 4] }, { shape: "wall", cell: [0, 0], span: [4, 1] }], lights: [{ type: "directional" }], navmesh: true };
  const inputs: Record<string, unknown[]> = {
    unity_blockout: [plan, {}],
    unity_vfx: [vfx, { action: "create" }, { action: "tune", target: " Hero ", rate: 5 }, { action: "tune", rate: 5 }],
    unity_texture_settings: [{ paths: ["Assets/a.png", "../b.png", "Assets/../c.png"], kind: "sprite", max_size: 1500, compression: "high" }, { paths: ["Assets/a.png"], kind: "color", mipmaps: false }, { paths: [], kind: "color" }, { paths: ["Assets/a.png"], kind: "none" }],
    unreal_blockout: [plan, {}],
    unreal_vfx: [vfx, { preset: "rain", template: "/Game/../x", level: " /Game/Maps/Arena " }, { preset: "smoke", template: "/Niagara/T/שלום", level: "/Engine/x" }, { preset: "no" }],
  };
  const schemas = [...unityBuildTools({ project: () => undefined, need: () => {}, evalCs: async () => "" }), ...unrealBuildTools({})];
  for (const tool of schemas) add("schema", tool.spec.name, tool.spec.name, tool.spec.inputSchema);
  const unityHosts = [{ said: "Done.", project: true, need: "" }, { said: "Unity did not run it: closed.", project: true, need: "" }, { said: "Unity did not run it: closed.", project: false, need: "" }, { said: "", project: false, need: "Choose a Unity project first." }];
  for (const [index, host] of unityHosts.entries()) {
    const project = join(dir, `u${index}`);
    for (const toolName of ["unity_blockout", "unity_vfx", "unity_texture_settings"]) {
      for (const [n, input] of inputs[toolName]!.entries()) {
        const calls: unknown[] = [];
        await rm(project, { recursive: true, force: true });
        const tool = unityBuildTools({
          project: () => (host.project ? project : undefined),
          need: () => { if (host.need) throw new Error(host.need); },
          evalCs: async (code: string) => { calls.push({ eval: code }); return host.said; },
        }).find((x) => x.spec.name === toolName)!;
        const preview = await tool.preview!(input as never);
        let output: unknown;
        try {
          output = { ok: ((await tool.run(input as never, {} as never)) as { output: string }).output };
        } catch (e) {
          output = { err: (e as Error).message };
        }
        const pending = join(project, "KesherAI", "pending-vfx");
        for (const file of await readdir(pending).catch(() => [] as string[])) calls.push({ file, content: JSON.parse(await readFile(join(pending, file), "utf8")) });
        add("unity", `${toolName} ${index} ${n}`, { tool: toolName, input, host }, { preview, output, calls });
      }
    }
  }
  const bridges = [undefined, { available: false, connected: false, project: "" }, { available: true, connected: true, project: "P", missing: ["a", "b"], placed: "Fx_1" }, { available: true, connected: true, project: "P", missing: [], placed: "" }, { available: true, connected: false, project: "P" }, { available: true, connected: false, project: "" }];
  for (const [index, host] of bridges.entries()) {
    for (const toolName of ["unreal_blockout", "unreal_vfx"]) {
      for (const [n, input] of inputs[toolName]!.entries()) {
        const calls: unknown[] = [];
        const bridge = host && {
          available: host.available,
          connected: host.connected,
          project: async () => host.project || undefined,
          request: async (method: string, args: unknown) => { calls.push({ method, args }); return { spawned: 3, missing: host.missing, asset: "/Game/A", template: "/Niagara/T", placed: host.placed }; },
          enqueue: async (entry: unknown) => { calls.push({ entry }); },
          scheduleSync: () => { calls.push({ sync: true }); },
        };
        const tool = unrealBuildTools({ bridge: bridge as never }).find((x) => x.spec.name === toolName)!;
        const preview = await tool.preview!(input as never);
        const output = { ok: ((await tool.run(input as never, {} as never)) as { output: string }).output };
        add("unreal", `${toolName} ${index} ${n}`, { tool: toolName, input, host: host ?? null }, { preview, output, calls });
      }
    }
  }

  const name = "engine_build_tools_2";
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  const golden = readGolden(name);
  assert.equal(golden.length, cases.length);
  for (const [index, entry] of cases.entries()) {
    assert.equal(JSON.stringify(entry), JSON.stringify(golden[index]), `${entry.kind}: ${entry.label}`);
  }
});
