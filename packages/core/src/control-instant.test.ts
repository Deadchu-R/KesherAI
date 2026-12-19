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

test("yes/no: the first word decides, in English or Hebrew; anything else is no answer", async () => {
  const { readYesNo } = await import("./control-instant.js");
  assert.equal(readYesNo("Yes."), true);
  assert.equal(readYesNo(" no, it is fine"), false);
  assert.equal(readYesNo("כן"), true);
  assert.equal(readYesNo("Maybe"), undefined);
  assert.equal(readYesNo(""), undefined);
});

test("speech for the agent: a wake word or an instant command is; filler is not; the rest asks the quick model, and no answer means no", async () => {
  const { speechForAgent, withoutWakeWord } = await import("./control-instant.js");
  let asked = 0;
  const yes = async () => (asked++, true);
  assert.equal(await speechForAgent("Kesher, open notepad"), true);
  assert.equal(await speechForAgent("קשר תפתח את הדפדפן"), true);
  assert.equal(await speechForAgent("scroll down"), true);
  assert.equal(await speechForAgent("umm", yes), false);
  assert.equal(asked, 0, "the rules decided without the model");
  assert.equal(await speechForAgent("open the downloads folder", yes), true);
  assert.equal(await speechForAgent("open the downloads folder", async () => undefined), false);
  assert.equal(await speechForAgent("open the downloads folder"), false, "no model: only the rules");
  assert.equal(await speechForAgent("open the downloads folder", async () => { throw new Error("down"); }), false);
  assert.equal(withoutWakeWord("Hey Kesher, scroll down"), "scroll down");
  assert.equal(withoutWakeWord("קשר, רענן"), "רענן");
});
