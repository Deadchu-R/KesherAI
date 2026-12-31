import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { addUsage, followUpText, NOTE_CHARS, noteText, packEnd, REPORT_CHARS, reportPart } from "./helper-runs.js";

test("helper_report identity", () => {
  const texts = [
    "",
    "short",
    "שלום עולם\nשורה",
    "x".repeat(REPORT_CHARS),
    "x".repeat(REPORT_CHARS + 1),
    `${"a".repeat(3960)}\n${"b".repeat(5000)}`,
    `${"a".repeat(3961)}\n${"b".repeat(5000)}`,
    `${"a".repeat(6000)}\nrest`,
    `${"א".repeat(100)}\n`.repeat(150),
    "😀".repeat(3500),
  ];
  const cases: unknown[] = [{ name: "limits", report: REPORT_CHARS, note: NOTE_CHARS }];
  texts.forEach((text) => {
    for (const from of [0, 7, 6000, 100000]) cases.push({ name: "packEnd", text, from, out: packEnd(text, from) });
    for (const from of [-5, 0, 2.7, 6000, 100000]) cases.push({ name: "reportPart", text, from, out: reportPart(text, "h-1", from) });
  });
  for (const from of ["user", "lead"] as const) {
    for (const text of ["", "do it", "רק את זה"]) cases.push({ name: "texts", text, from, note: noteText(text, from), followUp: followUpText(text, from) });
  }
  let total: ReturnType<typeof addUsage> | undefined;
  for (const u of [
    { input: 10, output: 5 },
    { input: 2.5, output: 2.4999, cached: 1.5 },
    { input: -3, output: 0, cached: -1, estimated: true },
    { input: 0.49999999999999994, output: 1, estimated: false },
  ]) {
    total = addUsage(total, u);
    cases.push({ name: "addUsage", u, out: total });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("helper_report", cases);
  assert.deepEqual(readGolden("helper_report").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
