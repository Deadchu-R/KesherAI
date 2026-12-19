import assert from "node:assert/strict";
import { test } from "node:test";
import { OVERLAY_INITIAL, overlayReduce } from "@kesher/shared";
import { OVERLAY_TAKEOVER_URL, overlayAcceptsMouse, overlayFrameHtml } from "./overlay-frame.js";

const running = overlayReduce(OVERLAY_INITIAL, { type: "step-start", caption: "Click <Save>" });

test("frame has the orange 3 px border, the caption (escaped) and the Take over link", () => {
  const html = overlayFrameHtml(running, "en");
  assert.match(html, /border:3px solid #f97316/);
  assert.match(html, /Click &lt;Save&gt;/);
  assert.ok(html.includes(OVERLAY_TAKEOVER_URL));
  assert.match(html, /Esc to stop/);
});

test("Hebrew page is right to left with Hebrew texts", () => {
  const html = overlayFrameHtml(running, "he");
  assert.match(html, /dir="rtl"/);
  assert.match(html, /קח שליטה/);
});

test("taken over: no button, says the person is in control", () => {
  const html = overlayFrameHtml(overlayReduce(running, { type: "take-over" }), "en");
  assert.ok(!html.includes(OVERLAY_TAKEOVER_URL));
  assert.match(html, /You are in control/);
});

test("cursor dot is drawn only when a point is given", () => {
  assert.ok(!overlayFrameHtml(running, "en").includes('class="c"'));
  assert.match(overlayFrameHtml(running, "en", { x: 10.4, y: 20 }), /left:10px;top:20px/);
});

test("mouse is accepted only over the pill", () => {
  const pill = { x: 100, y: 10, width: 200, height: 30 };
  assert.equal(overlayAcceptsMouse({ x: 150, y: 20 }, pill), true);
  assert.equal(overlayAcceptsMouse({ x: 150, y: 200 }, pill), false);
});
