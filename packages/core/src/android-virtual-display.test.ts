import { test } from "node:test";
import assert from "node:assert/strict";
import { appOnDisplay, newDisplayId } from "./android-virtual-display.js";

test("uses the logical ID reported by scrcpy for the new display", () => {
  assert.equal(newDisplayId("[server] INFO: New virtual display: 1080x2400/420 (id=12)"), 12);
  assert.equal(newDisplayId("[server] INFO: New virtual display: 1080x2400/420 (id=1"), undefined);
  assert.equal(newDisplayId("[server] INFO: New virtual display: 1080x2400/420 (id=0)"), undefined);
  assert.equal(newDisplayId("INFO: Connected to display id=14"), undefined);
});

test("verifies the target app is on the selected display", () => {
  const dump = [
    "  Display #0 (activities from top to bottom):",
    "    * Hist #0: ActivityRecord{abc u0 com.example.game/.MainActivity t12}",
    "  Display #7 (activities from top to bottom):",
    "    * Hist #0: ActivityRecord{def u0 com.example.game.demo/.MainActivity t13}",
    "  Display #12 (activities from top to bottom):",
    "    * Hist #0: ActivityRecord{fed u0 com.example.game/.MainActivity t14}",
  ].join("\r\n");
  assert.equal(appOnDisplay(dump, 12, "com.example.game"), true);
  assert.equal(appOnDisplay(dump, 7, "com.example.game"), false);
  assert.equal(appOnDisplay(dump, 1, "com.example.game"), false);
});
