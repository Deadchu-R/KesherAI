import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPOSURE_AREAS, GAME_DEV_PRESET, areaIsOn, checkToolArgs, cleanAreaSwitches, exposureAreaOf, exposureJobData, jobEnded } from "./tool-exposure.js";

test("a tool joins an area by its name; script-running tools and everything else join none", () => {
  const cases: Record<string, string | undefined> = {
    generate_image: "pictures", make_pbr_texture: "pictures", generate_video: "video", make_3d: "3d", model_bones: "3d",
    make_music: "sound", transcribe_audio: "sound", piano_roll: "sound", unity_blockout: "engines", unreal_compile: "engines", godot_scene: "engines", game_texture_audit: "engines",
    design_canvas_status: "design", level_check: "design", study_due: "study",
    unity_script_eval: undefined, unreal_python: undefined, godot_run_script: undefined, unity_command: undefined,
    run_command: undefined, write_file: undefined, computer_screenshot: "computer", browser_click: undefined, read_file: undefined,
  };
  for (const [name, area] of Object.entries(cases)) assert.equal(exposureAreaOf(name), area, name);
});

test("areas that change files start off, read-only ones start on, and a saved switch wins", () => {
  for (const a of EXPOSURE_AREAS) assert.equal(areaIsOn(a.id, undefined), !a.changesFiles, a.id);
  assert.equal(areaIsOn("pictures", { pictures: true }), true);
  assert.equal(areaIsOn("design", { design: false }), false);
  assert.equal(areaIsOn("nothing", { nothing: true }), false);
});

test("saved switches keep only known areas with a boolean; the game dev preset names real areas", () => {
  assert.deepEqual(cleanAreaSwitches({ design: true, pictures: "yes", evil: true, video: false }), { design: true, video: false });
  assert.deepEqual(cleanAreaSwitches(null), {});
  for (const id of GAME_DEV_PRESET) assert.ok(EXPOSURE_AREAS.some((a) => a.id === id), id);
});

test("arguments are checked against the tool's schema: required, type, enum, length, unknown keys", () => {
  const schema = { type: "object", properties: { prompt: { type: "string", maxLength: 5 }, n: { type: "integer" }, mode: { type: "string", enum: ["a", "b"] } }, required: ["prompt"], additionalProperties: false };
  assert.equal(checkToolArgs(schema, { prompt: "hi", n: 2, mode: "a" }), undefined);
  assert.match(checkToolArgs(schema, {})!, /"prompt" is required/);
  assert.match(checkToolArgs(schema, { prompt: 3 })!, /must be string/);
  assert.match(checkToolArgs(schema, { prompt: "toolong" })!, /longer than 5/);
  assert.match(checkToolArgs(schema, { prompt: "x", n: 1.5 })!, /must be integer/);
  assert.match(checkToolArgs(schema, { prompt: "x", mode: "c" })!, /one of: a, b/);
  assert.match(checkToolArgs(schema, { prompt: "x", extra: 1 })!, /not an argument/);
  assert.match(checkToolArgs(schema, [1])!, /JSON object/);
  assert.match(checkToolArgs(undefined, { a: "x".repeat(25_000) })!, /too long/);
  assert.equal(checkToolArgs({ type: "object", properties: {} }, { anything: 1 }), undefined);
});

test("a job tells the client what to do next, by state", () => {
  const j = { jobId: "xj-1", tool: "t", area: "pictures", startedAt: 1 };
  assert.match(String(exposureJobData({ ...j, state: "awaiting_approval" }).next), /owner's yes/);
  assert.match(String(exposureJobData({ ...j, state: "running" }).next), /kesher_job/);
  assert.match(String(exposureJobData({ ...j, state: "denied" }).next), /Do not repeat/);
  assert.equal(jobEnded("running"), false);
  assert.equal(jobEnded("expired"), true);
});
