import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_IMAGE_PAGES, classifyPage, fileIdOf, mergePlan, pageToMarkdown, planPdf } from "./pdf-router.js";

const prose = "This chapter explains how the engine loads a model and why the first answer is slow on a cold start.";

test("fileIdOf is stable for the same bytes and differs for others", () => {
  const a = fileIdOf(Buffer.from("one"));
  assert.match(a, /^f_[0-9a-f]{24}$/);
  assert.equal(a, fileIdOf(Buffer.from("one")));
  assert.notEqual(a, fileIdOf(Buffer.from("two")));
});

test("classifyPage: prose is text, empty and noisy pages need a picture", () => {
  assert.deepEqual(classifyPage(prose), { kind: "text" });
  assert.deepEqual(classifyPage("  3 \n"), { kind: "image", why: "no-text" });
  assert.deepEqual(classifyPage("¶§•◊∂ƒ©˙∆˚¬…æ≈ç√∫˜µ≤≥÷ ¶§•◊∂ƒ©˙∆˚¬…æ≈ç√∫˜µ≤≥÷"), { kind: "image", why: "garbled" });
  assert.equal(classifyPage("זהו פרק שמסביר איך המנוע טוען מודל ולמה התשובה הראשונה איטית בהפעלה קרה").kind, "text");
});

test("pageToMarkdown joins hyphenated lines and paragraphs, and marks a lone short line as a heading", () => {
  const md = pageToMarkdown("Introduction\n\nThe engine is fast, but the load-\ning step is slow\nand needs memory.\n\n- one item\n- another item");
  assert.equal(md, "## Introduction\n\nThe engine is fast, but the loading step is slow and needs memory.\n\n- one item\n- another item");
});

test("planPdf routes only the pages without a usable text layer to pictures and merges in page order", () => {
  const plan = planPdf(Buffer.from("pdf"), [prose, "", prose.replace("chapter", "page")]);
  assert.deepEqual(plan.pages.map((p) => p.kind), ["text", "image", "text"]);
  assert.deepEqual(plan.imagePages, [2]);
  const merged = mergePlan(plan, new Map([[2, "Scanned plate text"]]));
  assert.ok(merged.indexOf("— 1 —") < merged.indexOf("— 2 —\nScanned plate text") && merged.indexOf("— 2 —") < merged.indexOf("— 3 —"));
});

test("planPdf caps the picture pages and says how many were left", () => {
  const plan = planPdf(Buffer.from("x"), Array.from({ length: MAX_IMAGE_PAGES + 4 }, () => ""));
  assert.equal(plan.imagePages.length, MAX_IMAGE_PAGES);
  assert.equal(plan.skipped, 4);
  assert.match(mergePlan(plan, new Map()), /4 pages that need a picture were not read/);
});
