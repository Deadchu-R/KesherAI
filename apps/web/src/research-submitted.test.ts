import test from "node:test";
import assert from "node:assert/strict";
import { deepStepsHint, submittedLine } from "./research-submitted.js";

test("submitted line: nothing until done, then report and task counts", () => {
  assert.equal(submittedLine({ status: "sent" }, false), undefined);
  assert.equal(submittedLine({ status: "done", file: "a.md", tasks: [1, 2] }, false), "Submitted: report saved · 2 tasks on the board");
  assert.equal(submittedLine({ status: "done", file: "a.md", tasks: [1] }, false), "Submitted: report saved · 1 task on the board");
  assert.equal(submittedLine({ status: "done" }, false), "Submitted: received · no new tasks");
  assert.equal(submittedLine({ status: "done", file: "a", tasks: [1], needsRoee: [1] }, true), "הוגש: הדוח נשמר · 1 משימות בלוח · 1 מחכות לך");
});

test("deep steps hint names the regular chat in both languages", () => {
  assert.match(deepStepsHint(false), /regular Gemini chat.*not the Deep Research chat/);
  assert.match(deepStepsHint(true), /צ'אט רגיל.*לא בצ'אט ה-Deep Research/);
});
