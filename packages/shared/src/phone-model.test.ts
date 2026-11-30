import { test } from "node:test";
import assert from "node:assert/strict";
import type { ChatBoardTask } from "./hub-task-chat.js";
import { BENCH_PROMPTS, benchSummary, boardStateOf, parsePhoneModelUse, phoneModelState, phonePrompt, phoneTaskChat, PHONE_MODEL_PROMPT_CHARS, shouldUsePhoneModel } from "./phone-model.js";

const BOARD: ChatBoardTask[] = [
  { taskId: "r-1", title: "Fix the hub page", state: "waiting", executor: "antigravity" },
  { taskId: "r-2", title: "Write the docs", state: "running", executor: "local" },
];

test("phoneModelState: known states pass, anything else is unsupported", () => {
  assert.equal(phoneModelState({ status: "ready" }), "ready");
  assert.equal(phoneModelState({ status: "downloading" }), "downloading");
  assert.equal(phoneModelState({ status: "downloadable" }), "downloadable");
  assert.equal(phoneModelState({ status: "weird" }), "unsupported");
  assert.equal(phoneModelState(undefined), "unsupported");
});

test("shouldUsePhoneModel: offline by default, always, off, and never when not ready", () => {
  assert.equal(parsePhoneModelUse(null), "offline");
  assert.equal(parsePhoneModelUse("always"), "always");
  assert.equal(shouldUsePhoneModel("offline", false, "ready"), true);
  assert.equal(shouldUsePhoneModel("offline", true, "ready"), false);
  assert.equal(shouldUsePhoneModel("always", true, "ready"), true);
  assert.equal(shouldUsePhoneModel("off", false, "ready"), false);
  assert.equal(shouldUsePhoneModel("always", false, "downloading"), false);
});

test("phonePrompt keeps the newest turns that fit and ends with the new message", () => {
  const long = Array.from({ length: 50 }, (_, i) => ({ role: (i % 2 ? "assistant" : "user") as "user" | "assistant", text: `turn ${i} ${"x".repeat(400)}` }));
  const p = phonePrompt("Be short.", long, "hello");
  assert.ok(p.length <= PHONE_MODEL_PROMPT_CHARS);
  assert.ok(p.startsWith("Be short."));
  assert.ok(p.includes("turn 49"));
  assert.ok(!p.includes("turn 0 "));
  assert.ok(p.endsWith("User: hello\nAssistant:"));
});

test("phoneTaskChat maps the answer to the fixed action list and refuses unknown tasks", () => {
  const c = phoneTaskChat(BOARD, "skip the hub task");
  assert.ok(c.prompt.includes("Fix the hub page"));
  const r = c.read('{"reply":"ok","actions":[{"op":"skip","id":1},{"op":"skip","id":9},{"op":"rm -rf","id":1}]}');
  assert.equal(r.reply, "ok");
  assert.deepEqual(r.actions.map((a) => a.op), ["skip"]);
  assert.ok(r.refused >= 1);
  // Not JSON: the text is shown, nothing is proposed.
  const plain = c.read("The hub task is waiting.");
  assert.equal(plain.actions.length, 0);
  assert.equal(plain.reply, "The hub task is waiting.");
});

test("boardStateOf maps the page's states to the task chat's", () => {
  assert.equal(boardStateOf("waiting-run"), "waiting");
  assert.equal(boardStateOf("deferred"), "deferred-quota");
  assert.equal(boardStateOf("running"), "running");
  assert.equal(boardStateOf("cancelled"), "skipped");
});

test("benchSummary: median first text, characters a second, heat and battery", () => {
  assert.ok(BENCH_PROMPTS.some((p) => p.lang === "he"));
  const s = benchSummary(
    [
      { id: "a", firstMs: 300, totalMs: 1000, chars: 50, ok: true },
      { id: "b", firstMs: 900, totalMs: 1000, chars: 50, ok: false },
      { id: "c", firstMs: 500, totalMs: 2000, chars: 100, ok: true },
    ],
    { tempC: 30, percent: 80 },
    { tempC: 31.5, percent: 79 },
  );
  assert.deepEqual(s, { runs: 3, firstMs: 500, charsPerSec: 50, ok: 2, heatC: 1.5, batteryPct: 1 });
  assert.deepEqual(benchSummary([]), { runs: 0, firstMs: 0, charsPerSec: 0, ok: 0 });
});
