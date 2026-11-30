import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool, ModelTurn, ToolContext } from "@kesher/agent";
import { ENGINE_AGENT_DEFS, ENGINE_AGENT_KIND, type EngineAgentCard, type EngineAgentEvent, type VerifyCheck } from "@kesher/shared";
import { artifactsOf, engineAgentTools, errorLines, failureNote, loadEngineAgents, recordingTools, runVerified, verifyChanges, type EngineChange } from "./engine-agent.js";
import { guardDirect, scopeMcpCall, specialistTools, unguard } from "./engine-specialists.js";
import { HelperRuns } from "./helper-runs.js";

const tool = (name: string, risk: AgentTool["risk"], run?: AgentTool["run"], required?: string[]): AgentTool => ({
  risk,
  spec: { name, description: name, inputSchema: { type: "object", properties: {}, ...(required ? { required } : {}) } },
  run: run ?? (async () => ({ output: "ok" })),
});

/** A game chat with each engine's tools, Unreal's MCP server and tools no agent may get. */
const chat = (): AgentTool[] => [
  ...["read_file", "search", "game_find", "unity_status", "unity_screenshot", "level_describe", "unity_console", "web_search"].map((n) => tool(n, "read")),
  tool("unity_inspect_object", "read", undefined, ["name"]),
  ...["unity_blockout", "unreal_blockout", "unity_vfx", "unreal_vfx", "unity_create_pbr_material", "unreal_apply_material", "unity_modify_scene", "godot_edit", "write_file"].map((n) => tool(n, "write")),
  tool("list_toolsets", "read"),
  tool("call_tool", "write", async (input) => ({ output: `called ${String(input.toolset_name)}` })),
];
const names = (t: AgentTool[]) => t.map((x) => x.spec.name);
const ctx = (): ToolContext => ({ signal: new AbortController().signal, recordChange: () => undefined });

test("registry loading: three agents, each with its prompt, allowlist, verify steps and honest 'not supported yet' parts", () => {
  const reg = loadEngineAgents(chat());
  assert.deepEqual(Object.keys(reg), ["materials", "vfx", "level"]);
  for (const a of Object.values(reg)) {
    assert.ok(a.ready, `${a.id} has its engine tools`);
    assert.ok(a.prompt.length > 200 && a.prompt.includes("checklist"));
    assert.deepEqual([...a.verify], ["readback", "compile", "screenshot"]);
    assert.ok(a.engines.length === 3 && a.he && a.en);
    assert.ok(!a.allowlist.includes("web_search") && !a.allowlist.includes("write_file"), "no tool outside the engine and reads");
  }
  assert.ok(reg.vfx.unsupported.some((u) => u.engine === "unity" && /VFX Graph/.test(u.what)));
  assert.ok(reg.level.unsupported.some((u) => u.engine === "godot" && /GridMap/.test(u.what)));
  assert.equal(loadEngineAgents([tool("read_file", "read")]).level.ready, false);
});

test("allowlist: a level job cannot call VFX tools, not even through Unreal's call_tool", async () => {
  const level = names(specialistTools("level", chat()));
  assert.ok(level.includes("unity_blockout") && level.includes("call_tool"));
  assert.ok(!level.includes("unity_vfx") && !level.includes("unreal_vfx") && !level.includes("unreal_apply_material"));
  const call = specialistTools("level", chat()).find((t) => t.spec.name === "call_tool")!;
  await assert.rejects(call.run({ toolset_name: "NiagaraToolset", tool_name: "CreateSystem" }, ctx()), /outside its tools/);
  assert.equal((await call.run({ toolset_name: "LevelToolset", tool_name: "SpawnActor" }, ctx())).output, "called LevelToolset");
  const vfxCall = scopeMcpCall("vfx", tool("call_tool", "write"));
  await assert.rejects(vfxCall.run({ toolset_name: "NavigationToolset" }, ctx()), /outside its tools/);
});

test("auto mode: the chat's own agent tools refuse a direct call; the agent gets the real ones back", async () => {
  const tools = chat();
  assert.equal(guardDirect(tools), 6);
  assert.equal(guardDirect(tools), 0, "guarding twice changes nothing");
  const direct = tools.find((t) => t.spec.name === "unity_vfx")!;
  assert.equal(direct.risk, "read", "no approval card for a call that will not run");
  await assert.rejects(direct.run({}, ctx()), /engine_agent/);
  assert.equal(tools.find((t) => t.spec.name === "unity_modify_scene")!.risk, "write", "shared tools stay the chat's");
  const mine = specialistTools("vfx", tools).find((t) => t.spec.name === "unity_vfx")!;
  assert.equal(mine.risk, "write");
  assert.equal((await mine.run({}, ctx())).output, "ok");
  assert.equal(unguard(direct), mine);
});

test("recording: every change of the agent's own tools is logged with its artifacts and diff", async () => {
  const log: EngineChange[] = [];
  const events: EngineAgentEvent[] = [];
  const base = chat().map((t) => (t.spec.name === "unity_create_pbr_material" ? { ...t, preview: async () => "+ M_Rock", run: async () => ({ output: "Made Assets/Materials/M_Rock.mat and applied it" }) } : t));
  guardDirect(base);
  const rec = recordingTools(base, "materials", log, (e) => events.push(e));
  await rec.find((t) => t.spec.name === "unity_create_pbr_material")!.run({ name: "Rock" }, ctx());
  await rec.find((t) => t.spec.name === "read_file")!.run({}, ctx());
  assert.equal(log.length, 1, "reads are not changes");
  assert.deepEqual(artifactsOf(log[0]!), ["Assets/Materials/M_Rock.mat"]);
  assert.equal(log[0]!.diff, "+ M_Rock");
  assert.deepEqual(events, [{ type: "change", artifact: "Assets/Materials/M_Rock.mat" }, { type: "change", diff: "+ M_Rock" }]);
});

test("verifier: read-back, compile errors from the console, screenshot only when the experimental setting is on", async () => {
    const shot = { mimeType: "image/png", data: "AAAA" };
    const tools = chat().map((t) => (t.spec.name === "unity_console" ? { ...t, run: async () => ({ output: "Assets/X.cs(3,1): error CS1002: ; expected\n0 warnings" }) } : t.spec.name === "unity_screenshot" ? { ...t, run: async () => ({ output: "shot", images: [shot] }) } : t));
    const ok: EngineChange[] = [{ tool: "unity_blockout", input: {}, ok: true, output: "Placed 4" }];
    let v = await verifyChanges(ENGINE_AGENT_DEFS.level, ok, tools, ctx(), false);
    assert.deepEqual(v.checks.map((c) => [c.step, c.ok, !!c.skipped]), [["readback", true, false], ["compile", false, false], ["screenshot", true, true]]);
    assert.match(v.checks[0]!.detail, /level_describe/);
    assert.match(v.checks[1]!.detail, /CS1002/);
    v = await verifyChanges(ENGINE_AGENT_DEFS.level, ok, tools, ctx(), true);
    assert.deepEqual(v.images, [shot]);
    v = await verifyChanges(ENGINE_AGENT_DEFS.level, [], chat(), ctx(), false);
    assert.equal(v.checks[0]!.ok, false, "no change is a failed read-back");
    v = await verifyChanges(ENGINE_AGENT_DEFS.level, [{ tool: "unity_blockout", input: {}, ok: false, output: "Unity is closed" }], chat(), ctx(), false);
    assert.match(v.checks[0]!.detail, /1 change\(s\) failed: unity_blockout: Unity is closed/);
    assert.deepEqual(errorLines("Build ok, 0 errors\nNullReferenceException at Foo"), ["NullReferenceException at Foo"]);
  });

  test("verifier compile baseline: old errors are ignored, new ones fail, duplicates are not new", async () => {
    const ok: EngineChange[] = [{ tool: "unity_blockout", input: {}, ok: true, output: "Placed 4" }];
    const oldErr = "Assets/Old.cs(5,1): error CS1002: ; expected";
    // Old errors only → pass with the older-errors note.
    const oldOnly = chat().map((t) => (t.spec.name === "unity_console" ? { ...t, run: async () => ({ output: `${oldErr}\n0 warnings` }) } : t));
    let v = await verifyChanges(ENGINE_AGENT_DEFS.level, ok, oldOnly, ctx(), false, [oldErr]);
    const compileOld = v.checks.find((c) => c.step === "compile")!;
    assert.equal(compileOld.ok, true, "errors already present before the step do not fail verification");
    assert.match(compileOld.detail, /older error\(s\) already there/);
    assert.match(compileOld.detail, /no new errors/);
    // A brand-new error → fail, and the older count is still reported.
    const newErr = "Assets/New.cs(8,1): error CS0103: name does not exist";
    const mixed = chat().map((t) => (t.spec.name === "unity_console" ? { ...t, run: async () => ({ output: `${oldErr}\n${newErr}` }) } : t));
    v = await verifyChanges(ENGINE_AGENT_DEFS.level, ok, mixed, ctx(), false, [oldErr]);
    const compileMixed = v.checks.find((c) => c.step === "compile")!;
    assert.equal(compileMixed.ok, false, "a new error after the step fails verification");
    assert.match(compileMixed.detail, /CS0103/);
    assert.match(compileMixed.detail, /older error\(s\) already there/);
    // The same message appearing twice after the step is still one known error, not new.
    const dup = chat().map((t) => (t.spec.name === "unity_console" ? { ...t, run: async () => ({ output: `${oldErr}\n${oldErr}` }) } : t));
    v = await verifyChanges(ENGINE_AGENT_DEFS.level, ok, dup, ctx(), false, [oldErr]);
    const compileDup = v.checks.find((c) => c.step === "compile")!;
    assert.equal(compileDup.ok, true, "duplicates of a baseline error are not treated as new");
    assert.match(compileDup.detail, /no new errors/);
  });

test("verifier retry: a failed check goes back to the same agent once, then the result is reported as it is", async () => {
  const bad: VerifyCheck[] = [{ step: "compile", ok: false, detail: "error CS1002" }];
  const good: VerifyCheck[] = [{ step: "compile", ok: true, detail: "no errors" }];
  const events: string[] = [];
  let retries = 0;
  let fixed = await runVerified({ run: async () => "first", retry: async (f) => (retries++, assert.match(f, /CS1002/), "second"), verify: async () => (retries ? good : bad), emit: (e) => events.push(e.type) });
  assert.deepEqual([fixed.report, fixed.retried, retries], ["second", true, 1]);
  assert.deepEqual(events, ["verify", "retry", "verify", "end"]);
  fixed = await runVerified({ run: async () => "a", retry: async () => (retries++, "b"), verify: async () => bad, emit: () => undefined });
  assert.deepEqual([fixed.report, fixed.retried, retries], ["b", true, 2], "only one retry, the failure stays");
  fixed = await runVerified({ run: async () => "a", retry: async () => (retries++, "b"), verify: async () => good, emit: () => undefined });
  assert.equal(fixed.retried, false);
  fixed = await runVerified({ run: async () => "denied", retry: async () => (retries++, "b"), verify: async () => bad, emit: () => undefined, canRetry: () => false });
  assert.deepEqual([fixed.report, fixed.retried, retries], ["denied", false, 2], "nothing ran (a denial): not asked again");
  assert.match(failureNote(bad), /- compile: error CS1002/);
});

test("router hand-off: engine_agent runs the level agent through delegate, verifies, retries once and returns the contract", async () => {
  // The first block-out leaves a compile error in the console; the second (after the verifier's note) clears it.
  // Clean before the first step, so the error is new after it (the verifier only fails on new errors).
  let console = "0 errors";
  let placed = 0;
  const tools = chat().map((t) =>
    t.spec.name === "unity_blockout" ? { ...t, run: async () => (placed++, (console = placed >= 2 ? "0 errors" : "error CS0103: name does not exist"), { output: "Placed 4 objects under Blockout (Assets/Scenes/Arena.unity)" }) } :
    t.spec.name === "unity_console" ? { ...t, run: async () => ({ output: console }) } : t,
  );
  guardDirect(tools);
  const model: ModelTurn = async (req) =>
    req.messages.at(-1)?.role === "user"
      ? { text: "", toolCalls: [{ id: `c${placed}`, name: "unity_blockout", arguments: { items: [] } }] }
      : { text: "Made the arena.\n- [x] layout: grid\n- [x] blockout: placed", toolCalls: [] };
  const runs = new HelperRuns({ limit: () => 2 });
  const o = { tools: () => tools, currentModel: () => "m", turnFor: () => model, models: () => ["m"], runs, chatId: "c1", approve: async () => ({ decision: "allow" as const }) };
  const [t] = engineAgentTools(o);
  assert.equal(t!.spec.name, "engine_agent");
  await assert.rejects(tools.find((x) => x.spec.name === "unity_blockout")!.run({}, ctx()), /engine_agent/, "the chat cannot place it itself");
  const r = await t!.run({ job: "Block out a small arena level", engine: "unity", constraints: ["phones"] }, ctx());
  assert.equal(placed, 2, "the verifier sent it back to the agent once");
  assert.match(r.output, /verification passed after one retry/);
  const contract = JSON.parse(r.output.split("\n")[1]!) as { agent: string; artifacts: string[]; verification: VerifyCheck[]; retried: boolean };
  assert.equal(contract.agent, "level");
  assert.ok(contract.artifacts.includes("Assets/Scenes/Arena.unity"));
  assert.equal(contract.retried, true);
  assert.equal(r.surface?.kind, ENGINE_AGENT_KIND);
  const card = r.surface!.data as EngineAgentCard;
  assert.equal(card.state, "done");
  assert.equal(card.engine, "unity");
  assert.ok(card.steps.some((s) => s.startsWith("unity_blockout")));
  await assert.rejects(t!.run({ job: "write a poem" }, ctx()), /No agent fits/);
});

test("no engine tools in the chat: no engine_agent tool", () => {
  assert.deepEqual(engineAgentTools({ tools: () => [tool("read_file", "read")], currentModel: () => "m", turnFor: () => (async () => ({ text: "", toolCalls: [] })) as ModelTurn, models: () => [] }), []);
});
