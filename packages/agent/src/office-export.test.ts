import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDocx, buildXlsx, docxParagraphs, saveDocx, saveWithBackup, saveXlsx } from "./office-export.js";
import { importDocx, importXlsx } from "./office-import.js";
import { xlsxSheets } from "./office.js";

test("xlsx round trip: names, numbers, text, gaps, Hebrew, markup characters", () => {
  const rows = [["Item", "Cost"], ["Rent <a> & b", "4500.5", "", "שכירות"], ["007", "-3"]];
  const sheets = xlsxSheets(buildXlsx([{ name: "Budget/plan", rows }, { name: "Empty", rows: [] }]));
  assert.deepEqual(sheets.map((s) => s.name), ["Budget plan", "Empty"]);
  assert.deepEqual(sheets[0]!.rows, rows);
});

test("docx round trip: paragraphs, line breaks, escapes, Hebrew", () => {
  const paras = ["Title & <1>", "line one\nline two", "שלום", ""];
  assert.deepEqual(docxParagraphs(buildDocx(paras)), paras);
});

test("saveXlsx / saveDocx snapshot the old file and import reads it back", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-office-"));
  const x = join(dir, "a.xlsx");
  saveXlsx(x, [{ name: "S", rows: [["a", "1"]] }], join(dir, "bk"));
  const r = saveXlsx(x, [{ name: "S", rows: [["b", "2"]] }], join(dir, "bk"));
  assert.deepEqual(importXlsx(x)[0]!.rows, [["b", "2"]]);
  assert.deepEqual(xlsxSheets(readFileSync(r.backup!))[0]!.rows, [["a", "1"]]);
  const d = join(dir, "a.docx");
  saveDocx(d, ["one"], join(dir, "bk"));
  assert.deepEqual(importDocx(d), ["one"]);
});

test("saveWithBackup keeps a snapshot and restores the old file on error", () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-office-"));
  const file = join(dir, "a.docx");
  const backups = join(dir, "bk");
  assert.deepEqual(saveWithBackup(file, () => buildDocx(["v1"]), backups), {});
  const r = saveWithBackup(file, () => buildDocx(["v2"]), backups);
  assert.deepEqual(docxParagraphs(readFileSync(file)), ["v2"]);
  assert.deepEqual(docxParagraphs(readFileSync(r.backup!)), ["v1"]);
  assert.throws(() => saveWithBackup(file, () => { throw new Error("boom"); }, backups), /boom/);
  assert.deepEqual(docxParagraphs(readFileSync(file)), ["v2"]);
  assert.throws(() => saveWithBackup(file, () => buildDocx(["bad"]), backups, () => { throw new Error("corrupt"); }), /corrupt/);
  assert.deepEqual(docxParagraphs(readFileSync(file)), ["v2"]);
  assert.equal(existsSync(`${file}.kesher-tmp`), false);
});
