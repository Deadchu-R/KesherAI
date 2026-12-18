import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTeachMarks, teachCanvasHtml, TEACH_MAX_MARKS, TEACH_NOTE_MAX } from "./index.js";

test("cleanTeachMarks keeps good arrows, highlights and notes and drops the rest", () => {
  const marks = cleanTeachMarks([
    { type: "arrow", from: { x: 10, y: 20 }, to: { x: 100.4, y: 200 } },
    { type: "highlight", x: 5, y: 5, width: 50, height: 30, color: "#00ff00" },
    { type: "note", x: 1, y: 2, text: "  לחץ כאן  " },
    { type: "arrow", from: { x: 1 }, to: { x: 2, y: 3 } },
    { type: "highlight", x: 0, y: 0, width: 0, height: 10 },
    { type: "note", x: 0, y: 0, text: "" },
    { type: "circle", x: 0, y: 0 },
    null,
  ]);
  assert.equal(marks.length, 3);
  assert.deepEqual(marks[0], { type: "arrow", from: { x: 10, y: 20 }, to: { x: 100, y: 200 }, color: "#ff3b6b" });
  assert.equal(marks[1]!.color, "#00ff00");
  assert.equal(marks[2]!.type === "note" && marks[2]!.text, "לחץ כאן");
  assert.deepEqual(cleanTeachMarks("nope"), []);
});

test("cleanTeachMarks caps the count, the note length and refuses unsafe colors", () => {
  const many = Array.from({ length: TEACH_MAX_MARKS + 5 }, () => ({ type: "note", x: 0, y: 0, text: "x".repeat(TEACH_NOTE_MAX + 50) }));
  const marks = cleanTeachMarks(many);
  assert.equal(marks.length, TEACH_MAX_MARKS);
  assert.equal(marks[0]!.type === "note" && marks[0]!.text.length, TEACH_NOTE_MAX);
  const [m] = cleanTeachMarks([{ type: "highlight", x: 1, y: 1, width: 2, height: 2, color: "red;background:url(x)" }]);
  assert.equal(m!.color, "#ff3b6b");
});

test("teachCanvasHtml draws every mark with no scripts and escapes note text", () => {
  const html = teachCanvasHtml(
    cleanTeachMarks([
      { type: "arrow", from: { x: 0, y: 0 }, to: { x: 10, y: 10 } },
      { type: "highlight", x: 1, y: 1, width: 2, height: 2 },
      { type: "note", x: 3, y: 4, text: "<script>alert(1)</script>" },
    ]),
    { width: 800, height: 600 },
  );
  assert.match(html, /default-src 'none'/);
  assert.match(html, /<line /);
  assert.match(html, /<rect x="1"/);
  assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /width="800" height="600"/);
});
