import { test } from "node:test";
import assert from "node:assert/strict";
import { EXPOSURE_AREAS, type ExposureStatus } from "@kesher/shared";
import { CONNECTOR_TOOLS_KIND, areaRows, connectorToolsFromResult, isGameDevPreset, logText, shouldPoll, stateText } from "./connector-tools-view.js";
import { BUILT_IN } from "./surfaces.js";

const status = (over: Partial<ExposureStatus> = {}): ExposureStatus => ({
  connectorOn: true,
  areas: EXPOSURE_AREAS.map((a) => ({ id: a.id, on: !a.changesFiles, defaultOn: !a.changesFiles, changesFiles: a.changesFiles, tools: 2 })),
  pending: [], recent: [], log: [], ...over,
});

test("every area has a row with words in both languages and a hint that says why the switch starts where it does", () => {
  const he = areaRows(status(), true);
  const en = areaRows(status(), false);
  assert.equal(he.length, EXPOSURE_AREAS.length);
  for (const r of he) assert.match(r.about + r.title, /[֐-׿]/, r.id);
  for (const r of en) assert.match(r.about, /[A-Za-z]/, r.id);
  assert.match(en.find((r) => r.id === "pictures")!.hint, /starts off/);
  assert.match(en.find((r) => r.id === "design")!.hint, /starts on/);
});

test("the game dev preset is recognised only when exactly its areas are on", () => {
  const preset = status({ areas: status().areas.map((a) => ({ ...a, on: ["design", "3d", "sound", "pictures", "engines"].includes(a.id) })) });
  assert.equal(isGameDevPreset(preset), true);
  assert.equal(isGameDevPreset(status()), false);
});

test("the log and job words exist in Hebrew and English; the page polls only while something waits or runs", () => {
  assert.match(logText({ at: 1, tool: "make_3d", area: "3d", result: "approval" }, true), /מחכה לאישור/);
  assert.match(logText({ at: 1, tool: "make_3d", area: "3d", result: "refused", note: "area off" }, false), /refused \(area off\)/);
  assert.equal(stateText("awaiting_approval", false), "Waiting for your yes");
  assert.match(stateText("done", true), /[֐-׿]/);
  assert.equal(shouldPoll(undefined), false);
  assert.equal(shouldPoll(status()), false);
  assert.equal(shouldPoll(status({ pending: [{ jobId: "xj-1", tool: "t", area: "3d", state: "awaiting_approval", startedAt: 1 }] })), true);
  assert.equal(shouldPoll(status({ recent: [{ jobId: "xj-1", tool: "t", area: "3d", state: "running", startedAt: 1 }] })), true);
});

test("the chat tool makes a connector-tools item; the surface is registered with the tool", () => {
  const item = connectorToolsFromResult("connector_tools_status", true, { surface: { kind: CONNECTOR_TOOLS_KIND, data: { at: 5 } } });
  assert.equal(item?.id, "connector-tools-5");
  assert.equal(connectorToolsFromResult("connector_tools_status", false, { surface: { kind: CONNECTOR_TOOLS_KIND, data: { at: 5 } } }), undefined);
  assert.equal(connectorToolsFromResult("other", true, { surface: { kind: CONNECTOR_TOOLS_KIND, data: { at: 5 } } }), undefined);
  const s = BUILT_IN.find((x) => x.id === "connector-tools");
  assert.deepEqual(s?.tools, ["connector_tools_status"]);
  assert.equal(s?.phone, "edit");
});
