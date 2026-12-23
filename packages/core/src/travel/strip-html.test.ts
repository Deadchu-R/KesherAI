import { test } from "node:test";
import assert from "node:assert/strict";
import { stripHtml } from "./trip-from-link.js";

test("stripHtml: tags, scripts and styles go; the words stay", () => {
  assert.equal(stripHtml('<p>a < b <b>Rome</b></p><SCRIPT>x()</SCRIPT><style>p{}</style><br/>end<script>cut off'), "a < b Rome end");
});

test("stripHtml: a page of unclosed tags does not hold the server", () => {
  for (const unit of ["<", "<script", "<style"]) {
    const page = unit.repeat(Math.ceil(200_000 / unit.length));
    const started = performance.now();
    stripHtml(page);
    // The old patterns took 5 to 20 seconds here, and minutes on a 2 MB page.
    assert.ok(performance.now() - started < 1500, unit);
  }
});
