import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_ISSUES, applies, compareVersions, iniValue, knownIssues, preflight, type KnownIssue } from "./known-issues.js";

/** The fixture the Rust test (kesher-core/tests/known_issues.rs) reads; written only with KESHER_GOLDEN_WRITE=1. */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/kesherd/crates/kesher-core/tests/fixtures/known_issues.jsonl");
const NOW = 1_800_000_000_000;

const remote = (id: string, extra: object = {}, check: object = {}) => ({ id, engine: "unity", from: "6000.0", until: "", platforms: [], title: `title ${id}`, source: "src", check: { file: "Config/A.ini", section: "[S]", key: "k", bad: ["1"], ...check }, ...extra });

async function build(): Promise<object[]> {
  const cases: object[] = [];
  const versions = ["5.8.2", "5.8.10", "5.8", "5.8.0", "6000.2.1f1", "6000.2.0", "5.8.0-rc1", "", "a", "1..2", " 7 ", "10", "9"];
  for (const a of versions) for (const b of versions) cases.push({ fn: "compare", in: { a, b }, out: Math.sign(compareVersions(a, b)) });
  const probes: Array<[string, string, string, string[]]> = [["unreal", "5.8.0", "android", []], ["unreal", "5.8.3", "ios", []], ["unreal", "5.8.4", "android", []], ["unreal", "5.7.4", "android", []], ["unreal", "5.9.0", "android", []], ["unreal", "5.8.1", "windows", []], ["unity", "5.8.1", "android", []], ["unreal", "5.8.1", "android", ["mali"]]];
  const pool: KnownIssue[] = [...BUILTIN_ISSUES, remote("g1", { engine: "unreal", gpus: ["adreno"] }) as KnownIssue, remote("g2", { engine: "unreal", gpus: [] }) as KnownIssue];
  for (const issue of pool) for (const [engine, version, platform, gpus] of probes) cases.push({ fn: "applies", in: { issue, engine, version, platform, gpus }, out: applies(issue, engine as "unreal", version, platform, gpus) });
  const gpuProbes = [["adreno"], ["mali"], ["mali", "adreno"], []];
  for (const gpus of gpuProbes) cases.push({ fn: "applies", in: { issue: pool[3], engine: "unreal", version: "6000.0", platform: "android", gpus }, out: applies(pool[3]!, "unreal", "6000.0", "android", gpus) });
  const ini = "; c\r\n[A]\r\nk = 1 \r\nx=y=z\r\n[B]\nk=2\n[/Script/X.Y]\n  r.K  =  False  \nnoequals\n";
  for (const [section, key] of [["[A]", "k"], ["[A]", "x"], ["[B]", "k"], ["[B]", "z"], ["[/Script/X.Y]", "r.K"], ["[/Script/X.Y]", "noequals"], ["[C]", "k"], ["[A]", "r.K"]] as const) cases.push({ fn: "iniValue", in: { text: ini, section, key }, out: iniValue(ini, section, key) ?? null });

  const dir = await mkdtemp(join(tmpdir(), "kesher-ki-"));
  try {
    // knownIssues with a fresh cache (never the network): which remote entries are kept.
    const entries = [remote("ok1"), remote("UE-396689", { engine: "unreal", fix: "Z", from: "5.8.0", until: "5.8.9", platforms: ["android"] }), remote("bad-engine", { engine: "godot" }), remote("dots", {}, { file: "Config/../x.ini" }), remote("dots2", {}, { file: "Config\\..\\x.ini" }), remote("dotsok", {}, { file: "Config/..x.ini" }), remote("outside", {}, { file: "Saved/x.ini" }), remote("nobad", {}, { bad: "1" }), remote("gpu-bad", { gpus: [1] }), remote("gpu-ok", { gpus: ["mali"] }), remote("nokey", {}, { key: 3 }), { id: 4, engine: "unity", title: "t", check: {} }, null, "text", remote("fixless", { engine: "unreal" })];
    const cache = join(dir, "sub", "cache.json");
    await mkdir(dirname(cache), { recursive: true });
    await writeFile(cache, JSON.stringify({ at: Date.now(), issues: entries }));
    const got = await knownIssues(cache);
    cases.push({ fn: "builtin", in: {}, out: BUILTIN_ISSUES });
    cases.push({ fn: "known", in: { issues: entries, now: NOW, at: NOW - 1000 }, out: got.map((i) => ({ id: i.id, title: i.title, fix: i.fix ?? null, gpus: i.gpus ?? null })) });

    // preflight on made-up projects.
    const sets: Array<{ files: Record<string, string>; engine: string; version: string; platform: string; gpus: string[]; issues: unknown[] }> = [
      { files: { "Config/DefaultGame.ini": "[/Script/UnrealEd.ProjectPackagingSettings]\r\nbShareMaterialShaderCode=True\r\n", "Config/DefaultEngine.ini": "[/Script/Engine.RendererSettings]\nr.MobileHDR=False\nr.Other=1" }, engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES },
      { files: { "Config/DefaultGame.ini": "[/Script/UnrealEd.ProjectPackagingSettings]\nbShareMaterialShaderCode=False\n", "Config/DefaultEngine.ini": "[Other]\nx=1\n" }, engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES },
      { files: { "Config/DefaultEngine.ini": "[/Script/Engine.RendererSettings]\nr.MobileHDR=0\n", "Config/DefaultEngine.ini.kesher-backup": "old" }, engine: "unreal", version: "5.9.0", platform: "android", gpus: [], issues: BUILTIN_ISSUES },
      { files: {}, engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES },
      { files: { "Config/DefaultEngine.ini": "[/Script/Engine.RendererSettings]\nr.MobileHDR=false\n" }, engine: "unreal", version: "5.8.2", platform: "ios", gpus: [], issues: BUILTIN_ISSUES },
      { files: { "Config/A.ini": "[S]\nk=1\n" }, engine: "unity", version: "6000.2", platform: "android", gpus: [], issues: [remote("w1"), remote("w2", { fix: "0" }), remote("w3", { gpus: ["mali"] })] },
      { files: { "Config/A.ini": "[S]\nk=1\n" }, engine: "unity", version: "6000.2", platform: "android", gpus: ["adreno"], issues: [remote("w3", { gpus: ["mali"] }), remote("w4", { fix: "7" })] },
    ];
    for (const s of sets) {
      const project = await mkdtemp(join(dir, "p-"));
      for (const [rel, text] of Object.entries(s.files)) {
        await mkdir(dirname(join(project, rel)), { recursive: true });
        await writeFile(join(project, rel), text);
      }
      const messages = await preflight(project, s.engine as "unreal", s.version, s.platform, s.issues as KnownIssue[], s.gpus);
      const after: Record<string, string> = {};
      for (const rel of new Set([...Object.keys(s.files), ...Object.keys(s.files).map((r) => `${r}.kesher-backup`)])) if (existsSync(join(project, rel))) after[rel] = await readFile(join(project, rel), "utf8");
      cases.push({ fn: "preflight", in: s, out: { messages, files: after } });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return cases;
}

test("known issues: the Rust port reads the same results from the fixture", async () => {
  const cases = await build();
  const text = cases.map((c) => `${JSON.stringify(c)}\n`).join("");
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text, "the fixture is out of date: run once with KESHER_GOLDEN_WRITE=1");
});
