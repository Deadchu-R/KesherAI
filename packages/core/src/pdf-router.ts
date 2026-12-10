import { createHash } from "node:crypto";

/**
 * The local PDF router (task r-20261203-38): one pass over a PDF's page texts decides, page by page, whether the text is
 * enough (it becomes Markdown, cheap and exact) or the page must be seen as a picture (a scan, a figure, a table the text
 * layer garbled). Only those pages are rendered and read (OCR or the vision model), so a 200-page book with ten scanned
 * plates costs ten pictures, not two hundred. The file also gets a stable id (its content hash), so the same PDF is
 * recognised again without being read twice.
 *
 * Pure logic with no dependency: the page texts come from the document reader, the pictures from pdf-pages.ts.
 */

/** A page with fewer letters than this has no real text layer (a scan, a plate or a cover picture). */
export const MIN_TEXT_CHARS = 40;
/** A page whose text is less than this share letters and digits is garbled (broken fonts, drawing noise). */
const MIN_WORD_SHARE = 0.6;
/** The most pages read as pictures in one PDF (each is slow). */
export const MAX_IMAGE_PAGES = 15;

/** How one page is read. */
export type PageKind = "text" | "image";

/** The router's decision for one page. */
export interface PagePlan {
  /** Page number, from 1. */
  n: number;
  kind: PageKind;
  /** Characters of text the page has. */
  chars: number;
  /** Why it needs a picture (absent for a text page). */
  why?: "no-text" | "garbled";
}

/** The router's decision for a PDF. */
export interface PdfPlan {
  /** A stable id of the file's content: `f_` and 24 hex digits. */
  fileId: string;
  pages: PagePlan[];
  /** Page numbers (from 1) to render as pictures, at most {@link MAX_IMAGE_PAGES}, in order. */
  imagePages: number[];
  /** Image pages left unread because of the cap. */
  skipped: number;
  /** The text pages as Markdown, each under its page mark. */
  markdown: string;
}

/**
 * A stable id for a file's bytes.
 *
 * @param data - The file.
 * @returns `f_` and 24 hex digits of its SHA-256 (the same file always gets the same id, whatever its name).
 */
export function fileIdOf(data: Uint8Array): string {
  return `f_${createHash("sha256").update(data).digest("hex").slice(0, 24)}`;
}

/**
 * Classifies one page's text.
 *
 * @param text - The page's text layer.
 * @returns "text" when it is usable, else "image" with the reason.
 */
export function classifyPage(text: string): { kind: PageKind; why?: "no-text" | "garbled" } {
  const t = text.replace(/\s+/g, "");
  if (t.length < MIN_TEXT_CHARS) return { kind: "image", why: "no-text" };
  const words = (t.match(/[\p{L}\p{N}]/gu) ?? []).length;
  return words / t.length < MIN_WORD_SHARE ? { kind: "image", why: "garbled" } : { kind: "text" };
}

/**
 * One page's text as Markdown: lines cut by hyphens are joined, a short line without a full stop that stands alone
 * between blank lines becomes a heading (`## …`), lines of a paragraph are joined, runs of blank lines collapse.
 *
 * @param text - The page's text layer.
 * @returns Markdown.
 */
export function pageToMarkdown(text: string): string {
  const lines = text.replace(/\r/g, "").replace(/(\p{L})-\n(\p{Ll})/gu, "$1$2").split("\n").map((l) => l.trim());
  const blocks: string[][] = [[]];
  for (const l of lines) {
    if (!l) {
      if (blocks[blocks.length - 1]!.length) blocks.push([]);
    } else blocks[blocks.length - 1]!.push(l);
  }
  return blocks
    .filter((b) => b.length)
    .map((b) => {
      const one = b.length === 1 ? b[0]! : "";
      if (one && one.length <= 70 && !/[.:;,،。]$/.test(one) && one.split(/\s+/).length <= 10 && !/^[-*•\d]+[.)]?\s/.test(one)) return `## ${one}`;
      // A list keeps its lines; a paragraph's lines are joined.
      return b.every((l) => /^([-*•]|\d+[.)])\s/.test(l)) ? b.join("\n") : b.join(" ");
    })
    .join("\n\n");
}

/**
 * Plans a PDF.
 *
 * @param data - The file's bytes (for its id).
 * @param pages - Each page's text layer, in order.
 * @returns The plan: per-page decisions, the pages to render, and the Markdown of the others.
 */
export function planPdf(data: Uint8Array, pages: string[]): PdfPlan {
  const plan: PagePlan[] = pages.map((p, i) => ({ n: i + 1, chars: p.trim().length, ...classifyPage(p) }));
  const wanted = plan.filter((p) => p.kind === "image").map((p) => p.n);
  const markdown = plan
    .filter((p) => p.kind === "text")
    .map((p) => `— ${p.n} —\n${pageToMarkdown(pages[p.n - 1]!)}`)
    .join("\n\n");
  return { fileId: fileIdOf(data), pages: plan, imagePages: wanted.slice(0, MAX_IMAGE_PAGES), skipped: Math.max(0, wanted.length - MAX_IMAGE_PAGES), markdown };
}

/**
 * Joins the Markdown of the text pages with what was read from the picture pages, in page order.
 *
 * @param plan - The router's plan.
 * @param read - Text read from the image pages, by page number (a page that gave nothing is left out).
 * @returns One text with each page under its `— n —` mark, and a note when image pages were left unread.
 */
export function mergePlan(plan: PdfPlan, read: ReadonlyMap<number, string>): string {
  const textPages = new Map<number, string>();
  for (const part of plan.markdown.split(/\n\n(?=— \d+ —\n)/)) {
    const m = /^— (\d+) —\n/.exec(part);
    if (m) textPages.set(Number(m[1]), part);
  }
  const out: string[] = [];
  for (const p of plan.pages) {
    const t = textPages.get(p.n);
    const r = read.get(p.n)?.trim();
    if (t) out.push(t);
    else if (r) out.push(`— ${p.n} —\n${r}`);
  }
  const note = plan.skipped ? `\n\n(${plan.skipped} pages that need a picture were not read.)` : "";
  return out.join("\n\n") + note;
}
