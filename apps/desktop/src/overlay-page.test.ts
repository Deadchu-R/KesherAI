/** Tests for the control overlay page (CD-2): pure HTML, Hebrew and English. */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { OVERLAY_INITIAL, overlayReduce } from "@kesher/shared";
import { overlayPage, OVERLAY_SCHEME } from "./overlay-page.js";

describe("overlayPage", () => {
  test("draws nothing while not visible", () => {
    const html = overlayPage(OVERLAY_INITIAL, false);
    assert.ok(!html.includes('id="frame"'));
  });
  test("shows frame, caption, Take over and Esc hint", () => {
    const s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "Open <Notepad>", target: { x: 10, y: 20 } });
    const html = overlayPage(s, false, s.target);
    assert.ok(html.includes("3px solid"));
    assert.ok(html.includes("Open &lt;Notepad&gt;"));
    assert.ok(html.includes(`${OVERLAY_SCHEME}://take-over`));
    assert.ok(html.includes("Esc to stop"));
    assert.ok(html.includes('id="cur"'));
  });
  test("Hebrew is right-to-left; taken over offers release and hides the cursor", () => {
    let s = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "x", target: { x: 1, y: 1 } });
    s = overlayReduce(s, { type: "take-over" });
    const html = overlayPage(s, true, s.target);
    assert.ok(html.includes('dir="rtl"'));
    assert.ok(html.includes(`${OVERLAY_SCHEME}://release`));
    assert.ok(!html.includes('id="cur"'));
    assert.ok(html.includes("default-src 'none'"));
  });
});
