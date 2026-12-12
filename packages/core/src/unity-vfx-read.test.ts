import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseVfxOpScript } from "./unity-vfx-read.js";

describe("parseVfxOpScript", () => {
  it("parses valid commands with arguments", () => {
    const script = [
      "clone_template Assets/VFX/Templates/Fire.vfx",
      "add_context Spawn VFXBasicSpawner",
      "set_slot ctx1 slotA 42",
      "link ctx1 ctx2",
      "compile",
    ].join("\n");
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 0);
    assert.equal(result.ops.length, 5);
    assert.equal(result.ops[0]?.name, "clone_template");
    assert.deepEqual(result.ops[0]?.args, ["Assets/VFX/Templates/Fire.vfx"]);
    assert.equal(result.ops[1]?.name, "add_context");
    assert.deepEqual(result.ops[1]?.args, ["Spawn", "VFXBasicSpawner"]);
    assert.equal(result.ops[2]?.name, "set_slot");
    assert.deepEqual(result.ops[2]?.args, ["ctx1", "slotA", "42"]);
    assert.equal(result.ops[3]?.name, "link");
    assert.deepEqual(result.ops[3]?.args, ["ctx1", "ctx2"]);
    assert.equal(result.ops[4]?.name, "compile");
    assert.deepEqual(result.ops[4]?.args, []);
  });

  it("skips blank lines and comments without reporting errors", () => {
    const script = [
      "# header comment",
      "",
      "// another comment",
      "add_block ctx1 SetPosition",
      "   ",
    ].join("\n");
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 0);
    assert.equal(result.ops.length, 5);
    assert.equal(result.ops[0]?.name, undefined);
    assert.equal(result.ops[1]?.name, undefined);
    assert.equal(result.ops[2]?.name, undefined);
    assert.equal(result.ops[3]?.name, "add_block");
    assert.equal(result.ops[4]?.name, undefined);
  });

  it("reports unknown commands as errors", () => {
    const script = "bad_command arg1 arg2\nadd_operator ctx1 Add";
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]?.line, 1);
    assert.ok(result.errors[0]?.error?.includes("Unknown command"));
    assert.equal(result.ops[1]?.name, "add_operator");
    assert.equal(result.ops[1]?.error, undefined);
  });

  it("reports missing arguments as errors", () => {
    const script = "add_context\nlink a b";
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]?.line, 1);
    assert.ok(result.errors[0]?.error?.includes("requires at least one argument"));
    assert.equal(result.ops[1]?.error, undefined);
  });

  it("reports extra arguments on compile as errors", () => {
    const script = "compile extra";
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]?.line, 1);
    assert.ok(result.errors[0]?.error?.includes("compile takes no arguments"));
  });

  it("handles quoted arguments with spaces", () => {
    const script = 'add_parameter "My Param" float 1.0';
    const result = parseVfxOpScript(script);
    assert.equal(result.errors.length, 0);
    assert.equal(result.ops[0]?.name, "add_parameter");
    assert.deepEqual(result.ops[0]?.args, ["My Param", "float", "1.0"]);
  });

  it("preserves line numbers across mixed content", () => {
    const script = "# start\n\nadd_context Spawn VFXBasicSpawner\n// mid\nbad_cmd\ncompile";
    const result = parseVfxOpScript(script);
    assert.equal(result.ops.length, 6);
    assert.equal(result.ops[0]?.line, 1);
    assert.equal(result.ops[1]?.line, 2);
    assert.equal(result.ops[2]?.line, 3);
    assert.equal(result.ops[3]?.line, 4);
    assert.equal(result.ops[4]?.line, 5);
    assert.equal(result.ops[5]?.line, 6);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0]?.line, 5);
  });
});