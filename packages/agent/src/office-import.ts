/**
 * Free, local .xlsx / .docx import (no dependencies, no network). Writing is in office-export.ts.
 */
import { readFileSync } from "node:fs";
import { openZip, xlsxSheets } from "./office.js";

/**
 * The paragraphs of a .docx as plain text.
 *
 * @param data - The .docx bytes.
 */
export function docxParagraphs(data: Uint8Array): string[] {
  const xml = openZip(data).read("word/document.xml")?.toString("utf8");
  if (xml === undefined) throw new Error("Not a Word document (word/document.xml is missing)");
  const un = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g)].map((p) =>
    [...p[1]!.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>|<w:br\/>/g)].map((m) => (m[0] === "<w:br/>" ? "\n" : un(m[1] ?? ""))).join(""),
  );
}

/**
 * Reads the sheets of an .xlsx file from disk.
 *
 * @param file - Path of the .xlsx file.
 */
export function importXlsx(file: string): { name: string; rows: string[][] }[] {
  return xlsxSheets(readFileSync(file));
}

/**
 * Reads the paragraphs of a .docx file from disk.
 *
 * @param file - Path of the .docx file.
 */
export function importDocx(file: string): string[] {
  return docxParagraphs(readFileSync(file));
}
