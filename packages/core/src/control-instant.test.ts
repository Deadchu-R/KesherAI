import { test } from "node:test";
import assert from "node:assert/strict";
import { instantCommand, parseMode, TakeOverWatch, DOUBLE_ESC_MS, TAKE_OVER_IDLE_MS } from "./control-instant.js";
import { parseTaskRequest } from "./control-task-rules.js";

test("instant commands: short known phrases in English and Hebrew; anything longer is planned", () => {
  assert.equal(instantCommand("Scroll down.")?.keys, "pagedown");
  assert.equal(instantCommand("גלול למעלה")?.keys, "pageup");
  assert.equal(instantCommand("go back")?.keys, "alt+left");
  assert.equal(instantCommand("רענן")?.keys, "f5");
  assert.equal(instantCommand("scroll down to the install button"), undefined);
  assert.equal(instantCommand("delete the file"), undefined);
});

test("modes: drive by default, dry-run and guide; anything else is refused in the request", () => {
  assert.equal(parseMode(undefined), "drive");
  assert.equal(parseMode("guide"), "guide");
  assert.equal(parseMode("yolo"), undefined);
  const r = parseTaskRequest({ goal: "open the library", mode: "dry-run" });
  assert.ok(!("error" in r) && r.mode === "dry-run");
  assert.ok(!("error" in parseTaskRequest({ goal: "x" })) && (parseTaskRequest({ goal: "x" }) as { mode?: string }).mode === undefined);
  assert.match((parseTaskRequest({ goal: "x", mode: "yolo" }) as { error: string }).error, /mode is/);
});

test("take over: Esc twice within the window stops once; input pauses until the user is idle", () => {
  const w = new TakeOverWatch();
  assert.equal(w.check(0), "go");
  w.event("input", 1000);
  assert.equal(w.check(1000 + TAKE_OVER_IDLE_MS - 1), "pause");
  assert.equal(w.check(1000 + TAKE_OVER_IDLE_MS), "go");
  w.event("esc", 10_000);
  w.event("esc", 10_000 + DOUBLE_ESC_MS + 1);
  assert.equal(w.check(10_000 + DOUBLE_ESC_MS + 1), "pause", "too far apart");
  w.event("esc", 10_000 + DOUBLE_ESC_MS + 50);
  assert.equal(w.check(10_000 + DOUBLE_ESC_MS + 50), "stop");
  assert.equal(w.check(10_000 + DOUBLE_ESC_MS + 50 + TAKE_OVER_IDLE_MS), "go", "stop is said once");
});
