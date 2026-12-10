import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMetaFiles, describeMetaCheck, unityIgnores, unityMetaCheckTools } from "./unity-meta-check.js";

const meta = (g: string): string => `fileFormatVersion: 2\nguid: ${g}\n`;
const G1 = "1".repeat(32);
const G2 = "2".repeat(32);
const G3 = "3".repeat(32);

test("names Unity ignores", () => {
  assert.ok(unityIgnores(".git") && unityIgnores("notes~") && unityIgnores("a.tmp") && unityIgnores("CVS"));
  assert.equal(unityIgnores("Player.cs"), false);
});

test("a check finds assets without .meta, left-over .meta and duplicate GUIDs, and ignores hidden files", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meta-check-"));
  try {
    const a = join(dir, "Assets");
    await mkdir(join(a, "Scripts"), { recursive: true });
    await mkdir(join(dir, "Packages", "com.me.pack"), { recursive: true });
    await writeFile(join(a, "Scripts.meta"), meta(G1));
    await writeFile(join(a, "Scripts", "Good.cs"), "//");
    await writeFile(join(a, "Scripts", "Good.cs.meta"), meta(G2));
    await writeFile(join(a, "Scripts", "New.cs"), "//");
    await writeFile(join(a, "Scripts", "Gone.cs.meta"), meta(G3));
    await writeFile(join(a, "Scripts", "Copy.cs"), "//");
    await writeFile(join(a, "Scripts", "Copy.cs.meta"), meta(G2));
    await writeFile(join(a, "Scripts", ".hidden"), "x");
    await writeFile(join(a, "Scripts", "scratch~"), "x");
    await writeFile(join(dir, "Packages", "com.me.pack", "Lib.cs"), "//");
    await writeFile(join(dir, "Packages", "manifest.json"), "{}");
    const c = await checkMetaFiles(dir);
    assert.deepEqual(c.noMeta, ["Assets/Scripts/New.cs", "Packages/com.me.pack/Lib.cs"]);
    assert.deepEqual(c.orphans, ["Assets/Scripts/Gone.cs.meta"]);
    assert.equal(c.duplicates.length, 1);
    assert.deepEqual(c.duplicates[0]!.files, ["Assets/Scripts/Copy.cs.meta", "Assets/Scripts/Good.cs.meta"]);
    const text = describeMetaCheck(c);
    assert.match(text, /No \.meta .*\(2\)/);
    assert.match(text, /Left-over \.meta \(its asset is gone\) \(1\)/);
    assert.match(text, /Same GUID/);
    const tool = unityMetaCheckTools(() => dir, () => undefined)[0]!;
    assert.match((await tool.run({}, {} as never)).output, /Left-over/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a clean project says so, and a folder with no Assets is refused", async () => {
  const dir = await mkdtemp(join(tmpdir(), "meta-check-"));
  try {
    const tool = unityMetaCheckTools(() => dir, () => undefined)[0]!;
    const bad = await tool.run({}, {} as never);
    assert.equal(bad.isError, true);
    assert.match(bad.output, /No Assets folder/);
    await mkdir(join(dir, "Assets"));
    await writeFile(join(dir, "Assets", "a.txt"), "x");
    await writeFile(join(dir, "Assets", "a.txt.meta"), meta(G1));
    assert.match(describeMetaCheck(await checkMetaFiles(dir)), /Every asset has its \.meta/);
    await assert.rejects(unityMetaCheckTools(() => undefined, () => { throw new Error("No Unity project is open."); })[0]!.run({}, {} as never), /No Unity project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
