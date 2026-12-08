import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describeVfxGraph, readVfxGraph, unityVfxReadTools, vfxPath, vfxStage } from "./unity-vfx-read.js";

const doc = (id: string, body: string[]) => [`--- !u!114 &${id}`, "MonoBehaviour:", ...body.map((l) => `  ${l}`)].join("\n");
const FILE = [
  "%YAML 1.1",
  doc("1", ["m_Name: VFXBasicSpawner", "m_Label: Burst", "m_OutputFlowSlot:", "- link:", "  - context: {fileID: 2}", "    slotIndex: 0", "m_Data: {fileID: 9}"]).replace("m_Data: {fileID: 9}", "m_Data: {fileID: 0}"),
  doc("3", ["m_Name: VFXBasicUpdate", "m_Data: {fileID: 7}"]),
  doc("2", ["m_Name: VFXBasicInitialize", "m_OutputFlowSlot:", "- link:", "  - context: {fileID: 3}", "m_Data: {fileID: 7}"]),
  doc("4", ["m_Name: VFXQuadOutput", "m_Label: Sparks", "m_Data: {fileID: 7}"]),
  doc("7", ["m_Name: VFXDataParticle", "capacity: 2048"]),
  doc("8", ["m_Name: VFXParameter", "m_ExposedName: Rate", "m_Exposed: 1"]),
  doc("10", ["m_Name: VFXParameter", "m_ExposedName: Hidden", "m_Exposed: 0"]),
].join("\n");

test("stages come from the saved type names", () => {
  assert.equal(vfxStage("VFXBasicSpawner"), "spawn");
  assert.equal(vfxStage("VFXQuadOutput"), "output");
  assert.equal(vfxStage("VFXSlotFloat"), "other");
});

test("a graph is read into one system with ordered contexts, a spawner and the exposed names", () => {
  const g = readVfxGraph(FILE);
  assert.equal(g.systems.length, 1);
  assert.equal(g.systems[0]!.capacity, 2048);
  assert.deepEqual(g.systems[0]!.contexts.map((c) => c.stage), ["initialize", "update", "output"]);
  assert.deepEqual(g.spawners.map((c) => [c.label, c.to]), [["Burst", ["2"]]]);
  assert.deepEqual(g.exposed, ["Rate"], "a property that is not exposed is left out");
  const text = describeVfxGraph("Fire.vfx", g);
  assert.match(text, /1 system\(s\), 1 spawn\/event context\(s\), 1 exposed property/);
  assert.match(text, /capacity 2048: VFXBasicInitialize -> VFXBasicUpdate -> Sparks \(VFXQuadOutput\)/);
});

test("a file with nothing recognisable says so, and huge input stays bounded", () => {
  assert.match(describeVfxGraph("x.vfx", readVfxGraph("not yaml")), /no VFX Graph contexts/);
  const many = Array.from({ length: 2000 }, (_, i) => doc(String(i), ["m_Name: VFXBasicUpdate", "m_Data: {fileID: 1}"])).join("\n");
  assert.ok(readVfxGraph(many).systems[0]!.contexts.length <= 400);
});

test("paths stay inside Assets/ or Packages/", () => {
  const p = join("proj");
  assert.equal(typeof vfxPath(p, "Assets/VFX/Fire.vfx"), "string");
  for (const bad of ["../x.vfx", "Assets/../../x.vfx", "/etc/a.vfx", "C:/a.vfx", "Library/a.vfx", "Assets/a.txt"]) assert.equal(typeof vfxPath(p, bad), "object", bad);
});

test("the tool lists and reads files, refuses outside paths, and needs a project", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vfx-"));
  try {
    await mkdir(join(dir, "Assets", "VFX"), { recursive: true });
    await writeFile(join(dir, "Assets", "VFX", "Fire.vfx"), FILE);
    const tool = unityVfxReadTools(() => dir, () => undefined)[0]!;
    assert.equal(tool.risk, "read");
    const ctx = {} as never;
    assert.match((await tool.run({}, ctx)).output, /1 VFX Graph file.*Assets\/VFX\/Fire\.vfx/s);
    assert.match((await tool.run({ file: "Assets\\VFX\\Fire.vfx" }, ctx)).output, /Fire\.vfx: 1 system/);
    assert.match((await tool.run({ file: "Assets/Nope.vfx" }, ctx)).output, /not found/);
    assert.match((await tool.run({ file: "../Fire.vfx" }, ctx)).output, /inside the project/);
    const none = unityVfxReadTools(() => undefined, () => { throw new Error("Pick a Unity project first."); })[0]!;
    await assert.rejects(none.run({}, ctx), /Pick a Unity project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
