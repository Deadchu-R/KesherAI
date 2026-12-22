import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { isAbsolute } from "node:path";

/** The locale and ordered content of a résumé PDF. */
export interface ResumePdf {
  language: "en" | "he";
  title: string;
  sections: readonly {
    heading: string;
    paragraphs: readonly string[];
    bullets?: readonly string[];
  }[];
}

const templates = {
  en: '#set text(lang: "en", dir: ltr, font: "Libertinus Serif")',
  he: '#set text(lang: "he", dir: rtl, font: ("Noto Sans Hebrew", "Libertinus Serif"))',
};

function typstString(value: string): string {
  return `"${value.replace(/["\\\p{Cc}]/gu, (character) => {
    if (character === '"' || character === "\\") return `\\${character}`;
    return `\\u{${character.charCodeAt(0).toString(16)}}`;
  })}"`;
}

/**
 * Builds a Typst résumé with semantic headings, paragraphs and lists in reading order.
 * @param resume - Localized content, inserted as literal text.
 */
export function resumeTypstSource(resume: ResumePdf): string {
  if (!resume.title.trim()) throw new Error("A résumé PDF requires a title.");
  const title = typstString(resume.title);
  const blocks = [
    templates[resume.language],
    '#set page(paper: "a4", margin: 20mm)',
    "#set align(start)",
    `#set document(title: ${title})`,
    `#heading(level: 1, text(${title}))`,
  ];
  for (const section of resume.sections) {
    blocks.push(`#heading(level: 2, text(${typstString(section.heading)}))`);
    for (const paragraph of section.paragraphs) blocks.push(`#par(text(${typstString(paragraph)}))`);
    if (section.bullets?.length) {
      const items = section.bullets.map((bullet) => `text(${typstString(bullet)})`);
      blocks.push(`#list(${items.join(", ")})`);
    }
  }
  return blocks.join("\n\n");
}

const require = createRequire(import.meta.url);

/**
 * Renders a résumé in-process with the configured Typst PDF/UA renderer.
 * @param resume - Localized résumé content.
 * @returns The tagged PDF as bytes.
 */
export async function renderResumePdf(resume: ResumePdf): Promise<Uint8Array> {
  const source = resumeTypstSource(resume);
  const addonPath = process.env.KESHER_TYPST_ADDON;
  if (!addonPath || !isAbsolute(addonPath) || !addonPath.endsWith(".node")) {
    throw new Error("Set KESHER_TYPST_ADDON to the absolute path of the Typst native addon.");
  }
  let hebrewFont: Buffer | undefined;
  if (resume.language === "he") {
    const fontPath = process.env.KESHER_TYPST_HEBREW_FONT;
    if (!fontPath || !isAbsolute(fontPath)) {
      throw new Error("Set KESHER_TYPST_HEBREW_FONT to the absolute path of a Noto Sans Hebrew TTF or OTF font.");
    }
    hebrewFont = await readFile(fontPath);
  }
  const addon = require(addonPath) as { renderPdfUa1(source: string, hebrewFont?: Buffer): Promise<Buffer> };
  return addon.renderPdfUa1(source, hebrewFont);
}
