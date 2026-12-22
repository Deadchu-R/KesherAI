import assert from "node:assert/strict";
import { test } from "node:test";
import { renderResumePdf, resumeTypstSource, type ResumePdf } from "./resume-pdf.js";

const english: ResumePdf = {
  language: "en",
  title: "Software Engineer",
  sections: [{ heading: "Experience", paragraphs: ["Built accessible applications."], bullets: ["Designed search"] }],
};
const hebrew: ResumePdf = {
  language: "he",
  title: "מהנדסת תוכנה",
  sections: [{ heading: "ניסיון", paragraphs: ["פיתוח ב-TypeScript משנת 2020."], bullets: ["תכנון מערכות"] }],
};

test("résumé templates set locale and direction and preserve semantic reading order", () => {
  const en = resumeTypstSource(english);
  assert.match(en, /lang: "en", dir: ltr/);
  assert.match(en, /document\(title: "Software Engineer"\)/);
  assert.match(en, /heading\(level: 1, text\("Software Engineer"\)\)[\s\S]*heading\(level: 2, text\("Experience"\)\)[\s\S]*par\(text\("Built accessible applications\."\)\)[\s\S]*list\(text\("Designed search"\)\)/);
  const he = resumeTypstSource(hebrew);
  assert.match(he, /lang: "he", dir: rtl/);
  assert.ok(he.includes('#par(text("פיתוח ב-TypeScript משנת 2020."))'));
});

test("résumé content enters Typst as literal text", () => {
  const title = '")\n#read("example.txt") \\ קורות חיים';
  const source = resumeTypstSource({ ...hebrew, title });
  assert.ok(source.includes(String.raw`#set document(title: "\")\u{a}#read(\"example.txt\") \\ קורות חיים")`));
  assert.throws(() => resumeTypstSource({ ...english, title: " " }), /requires a title/);
});

for (const resume of [english, hebrew]) {
  const configured = process.env.KESHER_TYPST_ADDON && (resume.language === "en" || process.env.KESHER_TYPST_HEBREW_FONT);
  test(`Typst renders a tagged ${resume.language} PDF with PDF/UA-1 metadata`, { skip: !configured }, async () => {
    const pdf = Buffer.from(await renderResumePdf(resume));
    const syntax = pdf.toString("latin1");
    assert.ok(syntax.startsWith("%PDF-"));
    assert.match(syntax, /\/StructTreeRoot\b/);
    assert.match(syntax, /(?:<pdfuaid:part>\s*1\s*<\/pdfuaid:part>|pdfuaid:part=["']1["'])/);
    assert.match(syntax, new RegExp(String.raw`/Lang\s*\(${resume.language}\)`));
    const { documentText } = await import("@kesher/agent");
    const { pages } = await documentText(pdf, "resume.pdf");
    const text = pages.join("\n");
    if (resume.language === "he") {
      assert.match(text, /\p{Script=Hebrew}/u);
      assert.match(text, /TypeScript/);
      assert.match(text, /2020/);
    } else {
      assert.match(text, /Software Engineer[\s\S]*Experience[\s\S]*Built accessible applications/);
    }
  });
}
