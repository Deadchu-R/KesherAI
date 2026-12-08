import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkUnityProject, describeUnityCheck, guidRefs, isBuiltinGuid, metaGuid, unityProjectCheckTools } from "./unity-project-check.js";

const G_OK = "a".repeat(32);
const G_GONE = "b".repeat(32);
const G_MAT = "c".repeat(32);
const PREFAB = `%YAML 1.1\n--- !u!114 &1\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_OK}, type: 3}\n--- !u!114 &2\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_GONE}, type: 3}\n--- !u!114 &3\nMonoBehaviour:\n  m_Script: {fileID: 11500000, guid: ${G_GONE}, type: 3}\n  m_Materials:\n  - {fileID: 2100000, guid: ${G_MAT}, type: 2}\n  - {fileID: 10303, guid: 0000000000000000f000000000000000, type: 0}\n`;

test("GUIDs are read from meta files and built-ins are known", () => {
  assert.equal(metaGuid(`fileFormatVersion: 2\nguid: ${G_OK.toUpperCase()}\n`), G_OK);
  assert.equal(metaGuid("nothing"), undefined);
  assert.ok(isBuiltinGuid("0".repeat(32)) && isBuiltinGuid("0000000000000000f000000000000000") && isBuiltinGuid("0000000000000000e000000000000000"));
  assert.ok(!isBuiltinGuid(G_OK));
});

test("references are counted and scripts told apart", () => {
  const refs = guidRefs(PREFAB);
  assert.deepEqual(refs.find((r) => r.guid === G_GONE), { guid: G_GONE, kind: "script", count: 2 });
  assert.equal(refs.find((r) => r.guid === G_MAT)?.kind, "asset");
});

test("a check lists only references no meta file owns", async () => {
  const dir = await mkdtemp(join(tmpdir(), "unity-check-"));
  try {
    await mkdir(join(dir, "Assets", "Scripts"), { recursive: true });
    await writeFile(join(dir, "Assets", "Scripts", "Mover.cs.meta"), `fileFormatVersion: 2\nguid: ${G_OK}\n`);
    await writeFile(join(dir, "Assets", "Hero.prefab"), PREFAB);
    await writeFile(join(dir, "Assets", "Binary.unity"), "binary\u0000data");
    const c = await checkUnityProject(dir);
    assert.equal(c.scanned, 1);
    assert.equal(c.skipped, 1);
    assert.deepEqual(c.missing.map((m) => `${m.from} ${m.kind} ${m.guid[0]} x${m.count}`).sort(), ["Assets/Hero.prefab asset c x1", "Assets/Hero.prefab script b x2"]);
    const text = describeUnityCheck(c);
    assert.match(text, /2 missing reference\(s\), 1 of them scripts/);
    assert.match(text, /missing script b+ \(x2\)/);
    const tool = unityProjectCheckTools(() => dir, () => {})[0]!;
    assert.match((await tool.run({}, {} as never)).output, /Hero\.prefab/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a clean project says so", async () => {
  const dir = await mkdtemp(join(tmpdir(), "unity-check-"));
  try {
    await mkdir(join(dir, "Assets"), { recursive: true });
    assert.match(describeUnityCheck(await checkUnityProject(dir)), /No references to missing assets/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
