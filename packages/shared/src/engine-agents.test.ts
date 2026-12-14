import { test } from "node:test";
import assert from "node:assert/strict";
import { ENGINE_AGENT_DEFS, ENGINE_PRESETS, ENGINE_PRESET_IDS, isEnginePreset, parseEngineAgentCard, reduceEngineAgent, routeJob, verifyPassed, type EngineAgentCard } from "./engine-agents.js";

test("router: a job goes to the agent its words name; none or a tie goes nowhere", () => {
  assert.equal(routeJob("Make a rusty metal PBR material for the door"), "materials");
  assert.equal(routeJob("Add a smoke and fire effect at the torch"), "vfx");
  assert.equal(routeJob("Block out a level with three rooms and a corridor"), "level");
  assert.equal(routeJob("צור חומר של אבן עם טקסטורה"), "materials");
  assert.equal(routeJob("write a poem"), undefined);
  assert.equal(routeJob("a material for the level"), undefined, "a tie is not guessed");
});

test("every agent has verify steps, engines and read tools for the verifier", () => {
  for (const d of Object.values(ENGINE_AGENT_DEFS)) {
    assert.ok(d.verify.includes("readback") && d.readback.length && d.compile.length);
    assert.ok(d.unsupported.every((u) => d.engines.includes(u.engine) && u.what && u.he));
  }
});

test("step card reducer: steps, changes, a retry and the final state follow the last verification", () => {
  let s: EngineAgentCard | undefined = reduceEngineAgent(undefined, { type: "step", line: "x" });
  assert.equal(s, undefined, "nothing before start");
  s = reduceEngineAgent(s, { type: "start", agent: "vfx", engine: "unreal", job: "Sparks at the forge" });
  s = reduceEngineAgent(s, { type: "step", line: "unreal_vfx: sparks" });
  s = reduceEngineAgent(s, { type: "change", artifact: "/Game/KesherVFX/NS_Sparks", diff: "+ NS_Sparks" });
  s = reduceEngineAgent(s, { type: "change", artifact: "/Game/KesherVFX/NS_Sparks" });
  assert.deepEqual(s!.artifacts, ["/Game/KesherVFX/NS_Sparks"], "an artifact is listed once");
  s = reduceEngineAgent(s, { type: "verify", checks: [{ step: "readback", ok: false, detail: "failed" }] });
  assert.equal(s!.state, "verifying");
  s = reduceEngineAgent(s, { type: "retry" });
  assert.deepEqual([s!.state, s!.retried], ["running", true]);
  s = reduceEngineAgent(s, { type: "verify", checks: [{ step: "readback", ok: true, detail: "ok" }, { step: "screenshot", ok: true, skipped: true, detail: "off" }] });
  const done = reduceEngineAgent(s, { type: "end", report: "Made sparks." })!;
  assert.equal(done.state, "done");
  const failed = reduceEngineAgent(reduceEngineAgent(s, { type: "verify", checks: [{ step: "compile", ok: false, detail: "error" }] }), { type: "end", report: "r" })!;
  assert.equal(failed.state, "failed");
  assert.equal(verifyPassed([{ step: "screenshot", ok: true, skipped: true, detail: "" }]), false, "only skipped checks is not a pass");
  assert.deepEqual(parseEngineAgentCard(JSON.parse(JSON.stringify(done))), done, "the card survives the trip to the phone");
  assert.equal(parseEngineAgentCard({ agent: "hacker", job: "x" }), undefined);
});

test("engine presets: every engine has path rules and both model tiers; ids are checked", () => {
  assert.deepEqual([...ENGINE_PRESET_IDS].sort(), ["godot", "unity", "unreal", "web3d"]);
  for (const id of ENGINE_PRESET_IDS) {
    const p = ENGINE_PRESETS[id];
    assert.equal(p.id, id);
    assert.ok(p.pathRules.length > 0 && p.tiers.fast.length > 0 && p.tiers.heavy.length > 0);
  }
  assert.equal(isEnginePreset("unreal"), true);
  assert.equal(isEnginePreset("cryengine"), false);
});
