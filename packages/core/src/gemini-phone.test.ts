import { test } from "node:test";
import assert from "node:assert/strict";
import { PhoneRunner, type PhoneDriver, type PhoneResearchSource, type PhoneScreen } from "./gemini-phone.js";

const ANSWER = "Answer. ".repeat(50);

function fakes(over: Partial<{ openScreen: PhoneScreen; deep: boolean }> = {}) {
  const log: string[] = [];
  const reader: PhoneResearchSource = {
    promptList: async () => ({ prompts: [{ id: 7, kind: "research", title: "t", prompt: "KesherAI#7 prompt", status: "not-sent", deep: over.deep === true }] }),
    markSent: async (id) => void log.push(`sent ${String(id)}`),
    savePhoneAnswer: async (id, text) => (log.push(`saved ${id} ${text.length}`), "line"),
  };
  const driver: PhoneDriver = {
    openGemini: async () => over.openScreen ?? "ok",
    paste: async (t) => (log.push(`paste ${t}`), "ok"),
    send: async () => "ok",
    waitForAnswer: async () => "ok",
    copyAnswer: async () => ({ screen: "ok", text: ANSWER }),
  };
  return { log, reader, driver };
}

test("a waiting simple research is sent to the phone and its answer is saved", async () => {
  const f = fakes();
  const r = await new PhoneRunner(f.reader, () => f.driver).run();
  assert.equal(r.status, "done");
  assert.deepEqual(r.steps.map((s) => s.name), ["pick", "open", "paste", "send", "wait", "copy", "save"]);
  assert.deepEqual(f.log, ["paste KesherAI#7 prompt", "sent 7", `saved 7 ${ANSWER.length}`]);
});

test("a sign-in screen stops the run and says so", async () => {
  const f = fakes({ openScreen: "sign-in" });
  const r = await new PhoneRunner(f.reader, () => f.driver).run();
  assert.equal(r.status, "stopped");
  assert.match(r.reason ?? "", /sign in/i);
  assert.deepEqual(f.log, []);
});

test("without phone control nothing happens, and Deep Research is left alone", async () => {
  const f = fakes();
  assert.match((await new PhoneRunner(f.reader, () => undefined).run()).reason ?? "", /not set up/);
  const d = fakes({ deep: true });
  const r = await new PhoneRunner(d.reader, () => d.driver).run(7);
  assert.equal(r.status, "stopped");
  assert.deepEqual(d.log, []);
});
