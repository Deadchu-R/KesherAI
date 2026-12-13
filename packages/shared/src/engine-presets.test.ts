import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINE_PRESETS, ENGINE_PRESET_IDS, enginePreset, engineRulesFile, presetForFolder, projectKey } from "./engine-presets.js";
import { SPECIALIST_IDS } from "./engine-specialists.js";

test("every engine preset routes all four studio roles to a known tier", () => {
  assert.deepEqual(ENGINE_PRESETS.map((p) => p.id), [...ENGINE_PRESET_IDS]);
  const roles: string[] = [...SPECIALIST_IDS, "code"];
  for (const p of ENGINE_PRESETS) {
    for (const role of roles) {
      const tier = (p.roles as Record<string, string>)[role];
      assert.ok(tier === "small" || tier === "strong", `${p.id} routes ${role} to "${tier}"`);
    }
    assert.ok(p.rules.paths.length > 0, `${p.id} has default path globs`);
    assert.ok(p.rules.he && p.rules.en, `${p.id} has the rule in both languages`);
  }
});

test("the preset's rules file has the front-matter loadPathRules parses", () => {
  const file = engineRulesFile(ENGINE_PRESETS[0]!);
  assert.match(file, /^---\npaths:\n- "[^"]+"\n---\n\n/);
  assert.ok(file.includes(ENGINE_PRESETS[0]!.rules.en));
});

test("a project folder is found under either slash style or case", () => {
  const chosen = { "E:\\Games\\MyGame": "unity" };
  assert.equal(presetForFolder(chosen, "e:/games/mygame/")?.id, "unity");
  assert.equal(presetForFolder(chosen, "E:/Games/Other")?.id, undefined);
  assert.equal(enginePreset("nope"), undefined);
  assert.equal(projectKey("E:\\Games\\MyGame\\"), projectKey("e:/games/mygame"));
});
