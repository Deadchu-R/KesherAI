import test from "node:test";
import assert from "node:assert/strict";
import { majorMinor, unrealMcpAtLeast, unrealMcpGate } from "./unreal-mcp.js";

test("majorMinor reads the first two numbers and rejects build ids", () => {
  assert.equal(majorMinor("5.8"), "5.8");
  assert.equal(majorMinor("5.8.4"), "5.8");
  assert.equal(majorMinor("4.27"), "4.27");
  assert.equal(majorMinor("++UE5+CL-38970403"), null);
  assert.equal(majorMinor(""), null);
});

test("unrealMcpAtLeast is true for 5.8 and newer, false for older and unknown", () => {
  assert.equal(unrealMcpAtLeast("5.8"), true);
  assert.equal(unrealMcpAtLeast("5.8.4"), true);
  assert.equal(unrealMcpAtLeast("5.9"), true);
  assert.equal(unrealMcpAtLeast("6.0"), true);
  assert.equal(unrealMcpAtLeast("5.7"), false);
  assert.equal(unrealMcpAtLeast("4.27"), false);
  assert.equal(unrealMcpAtLeast("cl-38970403"), false);
});

test("the gate splits installed engines and names the supported ones in the message", () => {
  const g = unrealMcpGate([
    { version: "5.8", kind: "launcher" },
    { version: "5.6", kind: "launcher" },
    { version: "cl-38970403", kind: "source" },
  ]);
  assert.equal(g.min, "5.8");
  assert.equal(g.anySupported, true);
  assert.deepEqual(
    g.engines.map((e) => e.mcp),
    [true, false, false],
  );
  assert.match(g.messageEn, /5\.8\+ runs its own MCP server/);
  assert.match(g.messageEn, /with 5\.8 installed/);
  assert.match(g.messageEn, /Older engines \(5\.6, cl-38970403\)/);
});

test("the gate says so when no engine is new enough", () => {
  const g = unrealMcpGate([{ version: "5.6", kind: "launcher" }]);
  assert.equal(g.anySupported, false);
  assert.match(g.messageEn, /No Unreal 5\.8\+ engine found \(installed: 5\.6\)/);
  assert.match(g.messageEn, /bridge plugin/);
});

test("the gate works with no engines found", () => {
  const g = unrealMcpGate([]);
  assert.equal(g.anySupported, false);
  assert.match(g.messageEn, /no engines found/);
});