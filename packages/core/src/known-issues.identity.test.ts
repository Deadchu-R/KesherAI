import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";

import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { BUILTIN_ISSUES, BUILD_RESEARCH_NOTE, applies, compareVersions, iniValue, knownIssues, preflight } from "./known-issues.js";

type Case = { op: string; input: unknown; output: unknown };

test("known issues match the shared golden cases", async (t) => {
  const cases: Case[] = [
    { op: "builtin", input: null, output: BUILTIN_ISSUES },
    { op: "note", input: null, output: BUILD_RESEARCH_NOTE },
  ];
  for (const input of [
    ["5.8.10", "5.8.4"], ["5.8", "5.8.0"], ["5.8.2-preview-1", "5.8.2"],
    ["", "0"], ["גרסה", "1"], ["5.2", "5.10"], ["0xff", "1"], ["Infinity", "1"],
  ] as const) {
    const [a, b] = input;
    cases.push({ op: "compare", input, output: compareVersions(a, b) });
  }

  const shader = BUILTIN_ISSUES[0]!;
  const mali = { ...shader, gpus: ["mali"] };
  const hebrewIssue: (typeof BUILTIN_ISSUES)[number] = {
    id: "אזהרה", engine: "unity", from: "", until: "", platforms: [],
    title: "בדיקת הצללה", source: "מדריך",
    check: { file: "Config/עברית.ini", section: "[גרפיקה]", key: "צל", bad: ["כבוי=אכן"] },
  };
  for (const input of [
    [shader, "unreal", "5.8.2", "android"],
    [shader, "unreal", "5.8.4", "android"],
    [shader, "unreal", "5.7.9", "ios"],
    [shader, "unreal", "5.8.0", "ios"],
    [shader, "unreal", "5.8.2", "windows"],
    [shader, "unity", "5.8.2", "android"],
    [mali, "unreal", "5.8.2", "android", ["adreno"]],
    [mali, "unreal", "5.8.2", "android", ["adreno", "mali"]],
    [mali, "unreal", "5.8.2", "android"],
    [hebrewIssue, "unity", "", "טלפון", []],
    [{ ...shader, platforms: "android" } as unknown as typeof shader, "unreal", "5.8.2", "android"],
    [{ ...shader, platforms: null } as unknown as typeof shader, "unreal", "5.8.2", "android"],
    [{ ...shader, until: 4 } as unknown as typeof shader, "unreal", "5.8.2", "android"],
  ] satisfies Parameters<typeof applies>[]) {
    const [issue, engine, version, platform, gpus] = input;
    let output: boolean | null;
    try {
      output = applies(issue, engine, version, platform, gpus);
    } catch (error) {
      if (!(error instanceof TypeError)) throw error;
      output = null;
    }
    cases.push({ op: "applies", input, output });
  }
  for (const input of [
    ["", "[גרפיקה]", "צל"],
    ["צל=לפני\r\n [גרפיקה] \r\n צל = כבוי=אכן \r\nצל=אחר\r\n", "[גרפיקה]", "צל"],
    ["[גרפיקה]\nצל\n", "[גרפיקה]", "צל"],
    ["[גרפיקה]\nצל=\n", "[גרפיקה]", "צל"],
    ["[אחר]\nצל=כבוי\n", "[גרפיקה]", "צל"],
  ] as const) {
    const [text, section, key] = input;
    cases.push({ op: "ini", input, output: iniValue(text, section, key) ?? null });
  }

  const scratch = join(process.cwd(), ".kesher-tmp");
  await mkdir(scratch, { recursive: true });
  const dir = await mkdtemp(join(scratch, "known-issues-"));
  try {
    const cacheFile = join(dir, "cache.json");
    const now = 100_000_000;
    const patch = { ...shader, title: "כותרת מעודכנת" };
    const remoteIssues = [
      null, 42, {}, { ...patch, id: 8 }, { ...patch, engine: "wrong" },
      { ...patch, gpus: ["mali", 7] }, { ...patch, gpus: null },
      { ...patch, check: { ...patch.check, bad: "True" } },
      { ...patch, check: { ...patch.check, file: "Config/../else.ini" } },
      { ...patch, check: { ...patch.check, file: "Config/folder\\..\\else.ini" } },
      { ...patch, check: { ...patch.check, file: "config/else.ini" } },
      patch, hebrewIssue, { ...patch, title: "עדכון אחרון" },
      { id: "minimal", engine: "unity", title: "", check: { file: "Config/Empty.ini", key: "", bad: [false] } },
    ];
    t.mock.method(Date, "now", () => now);
    for (const input of [
      { now, cache: null, response: null },
      { now, cache: JSON.stringify({ at: now - 1, issues: remoteIssues }), response: { issues: [] } },
      { now, cache: JSON.stringify({ at: now - 86_400_000, issues: [hebrewIssue] }), response: null },
      { now, cache: JSON.stringify({ at: now - 86_400_000, issues: [hebrewIssue] }), response: { issues: remoteIssues } },
      { now, cache: null, response: { issues: "wrong type" } },
      { now, cache: "{", response: { issues: [hebrewIssue] } },
      { now, cache: JSON.stringify({ at: now, issues: 42 }), response: null },
      { now, cache: JSON.stringify({ at: now, issues: "עברית" }), response: null },
    ]) {
      await rm(cacheFile, { force: true });
      if (input.cache !== null) await writeFile(cacheFile, input.cache);
      const fetch = t.mock.method(globalThis, "fetch", async () =>
        input.response === null ? new Response(null, { status: 503 }) : Response.json(input.response));
      let issues: unknown;
      try {
        issues = await knownIssues(cacheFile);
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        issues = null;
      }
      const calls = fetch.mock.callCount();
      fetch.mock.restore();
      const cache = await readFile(cacheFile, "utf8").catch(() => null);
      cases.push({ op: "known", input, output: { issues, calls, cache } });
    }

    const files = {
      "Config/DefaultGame.ini": "[/Script/UnrealEd.ProjectPackagingSettings]\nbShareMaterialShaderCode=True\nbUseIoStore=True\n",
      "Config/DefaultEngine.ini": "[/Script/Engine.RendererSettings]\r\nr.MobileHDR=False\r\nr.DefaultFeature.Bloom=False\r\n",
    };
    for (const input of [
      { engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES, files },
      { engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES, files: {} },
      { engine: "unreal", version: "5.8.2", platform: "android", gpus: [], issues: BUILTIN_ISSUES,
        files: { ...files, "Config/DefaultGame.ini.kesher-backup": "גיבוי קודם" } },
      { engine: "unity", version: "", platform: "טלפון", gpus: [], issues: [hebrewIssue],
        files: { "Config/עברית.ini": "[גרפיקה]\nצל=כבוי=אכן\n" } },
    ] satisfies Array<{
      engine: typeof shader.engine; version: string; platform: string; gpus: string[];
      issues: typeof BUILTIN_ISSUES; files: Record<string, string>;
    }>) {
      const project = await mkdtemp(join(dir, "project-"));
      await mkdir(join(project, "Config"));
      for (const [file, text] of Object.entries(input.files)) {
        if (text !== undefined) await writeFile(join(project, file), text);
      }
      const run = () => preflight(project, input.engine, input.version, input.platform, input.issues, input.gpus);
      const first = await run();
      const second = await run();
      const contents = [];
      for (const { check: { file } } of input.issues) {
        const text = await readFile(join(project, file), "utf8").catch(() => null);
        const backup = await readFile(join(project, `${file}.kesher-backup`), "utf8").catch(() => null);
        contents.push({ file, text, backup });
      }
      cases.push({ op: "preflight", input, output: { first, second, contents } });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("known_issues", cases);
  assert.deepEqual(readGolden("known_issues").map((item: unknown) => JSON.stringify(item)), cases.map((item) => JSON.stringify(item)));
});
