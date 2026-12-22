import test from "node:test";
import assert from "node:assert/strict";
import { unrealMcpGateText, type UnrealMcpGate } from "./unreal-mcp-view.js";

const g: UnrealMcpGate = {
  min: "5.8",
  engines: [
    { version: "5.8", kind: "launcher", mcp: true },
    { version: "5.6", kind: "launcher", mcp: false },
  ],
  messageEn: "Unreal 5.8+ runs its own MCP server: with 5.8 installed. Older engines (5.6) use the bridge plugin.",
  anySupported: true,
};

test("the Hebrew card names the 5.8+ engines and the older ones' bridge", () => {
  const t = unrealMcpGateText(g, true);
  assert.equal(t.title, "שרת MCP של Unreal");
  assert.match(t.message, /5\.8 ומעלה/);
  assert.match(t.message, /5\.8 מותקן/);
  assert.match(t.message, /ישנים \(5\.6\)/);
});

test("the Hebrew card says so when nothing is new enough", () => {
  const t = unrealMcpGateText({ ...g, engines: [{ version: "5.6", kind: "launcher", mcp: false }], anySupported: false }, true);
  assert.match(t.message, /לא נמצא מנוע Unreal 5\.8 ומעלה \(מותקן: 5\.6\)/);
});

test("English uses the core's message", () => {
  assert.equal(unrealMcpGateText(g, false).message, g.messageEn);
  assert.equal(unrealMcpGateText(g, false).title, "Unreal MCP");
});