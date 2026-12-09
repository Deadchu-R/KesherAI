import { test } from "node:test";
import assert from "node:assert/strict";
import { depCardState, depPercent, onMissingDep, reportMissingDep } from "./dep-missing";

test("a missing part is reported to listeners by its installable id, and only real ids pass", () => {
  const seen: string[] = [];
  const stop = onMissingDep((id) => seen.push(id));
  reportMissingDep("dep-docx");
  reportMissingDep("../etc/passwd");
  reportMissingDep(undefined);
  reportMissingDep("image-model");
  stop();
  reportMissingDep("dep-sharp");
  assert.deepEqual(seen, ["dep-docx"]);
});

test("the card state follows the server's view: ready, installing, failed, or idle", () => {
  assert.equal(depCardState(null, false), "idle");
  assert.equal(depCardState({ ready: false, busy: false }, false), "idle");
  assert.equal(depCardState({ ready: false, busy: false }, true), "installing");
  assert.equal(depCardState({ ready: false, busy: true }, false), "installing");
  assert.equal(depCardState({ ready: false, busy: false, error: "x" }, false), "failed");
  assert.equal(depCardState({ ready: true, busy: true, error: "x" }, true), "ready");
});

test("progress is a whole percent between 0 and 100", () => {
  assert.deepEqual([undefined, 0, 0.456, 1.4, -1].map(depPercent), [0, 0, 46, 100, 0]);
});
