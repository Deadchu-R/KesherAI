import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { rmRetry } from "../../core/src/test-util.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkerFor, clearCodeIntelCache, codeIndexLastRead, CODE_INDEX_LIMITS, setCodeIndexDiskDir, codeIntelCacheSize, codeMap, indexProject, problemsFrom, symbolsOf } from "./code-intel.js";

test("symbols for C#, C++ (Unreal) and TypeScript", () => {
  assert.deepEqual(symbolsOf("public class Player : MonoBehaviour {\n  private void Update() {\n    if (x) {}\n  }\n  public IEnumerator Jump(float h) {}\n}", ".cs"), ["class Player", "Update()", "Jump()"]);
  assert.deepEqual(symbolsOf("class MYGAME_API AEnemy : public ACharacter {\n};\nvoid AEnemy::Tick(float Dt)\n{", ".cpp"), ["class AEnemy", "AEnemy::Tick()"]);
  assert.deepEqual(symbolsOf("export class Journal {}\nexport function dayKey(t: number): string {\n", ".ts"), ["class Journal", "dayKey()"]);
});

test("the map skips Unity's Library and lists source files", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-map-"));
  await mkdir(join(root, "Assets", "Scripts"), { recursive: true });
  await mkdir(join(root, "Library"), { recursive: true });
  await writeFile(join(root, "Assets", "Scripts", "Player.cs"), "public class Player {}\n");
  await writeFile(join(root, "Library", "Junk.cs"), "public class Junk {}\n");
  const map = await codeMap(root);
  assert.match(map, /Assets\/Scripts\/Player\.cs: class Player/);
  assert.doesNotMatch(map, /Junk/);
});

test("picks the right checker and keeps only real problems", () => {
  assert.equal(checkerFor("/p", ["tsconfig.json", "package.json"])?.name, "TypeScript");
  assert.match(checkerFor("/p", ["MyGame.sln", "Assets"])!.command, /dotnet build "MyGame\.sln"/);
  assert.equal(checkerFor("/p", ["README.md"]), undefined);
  const out = "Build started\nAssets/Scripts/Player.cs(12,5): error CS1002: ; expected [MyGame.csproj]\nsrc/a.ts(3,1): error TS2304: Cannot find name 'x'.\nwarning: something general\n";
  const p = problemsFrom(out);
  assert.equal(p.errors, 2);
  assert.equal(p.lines.length, 2);
});

test("code map ranks the files others use, finds symbols and game assets", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { findAssets, findSymbol } = await import("./code-intel.js");
  const root = await mkdtemp(join(tmpdir(), "kesher-map-"));
  await mkdir(join(root, "Source"), { recursive: true });
  await mkdir(join(root, "Content", "UI"), { recursive: true });
  await writeFile(join(root, "Source", "Alpha.h"), "class Alpha {};\n");
  await writeFile(join(root, "Source", "HealthComponent.h"), "class UHealthComponent {\n};\n");
  await writeFile(join(root, "Source", "Pickup.cpp"), "#include \"HealthComponent.h\"\nvoid APickup::Use() { UHealthComponent* H; }\n");
  await writeFile(join(root, "Source", "Zone.cpp"), "void ADamageZone::Tick() { UHealthComponent* H; }\n");
  await writeFile(join(root, "Content", "BP_Door.uasset"), "x");
  await writeFile(join(root, "Content", "UI", "WBP_Hud.uasset"), "x");
  const map = await codeMap(root);
  assert.match(map.split("\n")[0]!, /HealthComponent\.h \[used by 2\]/, "the most used file first");
  assert.match((await codeMap(root, ".", 8000, "zone")).split("\n")[0]!, /Zone\.cpp/, "the query first");
  const where = await findSymbol(root, "UHealthComponent");
  assert.match(where, /Source\/HealthComponent\.h:1/);
  assert.match(where, /Used in 2 file/);
  assert.match(await findAssets(root), /2 assets: .*Blueprint.*widget|2 assets: .*widget.*Blueprint/);
  assert.match(await findAssets(root, "door"), /BP_Door\.uasset {2}\(Blueprint\)/);
});

test("check_code holds only the changed C++ files to Unreal's rules in a project with its own checker", async () => {
  const { mkdtemp, mkdir: md, writeFile: wf } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const { execFileSync } = await import("node:child_process");
  const { checkCodeTool } = await import("./code-intel.js");
  const dir = await mkdtemp(j(tmpdir(), "kesher-check-"));
  try {
    await wf(j(dir, "tsconfig.json"), "{}");
    await md(j(dir, "plugin", "Source"), { recursive: true });
    // An old header with an Unreal error (no .generated.h include).
    await wf(j(dir, "plugin", "Source", "Old.h"), "#pragma once\nUCLASS()\nclass UOld : public UObject { GENERATED_BODY() };\n");
    const git = (...a: string[]) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
    git("init", "-q");
    git("-c", "user.email=t@t", "-c", "user.name=t", "add", ".");
    git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "first");
    const ctx = { workspace: dir, signal: new AbortController().signal } as unknown as Parameters<typeof checkCodeTool.run>[1];
    const before = await checkCodeTool.run({}, ctx);
    assert.doesNotMatch(before.output, /Unreal C\+\+ rules: \d+ problem/);
    await wf(j(dir, "plugin", "Source", "Old.h"), "#pragma once\nUCLASS()\nclass UOld : public UObject { GENERATED_BODY() int x; };\n");
    const after = await checkCodeTool.run({}, ctx);
    assert.match(after.output, /Unreal C\+\+ rules: 1 problem/);
  } finally {
    await rmRetry(dir);
  }
});

test("Verse symbols: classes and functions with their specifiers", () => {
  const verse = "using { /Fortnite.com/Devices }\nplayer_manager<public> := class(creative_device):\n    OnBegin<override>()<suspends>:void =\n        Print(\"hi\")\n    GiveScore<public>(Amount:int):void =\n";
  assert.deepEqual(symbolsOf(verse, ".verse"), ["class player_manager", "OnBegin()", "GiveScore()"]);
});

test("listAssets reuses a folder that did not change and sees a new file", async () => {
  const { listAssets } = await import("./code-intel.js");
  const root = await mkdtemp(join(tmpdir(), "kesher-assets-"));
  await mkdir(join(root, "Content", "Doors"), { recursive: true });
  await writeFile(join(root, "Content", "Doors", "BP_Door.uasset"), "x");
  const first = await listAssets(root);
  assert.deepEqual(first.map((a) => a.kind), ["Blueprint"]);
  await writeFile(join(root, "Content", "M_Wood.uasset"), "x");
  const second = await listAssets(root);
  assert.deepEqual(second.map((a) => a.kind).sort(), ["Blueprint", "material"]);
  // A file added in the same clock tick as the listing (coarse folder times on Windows; failed on CI 29.11) is still
  // seen: the folder's time is set back to the first listing's, so only the "racy" rule can catch it.
  const { utimes, stat: statOf } = await import("node:fs/promises");
  const content = join(root, "Content");
  const before = await statOf(content);
  await writeFile(join(root, "Content", "T_Bark.uasset"), "x");
  await utimes(content, before.atime, before.mtime);
  const third = await listAssets(root);
  assert.ok(third.some((a) => a.path.endsWith("T_Bark.uasset")));
});

test("the index cache stays under its word budget, skips minified files and keeps small projects whole", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-ci-"));
  const saved = { ...CODE_INDEX_LIMITS };
  clearCodeIntelCache();
  try {
    CODE_INDEX_LIMITS.cacheWords = 2_000;
    CODE_INDEX_LIMITS.wordsPerFile = 300;
    CODE_INDEX_LIMITS.yieldEvery = 5;
    for (let i = 0; i < 30; i++) {
      const names = Array.from({ length: 500 }, (_, j) => `name_${i}_${j}`).join("\n");
      await writeFile(join(root, `f${i}.ts`), `export function Fn${i}() {}\n${names}\n`);
    }
    await writeFile(join(root, "lib.min.js"), "var x=1;");
    await writeFile(join(root, "flat.js"), `var ${Array.from({ length: 3000 }, (_, j) => `abcd${j}=1`).join(",")};`);
    const files = await indexProject(root);
    assert.equal(files.length, 31, "every source file listed (minified-by-name skipped)");
    assert.ok(files.every((f) => f.words.size <= 300));
    assert.equal(files.find((f) => f.path.endsWith("flat.js"))?.words.size, 0, "one giant line: no names");
    assert.ok(codeIntelCacheSize().words <= 2_000, `cache words ${codeIntelCacheSize().words}`);
    // Same answer a second time (cache or not).
    assert.deepEqual((await indexProject(root)).map((f) => f.path), files.map((f) => f.path));
  } finally {
    Object.assign(CODE_INDEX_LIMITS, saved);
    clearCodeIntelCache();
  }
});

test("r-20261202-34: the index's disk memo: after a restart only changed files are read again", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-idxmemo-"));
  try {
    await mkdir(join(root, "proj", "src"), { recursive: true });
    const proj = join(root, "proj");
    await writeFile(join(proj, "src", "a.ts"), "export function alpha() {}\n");
    await writeFile(join(proj, "src", "b.ts"), "export class Beta {}\nalpha();\n");
    setCodeIndexDiskDir(join(root, "memo"));
    clearCodeIntelCache();
    await indexProject(proj);
    assert.equal(codeIndexLastRead(), 2, "first time: every file is read");
    // A restart: memory empty, the memo is read back and nothing is read from the files.
    clearCodeIntelCache();
    setCodeIndexDiskDir(join(root, "memo"));
    const again = await indexProject(proj);
    assert.equal(codeIndexLastRead(), 0);
    assert.deepEqual(again.map((f) => f.symbols).flat().sort(), ["alpha()", "class Beta"]);
    assert.ok(again.find((f) => f.symbols.includes("class Beta"))!.words.has("alpha"), "the used names come back too");
    // One file changed: only it is read.
    await new Promise((r) => setTimeout(r, 20));
    await writeFile(join(proj, "src", "a.ts"), "export function alpha() {}\nexport function gamma() {}\n");
    clearCodeIntelCache();
    const third = await indexProject(proj);
    assert.equal(codeIndexLastRead(), 1);
    assert.ok(third.some((f) => f.symbols.includes("gamma()")));
    // A broken memo is ignored.
    clearCodeIntelCache();
    const { readdir } = await import("node:fs/promises");
    for (const f of await readdir(join(root, "memo"))) await writeFile(join(root, "memo", f), "{broken");
    await indexProject(proj);
    assert.equal(codeIndexLastRead(), 2);
  } finally {
    setCodeIndexDiskDir(undefined);
    clearCodeIntelCache();
    await rmRetry(root);
  }
});
