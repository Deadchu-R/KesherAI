/**
 * Free, local .xlsx / .docx export (no dependencies, no network) and a save that keeps a backup snapshot first.
 * Reading is in office.ts; the writers here produce files that office.ts (and Excel / Word) can open.
 */
import { crc32, deflateRawSync } from "node:zlib";
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { docxParagraphs } from "./office-import.js";
import { xlsxSheets } from "./office.js";

export { docxParagraphs };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** XML 1.0 forbids most control characters; drop them. */
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");

/**
 * A zip archive (deflated entries) from file names and text.
 *
 * @param files - Entry name → text content.
 */
export function writeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  const entries = Object.entries(files);
  for (const [name, text] of entries) {
    const raw = Buffer.from(text, "utf8");
    const packed = deflateRawSync(raw);
    const n = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc32(raw), 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, packed);
    centrals.push(central, n);
    offset += 30 + n.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A column number to its letters (0 → A, 26 → AA). */
function colName(i: number): string {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const DOC_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/**
 * An .xlsx workbook from sheets of cell text. Plain numbers become numeric cells; everything else is an inline
 * string. Sheet names are cut to 31 characters and stripped of characters Excel refuses.
 *
 * @param sheets - Name and rows of each sheet (an empty list gives one empty sheet).
 */
export function buildXlsx(sheets: { name: string; rows: string[][] }[]): Buffer {
  const list = sheets.length ? sheets : [{ name: "Sheet1", rows: [] }];
  const files: Record<string, string> = {
    "[Content_Types].xml":
      `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      list.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") +
      "</Types>",
    "_rels/.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml":
      `${XML_HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${DOC_REL}"><sheets>` +
      list.map((s, i) => `<sheet name="${esc(clean(s.name).replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || `Sheet${i + 1}`)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") +
      "</sheets></workbook>",
    "xl/_rels/workbook.xml.rels":
      `${XML_HEAD}<Relationships xmlns="${REL_NS}">` +
      list.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${DOC_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      "</Relationships>",
  };
  list.forEach((s, i) => {
    const rows = s.rows
      .map((row, r) => {
        const cells = row
          .map((v, c) => {
            if (v === "") return "";
            const ref = `${colName(c)}${r + 1}`;
            return /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 && !/^-?0\d/.test(v)
              ? `<c r="${ref}"><v>${v}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(clean(v))}</t></is></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join("");
    files[`xl/worksheets/sheet${i + 1}.xml`] = `${XML_HEAD}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  });
  return writeZip(files);
}

/**
 * A .docx document from paragraphs of text (one string per paragraph; line breaks inside become Word line breaks).
 *
 * @param paragraphs - The paragraphs in order.
 */
export function buildDocx(paragraphs: string[]): Buffer {
  const body = paragraphs
    .map((p) => `<w:p><w:r>${clean(p).split("\n").map((l) => `<w:t xml:space="preserve">${esc(l)}</w:t>`).join("<w:br/>")}</w:r></w:p>`)
    .join("");
  return writeZip({
    "[Content_Types].xml":
      `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    "_rels/.rels": `${XML_HEAD}<Relationships xmlns="${REL_NS}"><Relationship Id="rId1" Type="${DOC_REL}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `${XML_HEAD}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  });
}

/** What a save did. */
export interface SaveResult {
  /** Where the pre-save copy of the old file went (absent when there was no old file). */
  backup?: string;
}

/**
 * Writes a file safely: copies the existing file to `backupDir` first, writes the new bytes beside it, checks them
 * (when `verify` is given; it throws to reject), then swaps them in. On any error the old file is restored from the
 * backup and the error is rethrown.
 *
 * @param file - The file to write.
 * @param build - Makes the new bytes (may throw).
 * @param backupDir - Where snapshots go.
 * @param verify - Optional check of the new bytes (e.g. read them back).
 */
export function saveWithBackup(file: string, build: () => Uint8Array, backupDir: string, verify?: (bytes: Uint8Array) => void): SaveResult {
  let backup: string | undefined;
  if (existsSync(file)) {
    mkdirSync(backupDir, { recursive: true });
    backup = join(backupDir, `${Date.now()}-${basename(file)}`);
    copyFileSync(file, backup);
  }
  const tmp = `${file}.kesher-tmp`;
  try {
    const bytes = build();
    verify?.(bytes);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(tmp, bytes);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    if (backup) copyFileSync(backup, file);
    throw e;
  }
  return backup ? { backup } : {};
}

/**
 * Saves sheets as .xlsx with a backup snapshot first; the new bytes are read back before they replace the old file.
 *
 * @param file - The .xlsx path.
 * @param sheets - Name and rows of each sheet.
 * @param backupDir - Where snapshots go.
 */
export function saveXlsx(file: string, sheets: { name: string; rows: string[][] }[], backupDir: string): SaveResult {
  return saveWithBackup(file, () => buildXlsx(sheets), backupDir, (b) => void xlsxSheets(Buffer.from(b)));
}

/**
 * Saves paragraphs as .docx with a backup snapshot first; the new bytes are read back before they replace the old file.
 *
 * @param file - The .docx path.
 * @param paragraphs - The paragraphs in order.
 * @param backupDir - Where snapshots go.
 */
export function saveDocx(file: string, paragraphs: string[], backupDir: string): SaveResult {
  return saveWithBackup(file, () => buildDocx(paragraphs), backupDir, (b) => void docxParagraphs(b));
}
