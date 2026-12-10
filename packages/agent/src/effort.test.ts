import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolSpec } from "@kesher/shared";
import { EffortCalibrator, calibratedTurn, effortTurn, verifyTurn, type TurnResult } from "./effort.js";
import type { ModelTurn } from "./session.js";

const tools: ToolSpec[] = [{ name: "read_file", description: "", inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } } }];
const call = (args: Record<string, unknown>, name = "read_file") => ({ id: "1", name, arguments: args });
const good: TurnResult = { text: "ok", toolCalls: [] };

test("verifier: accepts a good answer and a valid call", () => {
  assert.equal(verifyTurn(good, tools).ok, true);
  assert.equal(verifyTurn({ text: "", toolCalls: [call({ path: "a" })] }, tools).ok, true);
});

test("verifier: refuses cut-off, empty, unknown tool, missing and mistyped arguments", () => {
  const why = (t: TurnResult) => { const v = verifyTurn(t, tools); return v.ok ? "ok" : v.reason; };
  assert.equal(why({ ...good, truncated: true }), "truncated");
  assert.equal(why({ text: "  ", toolCalls: [] }), "empty");
  assert.match(why({ text: "", toolCalls: [call({}, "nope")] }), /unknown tool/);
  assert.match(why({ text: "", toolCalls: [call({})] }), /missing path/);
  assert.match(why({ text: "", toolCalls: [call({ path: 3 })] }), /not string/);
});

test("calibrator: low until enough samples, high once low keeps failing, low again after passes", () => {
  const c = new EffortCalibrator(10, 4, 0.4);
  for (let i = 0; i < 3; i++) c.record("k", false);
  assert.equal(c.startLevel("k"), "low", "too few samples");
  c.record("k", false);
  assert.equal(c.startLevel("k"), "high");
  for (let i = 0; i < 10; i++) c.record("k", true);
  assert.equal(c.startLevel("k"), "low", "the window forgot the old failures");
  assert.deepEqual(c.stats("k"), { samples: 10, failed: 0 });
});

test("calibratedTurn: a passing low answer is streamed once; a failing one re-runs at high", async () => {
  const levels: string[] = [];
  const model = (answers: Record<string, TurnResult>): ((l: "off" | "low" | "high") => ModelTurn) => (level) => async (_r, _s, onText) => {
    levels.push(level); onText(`${level};`); return answers[level]!;
  };
  const c = new EffortCalibrator();
  const reruns: string[] = [];
  const run = async (answers: Record<string, TurnResult>) => {
    const out: string[] = [];
    const turn = calibratedTurn({ forLevel: model(answers), calibrator: c, key: "k", onRerun: (r) => reruns.push(r) });
    await turn({ messages: [], tools }, new AbortController().signal, (d) => out.push(d));
    return out.join("");
  };
  assert.equal(await run({ low: good, high: good }), "low;");
  assert.deepEqual(levels, ["low"]);
  assert.equal(await run({ low: { text: "", toolCalls: [] }, high: good }), "high;", "failed low text is not shown");
  assert.deepEqual(levels, ["low", "low", "high"]);
  assert.deepEqual(reruns, ["empty"]);
  assert.deepEqual(c.stats("k"), { samples: 2, failed: 1 });
});

test("calibratedTurn: starts at high where low keeps failing (no wasted low attempt)", async () => {
  const c = new EffortCalibrator(10, 2, 0.4);
  c.record("k", false); c.record("k", false);
  const levels: string[] = [];
  const turn = calibratedTurn({ forLevel: (l) => async () => { levels.push(l); return good; }, calibrator: c, key: "k" });
  await turn({ messages: [], tools }, new AbortController().signal, () => {});
  assert.deepEqual(levels, ["high"]);
});

test("effortTurn: off or unsupported calls the plain turn untouched; on calibrates", async () => {
  const seen: string[] = [];
  const plain: ModelTurn = async () => { seen.push("plain"); return good; };
  const forLevel = (level: "off" | "low" | "high"): ModelTurn => async () => { seen.push(level); return level === "low" ? { text: "", toolCalls: [] } : good; };
  let on = false;
  let supported = true;
  const turn = effortTurn({ enabled: () => on, supported: () => supported, plain, forLevel, calibrator: new EffortCalibrator(), keyFor: () => "k" });
  const run = () => turn({ messages: [], tools: [] }, new AbortController().signal, () => undefined);
  await run();
  on = true; supported = false;
  await run();
  assert.deepEqual(seen, ["plain", "plain"], "off by default and never for a provider without an effort field");
  supported = true;
  await run();
  assert.deepEqual(seen.slice(2), ["low", "high"], "an empty low answer re-runs at high");
});
