import { test } from "node:test";
import assert from "node:assert/strict";
import { reduceEngineAgent } from "@kesher/shared";
import { cardState, checkMark, engineAgentFromResult } from "./engine-agent-surface.js";
import { BUILT_IN, findSurface, itemFromResult, loadSurfaceReaders, resultExtra } from "./surfaces.js";

// The readers (what each tool step made) load on first use in the app; load them before the tests read results.
await loadSurfaceReaders();

const card = () => {
  let s = reduceEngineAgent(undefined, { type: "start", agent: "materials", engine: "godot", job: "Stone floor material" });
  s = reduceEngineAgent(s, { type: "verify", checks: [{ step: "readback", ok: true, detail: "1 change" }, { step: "compile", ok: true, detail: "no errors" }, { step: "screenshot", ok: true, skipped: true, detail: "off" }] });
  return reduceEngineAgent(s, { type: "end", report: "Done" })!;
};

test("engine agent surface: an engine_agent step makes the step card; the phone views and asks", () => {
  const extra = { surface: { kind: "engine-agent", data: card() } };
  const it = engineAgentFromResult("engine_agent", true, extra);
  assert.equal(it?.kind, "engine-agent");
  assert.equal(engineAgentFromResult("engine_agent", false, extra), undefined);
  assert.equal(engineAgentFromResult("flight_prices", true, extra), undefined);
  assert.equal(findSurface("engine-agent")?.phone, "view+ask");
  assert.equal(itemFromResult(BUILT_IN, "engine_agent", true, "", resultExtra({ surface: extra.surface }))?.surface, "engine-agent");
});

test("engine agent card: marks and the headline in both languages", () => {
  const d = card();
  assert.deepEqual(d.verification.map(checkMark), ["✓", "✓", "–"]);
  assert.deepEqual(cardState(d, false), { text: "Verified ✓", tone: "ok" });
  assert.equal(cardState({ ...d, state: "failed", retried: true }, true).tone, "bad");
  assert.match(cardState({ ...d, state: "failed", retried: true }, false).text, /after one retry/);
});
