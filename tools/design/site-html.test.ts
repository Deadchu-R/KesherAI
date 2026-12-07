import { test } from "node:test";
import assert from "node:assert/strict";
import { collectGroups, scrub } from "./publish-site.js";
import { formatDate, renderIndexHtml } from "./site-html.js";

/** Two categories: one with three boards (two of them a redesign pair), one with two. */
function sample(): ReturnType<typeof collectGroups> {
  const dates: Record<string, string> = { A: "2026-12-01T10:00:00Z", Old: "2026-11-01T10:00:00Z", New: "2026-12-06T19:40:00Z", X: "2026-12-02T10:00:00Z", Y: "2026-11-20T10:00:00Z" };
  return collectGroups(
    [
      { file: "agents.json", json: { group: "סוכנים · Agents", boards: [{ id: "A", title: "לוח <א>", titleEn: "Board \"A\"", route: "#/a" }, { id: "Old", title: "ישן", route: "#/o" }, { id: "New", title: "חדש", titleEn: "New look", route: "#/o", replaces: "Old" }] } },
      { file: "chat.json", json: { group: "צ'אט · Chat", boards: [{ id: "X", title: "איקס", route: "#/x", viewports: ["phone"] }, { id: "Y", title: "וואי", route: "#/y" }] } },
    ],
    () => true,
    "https://x.test/design",
    (_f, id) => dates[id],
  );
}

test("the canvas has one world per category, every shown board once, and the old board only beside its new one", () => {
  const html = renderIndexHtml(sample());
  assert.equal((html.match(/<section class="world"/g) ?? []).length, 2);
  assert.equal((html.match(/<a class="tab"/g) ?? []).length, 2);
  assert.equal((html.match(/<article class="unit/g) ?? []).length, 4); // A, New (with Old), X, Y
  assert.doesNotMatch(html, /id="b-Old"/);
  assert.match(html, /<article class="unit newest redesign" id="b-New"[^>]*><div class="lbl">.*<div class="pair"><div class="ver old">.*img\/Old\.png.*<div class="ver new">.*img\/New\.png/);
  // Each artboard: desktop then phone, picture loaded by the canvas (data-src), a link to the picture.
  assert.match(html, /<a class="ab desktop" href="img\/A\.png"[^>]*><img data-src="img\/A\.png"/);
  assert.match(html, /<a class="ab phone" href="img\/APhone\.png"/);
  assert.doesNotMatch(html, /<a class="ab desktop" href="img\/X\.png"/); // phone-only board
  // Tab counts leave out the old board.
  assert.match(html, /data-cat="agents"><span dir="auto">סוכנים · Agents<\/span> <span class="n">2<\/span>/);
});

test("newest marks: one per category, the newest of all on top, and the 24 h filter set", () => {
  const html = renderIndexHtml(sample());
  assert.equal((html.match(/class="unit newest/g) ?? []).length, 2);
  assert.match(html, /<a class="top-new" href="#b-New">/);
  assert.match(html, /id="b-X" data-s="[^"]*" data-fresh="1"/);
  assert.doesNotMatch(html, /id="b-Y" data-s="[^"]*" data-fresh/); // 12 days older than X
  assert.match(html, /<time dir="ltr" datetime="2026-12-06T19:40:00Z">06\.12\.2026 21:40<\/time>/);
});

test("text is escaped, and the page loads nothing from outside", () => {
  const html = renderIndexHtml(sample());
  assert.match(html, /לוח &lt;א&gt;/);
  assert.match(html, /Board &quot;A&quot;/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.doesNotMatch(html, /(?:src|href)="\/\//);
  assert.doesNotMatch(html, /@import|url\(/);
  assert.doesNotMatch(html, / style="/); // the CSP allows no inline styles
  assert.match(html, /Content-Security-Policy" content="default-src 'self'/);
  assert.match(html, /<html lang="he" dir="rtl">/);
  assert.deepEqual(scrub(html, "index.html"), []);
});

test("the canvas files load nothing from outside", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const f of ["canvas.css", "canvas.js", "canvas-math.js"]) {
    const text = await readFile(new URL(`./site/${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(text, /https?:\/\/|@import|url\(|fetch\(|XMLHttpRequest/, f);
    assert.deepEqual(scrub(text, f), []);
  }
});

test("formatDate shows Israel time and ignores bad dates", () => {
  assert.equal(formatDate("2026-07-01T09:05:00Z"), "01.07.2026 12:05");
  assert.equal(formatDate(undefined), "");
  assert.equal(formatDate("nope"), "");
});
