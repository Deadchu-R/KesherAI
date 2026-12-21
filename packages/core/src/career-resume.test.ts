import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalResume, resumeEntries } from "@kesher/shared";
import Fastify from "fastify";
import { importResume, pdfResumeEntries } from "./career-import.js";
import { zipSync } from "./fflate-lazy.js";
import { careerResumeRoutes } from "./routes/career-resume.js";

function textPdf(lines: string[]): Buffer {
  const show = lines.map((line) => {
    const chars = Array.from(line);
    if (/[א-ת]/u.test(line)) chars.reverse();
    const hex = chars.map((char) => {
      const code = char.charCodeAt(0);
      return (code >= 0x05d0 ? code - 0x05d0 + 0x80 : code).toString(16).padStart(2, "0");
    }).join("");
    return `<${hex}> Tj T*`;
  });
  const stream = `BT /F1 12 Tf 18 TL 50 700 Td ${show.join(" ")} ET`;
  const cmap = [
    "/CIDInit /ProcSet findresource begin", "12 dict begin", "begincmap", "/CMapName /CareerTest def",
    "/CMapType 2 def", "1 begincodespacerange", "<00> <FF>", "endcodespacerange",
    "2 beginbfrange", "<20> <7E> <0020>", "<80> <9A> <05D0>", "endbfrange",
    "endcmap", "CMapName currentdict /CMap defineresource pop", "end", "end",
  ].join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>",
    `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = String(pdf.length).padStart(10, "0");
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return `${offset} 00000 n \n`;
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n${offsets.join("")}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

test("imports English and Hebrew text-layer PDFs and reports an empty text layer", async () => {
  const cv = await importResume(".pdf", "cv.pdf", textPdf(["Summary", "Bilingual software development", "Skills", "TypeScript, React"]));
  assert.match(cv.source ?? "", /Bilingual software development/);
  assert.deepEqual(canonicalResume(cv.entries), {
    basics: { summary: "Bilingual software development" },
    skills: [{ name: "TypeScript" }, { name: "React" }],
  });
  const hebrew = await importResume(".pdf", "cv.pdf", textPdf(["תקציר", "פיתוח תוכנה", "שפות", "עברית"]));
  assert.deepEqual(canonicalResume(hebrew.entries), {
    basics: { summary: "פיתוח תוכנה" },
    languages: [{ language: "עברית" }],
  });
  await assert.rejects(importResume(".pdf", "cv.pdf", textPdf([])), { message: "no-pdf-text" });
});

test("Hebrew and English PDF text drafts separate roles and keep mixed-script text", () => {
  const drafts = pdfResumeEntries([
    "מפתחת תוכנה", "תקציר", "פיתוח ממשקים ב־TypeScript", "ניסיון תעסוקתי:",
    "מפתחת", "חברת תוכנה", "ינואר 2022 – מרץ 2023", "פיתוח ממשק בעברית",
    "Frontend developer", "Studio", "Apr 2023 – Present", "Built bilingual forms", "Languages", "עברית, English",
  ].join("\n"));
  const resume = canonicalResume(drafts);
  assert.equal(resume.basics?.summary, "פיתוח ממשקים ב־TypeScript");
  assert.deepEqual(resume.work, [
    { name: "חברת תוכנה", position: "מפתחת", startDate: "2022-01", endDate: "2023-03", summary: "פיתוח ממשק בעברית" },
    { name: "Studio", position: "Frontend developer", startDate: "2023-04", summary: "Built bilingual forms" },
  ]);
  assert.deepEqual(resume.languages, [{ language: "עברית" }, { language: "English" }]);
  assert.deepEqual(canonicalResume(resumeEntries(resume)), resume);
});

test("LinkedIn preview writes no file, then a reviewed profile is saved once across competing editors", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "kesher-career-"));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  careerResumeRoutes(app, root);
  const endpoint = "/api/career/resume";
  const file = join(root, "canonical_cv.json");
  const bytes = zipSync({
    "Export/Positions.csv": Buffer.from('Company Name,Title,Description,Started On,Finished On\r\nStudio,Developer,"Built forms, in Hebrew\r\nand English",May 2023,\r\n'),
    "Export/Skills.csv": Buffer.from("\uFEFFName\r\nTypeScript\r\n"),
    "Export/Connections.csv": Buffer.from("Company,Position\nUnrelated,Other\n"),
  });
  const draft = await app.inject({
    method: "POST", url: endpoint + "/import",
    payload: { name: "export.zip", data: Buffer.from(bytes).toString("base64") },
  });
  assert.equal(draft.statusCode, 200);
  const entries = draft.json().entries;
  assert.deepEqual(entries, [
    { section: "work", fields: { name: "Studio", position: "Developer", summary: "Built forms, in Hebrew\r\nand English", startDate: "2023-05" } },
    { section: "skills", fields: { name: "TypeScript" } },
  ]);
  await assert.rejects(readFile(file), { code: "ENOENT" });
  const { revision } = (await app.inject(endpoint)).json();
  const reviewed = canonicalResume([entries[0]]);
  const invalid = await app.inject({ method: "PUT", url: endpoint, payload: { revision, resume: { work: "invalid" } } });
  assert.equal(invalid.statusCode, 400);
  const responses = await Promise.all([
    app.inject({ method: "PUT", url: endpoint, payload: { revision, resume: reviewed } }),
    app.inject({ method: "PUT", url: endpoint, payload: { revision, resume: reviewed } }),
  ]);
  assert.deepEqual(responses.map((res) => res.statusCode).sort(), [200, 409]);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), reviewed);
  assert.deepEqual((await app.inject(endpoint)).json().resume, reviewed);
});
