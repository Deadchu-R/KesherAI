/** Tests for the control overlay page and the pill rectangle (the window itself needs Electron). */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { OVERLAY_INITIAL, overlayReduce } from "@kesher/shared";
import { escapeHtml, overlayHtml, pillRect, PILL } from "./overlay-page.js";

describe("overlayHtml", () => {
  const running = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "Click <Save>", target: { x: 1100, y: 300 } });

  test("draws frame, escaped caption, take-over link and the cursor relative to the window", () => {
    const html = overlayHtml(running, "en", { x: 1000, y: 100 });
    assert.match(html, /class="frame"/);
    assert.match(html, /Click &lt;Save&gt;/);
    assert.match(html, /kesher-overlay:\/\/takeover/);
    assert.match(html, /left:100px;top:200px/);
    assert.doesNotMatch(html, /<script/);
  });

  test("Hebrew is right to left and takeover switches to release without a cursor", () => {
    const html = overlayHtml(overlayReduce(running, { type: "take-over" }), "he");
    assert.match(html, /dir="rtl"/);
    assert.match(html, /kesher-overlay:\/\/release/);
    assert.match(html, /החזר שליטה/);
    assert.doesNotMatch(html, /class="cur"/);
  });

  test("escapeHtml and pillRect", () => {
    assert.equal(escapeHtml(`<a href="x">&`), "&lt;a href=&quot;x&quot;&gt;&amp;");
    const r = pillRect({ x: 0, y: 0 }, 1920);
    assert.deepEqual(r, { x: 770, y: PILL.top, width: PILL.width, height: PILL.height });
  });
});
