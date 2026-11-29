import { test } from "node:test";
import assert from "node:assert/strict";
import { askJson, JSON_REPAIR_NOTE, parseJsonAnswer } from "./ask-json.js";
import type { AskJson } from "./tool-router.js";

/** A fake model that answers from a list and records each call's system prompt and options. */
function fake(answers: Array<string | Error>): { ask: AskJson; calls: Array<{ system: string; strict?: boolean }> } {
  const calls: Array<{ system: string; strict?: boolean }> = [];
  const ask: AskJson = async (system, _user, _schema, _signal, opts) => {
    calls.push({ system, ...(opts?.strict ? { strict: true } : {}) });
    const a = answers.shift() ?? "";
    if (a instanceof Error) throw a;
    return a;
  };
  return { ask, calls };
}

const schema = { type: "object" };
const signal = () => new AbortController().signal;

test("parseJsonAnswer: plain, fenced, wrapped in text; broken is undefined", () => {
  assert.deepEqual(parseJsonAnswer('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonAnswer('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonAnswer('Here: {"a":1} ok'), { a: 1 });
  assert.equal(parseJsonAnswer('{"a":'), undefined);
  assert.equal(parseJsonAnswer(""), undefined);
  assert.equal(parseJsonAnswer(undefined), undefined);
});

test("askJson: a good first answer needs no retry", async () => {
  const f = fake(['{"route":"quick"}']);
  assert.deepEqual(await askJson(f.ask, "sys", "u", schema, signal()), { route: "quick" });
  assert.equal(f.calls.length, 1);
});

test("askJson: a broken answer is retried once with the grammar forced and the repair note", async () => {
  const f = fake(['{"route":', '{"route":"big"}']);
  assert.deepEqual(await askJson(f.ask, "sys", "u", schema, signal()), { route: "big" });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1]!.strict, true);
  assert.ok(f.calls[1]!.system.endsWith(JSON_REPAIR_NOTE));
});

test("askJson: broken twice gives undefined (the caller's fallback), never a third call", async () => {
  const f = fake(["nope", "still nope", '{"ok":true}']);
  assert.equal(await askJson(f.ask, "sys", "u", schema, signal()), undefined);
  assert.equal(f.calls.length, 2);
});

test("askJson: an answer that fails the caller's check counts as broken", async () => {
  const f = fake(['{"route":"weird"}', '{"route":"quick"}']);
  assert.deepEqual(await askJson(f.ask, "s", "u", schema, signal(), (v) => (v as { route?: string }).route === "quick"), { route: "quick" });
});

test("askJson: a failed call or a fired signal is not retried", async () => {
  const f = fake([new Error("engine down"), '{"a":1}']);
  assert.equal(await askJson(f.ask, "s", "u", schema, signal()), undefined);
  assert.equal(f.calls.length, 1);
  const ctl = new AbortController();
  const g = fake(["bad", '{"a":1}']);
  const ask: AskJson = async (...a) => {
    const r = await g.ask(...a);
    ctl.abort();
    return r;
  };
  assert.equal(await askJson(ask, "s", "u", schema, ctl.signal), undefined);
  assert.equal(g.calls.length, 1);
});
