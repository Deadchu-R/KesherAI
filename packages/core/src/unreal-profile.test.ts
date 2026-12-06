import { test } from "node:test";
import assert from "node:assert/strict";
import { chosenPhones } from "./phones.js";
import { PHONE_BUDGETS, profileLevel, profileText } from "./unreal-profile.js";
import { unrealLevelTools } from "./unreal-level-tools.js";
import type { LevelActor } from "./unreal-level-tools.js";

const a = (class_: string, extra: Partial<LevelActor> = {}): LevelActor => ({ id: class_, name: class_, class: class_, ...extra });
const mesh = (mat: string, slots = 1): LevelActor => a("StaticMeshActor", { mesh: "/Game/M", slots: [{ component: "C", materials: Array.from({ length: slots }, (_, i) => ({ slot: String(i), material: `${mat}${i}` })) }] } as Partial<LevelActor>);

test("the weakest chosen phone sets the budget; what is over is named", () => {
  const phones = chosenPhones(["oneplus-13", "samsung-a15"], []);
  const actors = [a("PointLight"), a("SpotLight"), a("DirectionalLight"), a("NiagaraActor"), a("PostProcessVolume"), mesh("M_A", 3), mesh("M_B", 2)];
  const p = profileLevel(actors, phones);
  assert.equal(p.tier, "low");
  assert.equal(p.fps, 30);
  const row = (k: string) => p.rows.find((r) => r.key === k)!;
  assert.equal(row("localLights").used, 2, "the sun is free");
  assert.equal(row("localLights").over, true);
  assert.equal(row("drawCalls").used, 5);
  assert.equal(row("materials").used, 5);
  assert.equal(row("meshActors").over, false);
  assert.equal(p.coarse, false);
  assert.equal(p.deviceProfile.name, "Android_Low");
  const text = profileText("/Game/Maps/Arena", p);
  assert.match(text, /OVER Local lights/);
  assert.match(text, /bake the lights/);
  assert.match(text, /Android_Low/);
  assert.match(text, /not a measurement/);
  assert.ok(text.split("\n").every((l) => l.length < 260));
});

test("a flagship set allows more, and a header-only level is marked coarse", () => {
  const p = profileLevel([a("StaticMeshActor"), a("StaticMeshActor")], chosenPhones(["samsung-s25"], []), ["/Game/M_A", "/Game/M_B"]);
  assert.equal(p.tier, "high");
  assert.equal(p.coarse, true);
  assert.equal(p.rows.find((r) => r.key === "drawCalls")!.used, 2);
  assert.equal(p.rows.find((r) => r.key === "materials")!.used, 2);
  assert.ok(p.rows.every((r) => !r.over));
  assert.match(profileText("/Game/L", p), /Within the guideline/);
  assert.ok(PHONE_BUDGETS.low.drawCalls < PHONE_BUDGETS.mid.drawCalls && PHONE_BUDGETS.mid.drawCalls < PHONE_BUDGETS.high.drawCalls);
});

test("unreal_phone_budget asks for phones first, refuses a bad path, reads a kept level", async () => {
  const phones = chosenPhones(["samsung-a15"], []);
  const level = { path: "/Game/L", actors: [a("PointLight")] };
  const bridge = { connected: false, available: true, keptStandIn: async () => level } as never;
  const run = (deps: Parameters<typeof unrealLevelTools>[0], input: Record<string, unknown>) =>
    unrealLevelTools(deps).find((t) => t.spec.name === "unreal_phone_budget")!.run(input, {} as never);
  assert.match((await run({ projectDir: () => undefined }, { level: "/Game/L" })).output, /No target phones/);
  assert.match((await run({ projectDir: () => undefined, phones: () => phones }, { level: "/Game/../x" })).output, /\/Game path/);
  const out = (await run({ projectDir: () => undefined, phones: () => phones, bridge }, { level: "/Game/L" })).output;
  assert.match(out, /OVER Local lights \(point, spot, rect\): 1 \/ 0/);
});
