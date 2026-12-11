import assert from "node:assert/strict";
import { test } from "node:test";
import { ASK_ANSWERS_MAX, askAnswerLine, askAnswerVia, askAnswersText, cleanAskAnswers } from "./ask-answers.js";

const now = Date.UTC(2026, 11, 11, 12, 0);

test("via: the watch only with a paired key, ntfy by name, else phone or other", () => {
  assert.equal(askAnswerVia("watch", true), "watch");
  assert.equal(askAnswerVia("watch", false), "other");
  assert.equal(askAnswerVia("ntfy", false), "ntfy");
  assert.equal(askAnswerVia(undefined, true), "phone");
  assert.equal(askAnswerVia("<script>", false), "other");
});

test("clean keeps well-formed, recent answers, newest first", () => {
  const list = cleanAskAnswers(
    [
      { at: now - 1000, kind: "approve", via: "watch", risk: "normal", title: "Run npm test", ok: true, device: "Pixel" },
      { at: now, kind: "deny", via: "phone", risk: "high", title: "x".repeat(200), ok: false },
      { at: now - 40 * 86_400_000, kind: "deny", via: "phone", risk: "normal", title: "old", ok: true },
      { at: now, kind: "hack", via: "phone", title: "bad kind" },
      { at: now, kind: "deny", via: "moon", title: "bad via" },
      null,
      "text",
    ],
    now,
  );
  assert.equal(list.length, 2);
  assert.equal(list[0]!.kind, "deny");
  assert.equal(list[0]!.title.length, 80);
  assert.equal(list[0]!.ok, false);
  assert.equal(list[1]!.device, "Pixel");
  assert.deepEqual(cleanAskAnswers({}, now), []);
  const many = Array.from({ length: 80 }, (_, i) => ({ at: now - i, kind: "run", via: "ntfy", title: "", ok: true }));
  assert.equal(cleanAskAnswers(many, now).length, ASK_ANSWERS_MAX);
});

test("lines in Hebrew and English", () => {
  assert.equal(askAnswerLine({ kind: "approve", via: "watch", ok: true }, "en"), "Approved from the watch");
  assert.equal(askAnswerLine({ kind: "approve", via: "watch", ok: true }, "he"), "אושר מהשעון");
  assert.match(askAnswerLine({ kind: "stop", via: "phone", ok: false }, "en"), /already answered/);
  assert.match(askAnswersText([]), /No asks/);
  const text = askAnswersText([{ at: now, kind: "deny", via: "watch", risk: "high", title: "rm -rf build", ok: true, device: "Pixel" }]);
  assert.match(text, /2026-12-11 12:00 UTC: Denied from the watch \(Pixel\) \[high risk\]: rm -rf build/);
});
