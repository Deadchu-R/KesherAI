/**
 * Identity test for the Rust port of the reading half of docx-io.ts (apps/kesherd/crates/kesher-core/src/docx_read.rs).
 * The fixture `tests/fixtures/docx_read.jsonl` has one line per case (`{fn, in, out}`); `KESHER_GOLDEN_WRITE=1` writes
 * it once (never over an existing file) and without the flag this test checks that the TypeScript still gives every
 * `out`. The Rust test `tests/docx_read.rs` reads the same lines. Made-up data only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCX_MIME, MAX_DOCX_BYTES, dataUrlImage, docxLossyFeatures, docxToMarkdown, guardDocxPath, imageInfo, isRtlText } from "./docx-io.js";

const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), "../../../apps/kesherd/crates/kesher-core/tests/fixtures/docx_read.jsonl");

interface Case {
  fn: string;
  in: Record<string, unknown>;
  out?: unknown;
}

const httpOut = (e: unknown) => ({ status: (e as { statusCode?: number }).statusCode, message: (e as Error).message });

/** What the TypeScript gives for one case. */
async function answer(c: Case): Promise<unknown> {
  const i = c.in as { docx: string; text: string; hex: string; src: string; path: string; roots: string[] };
  switch (c.fn) {
    case "constants":
      return { maxDocxBytes: MAX_DOCX_BYTES, docxMime: DOCX_MIME };
    case "docxToMarkdown": {
      const saved: Array<[string, number]> = [];
      try {
        const md = await docxToMarkdown(new Uint8Array(Buffer.from(i.docx, "base64")), async (d, m) => {
          saved.push([m, d.length]);
          return `asset-${saved.length}`;
        });
        return { md, saved };
      } catch (e) {
        return httpOut(e);
      }
    }
    case "docxLossyFeatures":
      return docxLossyFeatures(new Uint8Array(Buffer.from(i.docx, "base64")));
    case "isRtlText":
      return isRtlText(i.text);
    case "imageInfo":
      return imageInfo(new Uint8Array(Buffer.from(i.hex, "hex"))) ?? null;
    case "dataUrlImage": {
      const img = dataUrlImage(i.src);
      return img ? { hex: Buffer.from(img.data).toString("hex"), mimeType: img.mimeType } : null;
    }
    case "guardDocxPath":
      try {
        await guardDocxPath(i.path, i.roots);
        return { ok: true };
      } catch (e) {
        return httpOut(e);
      }
    default:
      throw new Error(c.fn);
  }
}

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** A zip of the given parts, as made by hand (no Word library). */
async function zipOf(parts: Record<string, string | Uint8Array>): Promise<string> {
  const { zipSync, strToU8 } = await import("fflate");
  const files: Record<string, Uint8Array> = {};
  for (const [name, body] of Object.entries(parts)) files[name] = typeof body === "string" ? strToU8(body) : body;
  return Buffer.from(zipSync(files)).toString("base64");
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const TYPES = '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
const ROOT_RELS = '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';

/** A hand-made .docx whose body is the given XML. */
const bodyDoc = (body: string, more: Record<string, string> = {}) =>
  zipOf({ "[Content_Types].xml": TYPES, "_rels/.rels": ROOT_RELS, "word/document.xml": `<?xml version="1.0" encoding="UTF-8"?><w:document ${W}><w:body>${body}</w:body></w:document>`, ...more });

const para = (text: string, props = "") => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ""}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** Documents made with the docx library: what Word files of KesherAI look like. */
async function libraryDocs(): Promise<Record<string, string>> {
  const D = await import("docx");
  const run = (t: string, o: object = {}) => new D.TextRun({ text: t, ...o });
  const cell = (t: string, o: object = {}) => new D.TableCell({ children: [new D.Paragraph({ children: [run(t, o)] })] });
  const pack = async (children: Array<InstanceType<typeof D.Paragraph> | InstanceType<typeof D.Table>>) =>
    Buffer.from(
      await D.Packer.toBuffer(
        new D.Document({
          numbering: { config: [{ reference: "num", levels: [{ level: 0, format: D.LevelFormat.DECIMAL, text: "%1.", alignment: D.AlignmentType.START }, { level: 1, format: D.LevelFormat.DECIMAL, text: "%2.", alignment: D.AlignmentType.START }] }] },
          sections: [{ children }],
        }),
      ),
    ).toString("base64");
  const png = () => new D.ImageRun({ type: "png", data: PNG, transformation: { width: 30, height: 20 }, altText: { name: "pic", description: "a pic [x]", title: "pic" } });
  return {
    rich: await pack([
      new D.Paragraph({ heading: D.HeadingLevel.HEADING_1, children: [run("Plan")] }),
      new D.Paragraph({ heading: D.HeadingLevel.HEADING_2, children: [run("Part "), run("two", { bold: true })] }),
      new D.Paragraph({ bidirectional: true, children: [run("שלום עולם, זו פסקה בעברית", { rightToLeft: true }), run(" מודגש", { bold: true, rightToLeft: true })] }),
      new D.Paragraph({ children: [run("See "), new D.ExternalHyperlink({ link: "https://example.com/a(b) c", children: [run("the site", { style: "Hyperlink" })] }), run(" and "), run("italic", { italics: true }), run(" "), run("both", { bold: true, italics: true }), run(" "), run("gone", { strike: true })] }),
      new D.Paragraph({ children: [run("one "), run("two ", { bold: true }), run("three", { bold: true }), run(" x"), new D.TextRun({ text: "after break", break: 1 })] }),
      new D.Paragraph({ bullet: { level: 0 }, children: [run("first")] }),
      new D.Paragraph({ bullet: { level: 1 }, children: [run("nested")] }),
      new D.Paragraph({ bullet: { level: 0 }, children: [run("second ", {}), run("bold", { bold: true })] }),
      new D.Paragraph({ numbering: { reference: "num", level: 0 }, children: [run("step one")] }),
      new D.Paragraph({ numbering: { reference: "num", level: 1 }, children: [run("sub step")] }),
      new D.Paragraph({ numbering: { reference: "num", level: 0 }, children: [run("step two")] }),
      new D.Table({ rows: [new D.TableRow({ children: [cell("Name", { bold: true }), cell("Qty", { bold: true })] }), new D.TableRow({ children: [cell("Apple | pie"), cell("3")] }), new D.TableRow({ children: [cell("Plum")] })] }),
      new D.Paragraph({ children: [png()] }),
      new D.Paragraph({ children: [run("Text with *star*, _under_, `tick`, [link] and \\ slash")] }),
      new D.Paragraph({ children: [run("# not a heading")] }),
      new D.Paragraph({ children: [run("1. not a list")] }),
      new D.Paragraph({ children: [run("- not a bullet")] }),
      new D.Paragraph({ children: [] }),
      new D.Paragraph({ children: [run("   ")] }),
      new D.Paragraph({ heading: D.HeadingLevel.HEADING_3, children: [run("כותרת ", { rightToLeft: true }), run("מודגשת", { bold: true, rightToLeft: true })] }),
      new D.Paragraph({ children: [run("Last "), png(), run(" line")] }),
    ]),
    plain: await pack([new D.Paragraph({ children: [run("Just one line.")] })]),
    underline: await pack([new D.Paragraph({ alignment: D.AlignmentType.CENTER, children: [run("Styled", { underline: {}, color: "FF0000", font: "Arial" }), new D.PageBreak()] })]),
  };
}

async function cases(): Promise<Case[]> {
  const out: Case[] = [{ fn: "constants", in: {} }];
  const docs = await libraryDocs();
  for (const docx of Object.values(docs)) out.push({ fn: "docxToMarkdown", in: { docx } }, { fn: "docxLossyFeatures", in: { docx } });

  const hand: string[] = [
    await bodyDoc(para("Title text", '<w:pStyle w:val="Heading1"/>') + para("Plain &amp; simple &lt;b&gt; &#1488;&#x5d1; text") + para("")),
    await bodyDoc(
      `<w:p><w:r><w:t>Go </w:t></w:r><w:hyperlink w:anchor="top"><w:r><w:t>up</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> now</w:t></w:r></w:p>` +
        `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t> not bold</w:t></w:r><w:r><w:tab/><w:t>after tab</w:t></w:r></w:p>`,
    ),
    await bodyDoc(`<w:sdt><w:sdtContent>${para("Inside a content control")}</w:sdtContent></w:sdt><w:p><w:ins w:id="1"><w:r><w:t>inserted</w:t></w:r></w:ins><w:del w:id="2"><w:r><w:delText>deleted</w:delText></w:r></w:del></w:p>`),
    await bodyDoc("<w:p><w:r><w:t>broken"),
    await zipOf({ "[Content_Types].xml": TYPES, "word/other.xml": "<a/>" }),
    Buffer.from("PK\u0003\u0004 but not a zip").toString("base64"),
    Buffer.from("not a zip at all").toString("base64"),
    Buffer.from("PK").toString("base64"),
    "",
  ];
  for (const docx of hand) out.push({ fn: "docxToMarkdown", in: { docx } });

  const lossy: string[] = [
    await bodyDoc(para("x", '<w:rPr><w:u w:val="single"/></w:rPr>')),
    await bodyDoc("<w:p><w:r><w:rPr><w:u w:val=\"none\"/><w:color w:val=\"auto\"/></w:rPr><w:t>x</w:t></w:r></w:p>"),
    await bodyDoc('<w:p><w:r><w:rPr><w:u w:val="false"/><w:color w:val="000000"/></w:rPr><w:t>x</w:t></w:r></w:p>'),
    await bodyDoc('<w:p><w:r><w:rPr><w:u/><w:color w:val="FF0000"/></w:rPr><w:t>x</w:t></w:r></w:p>'),
    await bodyDoc('<w:p><w:pPr><w:jc w:val="left"/></w:pPr></w:p><w:p><w:pPr><w:jc w:val="both"/></w:pPr></w:p><w:p><w:pPr><w:jc w:val="start"/></w:pPr></w:p>'),
    await bodyDoc('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>'),
    await bodyDoc('<w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p>'),
    await bodyDoc('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'),
    await bodyDoc('<w:p><w:r><w:br w:type="textWrapping"/></w:r></w:p>'),
    await bodyDoc('<w:p><w:r><w:br/></w:r></w:p>'),
    await bodyDoc('<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr></w:r></w:p>'),
    await bodyDoc('<w:p><w:r><w:rPr><w:rFonts/></w:rPr></w:r><w:rFontsX/></w:p>'),
    await bodyDoc('<w:p><w:r><w:rPr><w:uu w:val="single"/><w:colors w:val="red"/></w:rPr></w:r></w:p>'),
    await bodyDoc('<w:p><w:u <w:u <w:u w:val="single"/><w:color\tw:val="ff00ff"/></w:p>'),
    await bodyDoc("<w:p><w:r><w:br\nw:type=\"page\"/></w:r><w:br <w:br w:type=\"page\"</w:p>"),
    await bodyDoc("<w:p>nothing special</w:p>"),
    await zipOf({ "[Content_Types].xml": TYPES }),
    Buffer.from("not a zip at all").toString("base64"),
    "",
  ];
  for (const docx of lossy) out.push({ fn: "docxLossyFeatures", in: { docx } });

  const texts = ["", "abc", "שלום", "שלום world", "שלום ab", "ab אב", "ab אבג", "שָׁלוֹם", "שָׁלוֹם ab", "مرحبا", "مرحبا hello world", "123 456", "שלום 123", "🙂 שלום", "𠮷野 אב", "ﬡ ab", "ݐ ab", "a֑", "İstanbul אב ג"];
  for (const text of texts) out.push({ fn: "isRtlText", in: { text } });

  const hex = (...b: number[]) => Buffer.from(b).toString("hex");
  const jpeg = (...segments: number[][]) => hex(0xff, 0xd8, ...segments.flat());
  const sof = (m: number) => [0xff, m, 0, 11, 8, 0x01, 0x2c, 0x02, 0x58, 3, 1, 0x22, 0];
  const images = [
    PNG.toString("hex"),
    PNG.subarray(0, 24).toString("hex"),
    PNG.subarray(0, 25).toString("hex"),
    hex(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x20, 0x01, 0x00),
    hex(0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x10, 0x00, 0x20, 0x01),
    jpeg(sof(0xc0)),
    jpeg([0xff, 0xe0, 0, 4, 0, 0], sof(0xc2)),
    jpeg([0xff, 0xe0, 0, 4, 0, 0], [0xff, 0xc4, 0, 4, 0, 0], sof(0xc1)),
    jpeg([0xff, 0xc8, 0, 4, 0, 0], sof(0xc0)),
    jpeg([0xff, 0xe0, 0, 4, 0, 0], [0x00, 0x00, 0, 4, 0, 0], sof(0xc0)),
    jpeg([0xff, 0xe0, 0, 4, 0, 0]),
    hex(0xff, 0xd8),
    hex(0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0),
    "",
    hex(0x89, 0x50),
    hex(0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0),
  ];
  for (const h of images) out.push({ fn: "imageInfo", in: { hex: h } });

  const b64 = PNG.toString("base64");
  const urls = [
    `data:image/png;base64,${b64}`,
    "data:image/svg+xml;base64,PHN2Zz4=",
    "data:image/x-icon.v2;base64,QUJD",
    "data:image/png;base64,QQ==QQ==",
    "data:image/png;base64,QUJDRA",
    "data:image/png;base64,Q",
    "data:image/png;base64,QU",
    "data:image/png;base64,",
    "data:image/png;base64,QUJD\n",
    "data:image/png;base64,QU JD",
    "data:image/png,QUJD",
    "data:text/plain;base64,QUJD",
    "data:image/;base64,QUJD",
    "data:image/pn g;base64,QUJD",
    "xdata:image/png;base64,QUJD",
    "https://example.com/a.png",
    "",
  ];
  for (const src of urls) out.push({ fn: "dataUrlImage", in: { src } });

  const paths: Array<[string, string[]]> = [
    ["", []],
    ["a.docx", ["/no/such/root"]],
    ["/x/a.txt", ["/no/such/root"]],
    ["/x/.docx", ["/no/such/root"]],
    ["/x/a\0.docx", ["/no/such/root"]],
    ["/x/a.docx.", ["/no/such/root"]],
    ["/x/a.docx", []],
    ["/x/A.DOCX", ["/no/such/root-1", "/no/such/root-2"]],
    ["/x/שלום.docx", ["/no/such/root"]],
  ];
  for (const [path, roots] of paths) out.push({ fn: "guardDocxPath", in: { path, roots } });
  return out;
}

test("the Rust port's fixture matches docx-io.ts for the reading half", async () => {
  if (process.env.KESHER_GOLDEN_WRITE === "1") {
    assert.ok(!existsSync(FIXTURE), "the fixture exists already: it is never overwritten");
    const written: Case[] = [];
    for (const c of await cases()) written.push({ fn: c.fn, in: c.in, out: await answer(c) });
    mkdirSync(dirname(FIXTURE), { recursive: true });
    writeFileSync(FIXTURE, written.map((c) => `${JSON.stringify(c)}\n`).join(""));
  }
  const lines = readFileSync(FIXTURE, "utf8").split("\n").filter(Boolean);
  assert.ok(lines.length > 90, "the fixture has its cases");
  const seen = new Set<string>();
  for (const line of lines) {
    const c = JSON.parse(line) as Case;
    seen.add(c.fn);
    assert.deepEqual(await answer(c), c.out, line.slice(0, 200));
  }
  assert.equal(seen.size, 7, "every function has cases");
});
