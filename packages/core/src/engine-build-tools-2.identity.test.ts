import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  vfxBudgetNote, vfxDiff, unityVfxCs, unityVfxTuneCs, textureSettingsCs, unityPendingVfx,
  unityBuildTools, NIAGARA_TEMPLATES, unrealBuildTools, parseVfx,
} from "./engine-build-tools.js";

test("engine build tools 2 match their Rust fixture", () => {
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
    add("unityPendingVfx", spec.name, { project: "C:/proj", name: spec.name }, unityPendingVfx("C:/proj", spec.name));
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
    add("textureSettingsCs", c.kind, c, textureSettingsCs(c.paths, c.kind, c.maxSize, c.compression, c.mipmaps));
  }

  const name = "engine_build_tools_2";
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden(name, cases);
  const golden = readGolden(name);
  assert.equal(golden.length, cases.length);
  for (const [index, entry] of cases.entries()) {
    assert.equal(JSON.stringify(entry), JSON.stringify(golden[index]), `${entry.kind}: ${entry.label}`);
  }
});
