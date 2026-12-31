import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
// @ts-expect-error -- The shared fixture helper is untyped JavaScript.
import { FIXTURES, readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { MAX_IMAGE_PAGES, MIN_TEXT_CHARS, classifyPage, fileIdOf, mergePlan, pageToMarkdown, planPdf } from "./pdf-router.js";

const prose = "This chapter explains how the engine loads a model and why the first answer is slow on a cold start.";
const hebrew = "זהו פרק שמסביר איך המנוע טוען מודל ולמה התשובה הראשונה איטית בהפעלה קרה";
const bytes = [0, 37, 80, 68, 70, 255];
const mixed = [prose, "", hebrew, "scan"];
const scans = Array.from({ length: 19 }, () => "");

function mergeCase(data: number[], pages: string[], read: [number, string][], markdown?: string) {
  const plan = planPdf(Uint8Array.from(data), pages);
  if (markdown !== undefined) plan.markdown = markdown;
  return { name: "mergePlan", input: { data, pages, read, markdown }, output: mergePlan(plan, new Map(read)) };
}

test("PDF router golden cases", () => {
  const cases: { name: string; input: unknown; output: unknown }[] = [
    { name: "MIN_TEXT_CHARS", input: null, output: MIN_TEXT_CHARS },
    { name: "MAX_IMAGE_PAGES", input: null, output: MAX_IMAGE_PAGES },
    ...[[], bytes, [1, 128, 255]].map((input) => ({
      name: "fileIdOf", input, output: fileIdOf(Uint8Array.from(input)),
    })),
    ...[
      "", "  3 \n", prose, hebrew, "¶§•◊∂ƒ©˙∆˚¬…æ≈ç√∫˜µ≤≥÷ ".repeat(2),
      "a".repeat(39), "a".repeat(40), "a".repeat(24) + "!".repeat(16),
      "a".repeat(23) + "!".repeat(17), "𐐀".repeat(20),
      "\uFEFF".repeat(40), "\u0085".repeat(40), "²".repeat(40),
    ].map((input) => ({ name: "classifyPage", input, output: classifyPage(input) })),
    ...[
      "", "\r\n\uFEFF\n", "כותרת\r\n\r\nשלום עולם.\r\nהמשך השורה.",
      "Introduction\n\nThe engine is fast, but the load-\ning step is slow\nand needs memory.\n\n- one item\n- another item",
      "Intro:\n\nסוף،\n\n- item\n\n1. item\n2) second\n\n١. כותרת",
      "one two three four five six seven eight nine ten\n\none two three four five six seven eight nine ten eleven",
      "😀".repeat(35) + "\n\n" + "😀".repeat(36),
      "a-\nb-\nc\n\nA-\nB\n\nאב-\nגד",
    ].map((input) => ({ name: "pageToMarkdown", input, output: pageToMarkdown(input) })),
    ...[
      { data: [], pages: [] }, { data: bytes, pages: mixed }, { data: bytes, pages: scans },
      { data: bytes, pages: ["\uFEFF 𐐀 a \uFEFF", hebrew] },
    ].map((input) => ({ name: "planPdf", input, output: planPdf(Uint8Array.from(input.data), input.pages) })),
    mergeCase([], [], []),
    mergeCase(bytes, mixed, [[1, "ignored"], [2, " \uFEFFטקסט מתמונה\n"], [4, "  "], [99, "outside"]]),
    mergeCase(bytes, scans, []),
    mergeCase(bytes, ["", "", ""], [[2, "fallback"]], "— 01 —\nfirst\n\n\n— 2 —\n\n— 3 —\nlast"),
  ];
  const wrongType = 42;
  assert.throws(() => Reflect.apply(classifyPage, undefined, [wrongType]), (error: unknown) => {
    assert.ok(error instanceof TypeError);
    cases.push({ name: "classifyPage", input: wrongType, output: { error: error.name } });
    return true;
  });

  const name = "pdf_router";
  if (process.env.KESHER_GOLDEN_WRITE === "1" && !existsSync(join(FIXTURES, `${name}.jsonl`))) {
    writeGolden(name, cases);
  }
  assert.deepEqual(cases.map((entry) => JSON.stringify(entry)), readGolden(name).map((entry: unknown) => JSON.stringify(entry)));
});
