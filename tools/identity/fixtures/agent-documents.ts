/** Golden fixtures of office.ts and documents.ts for tests/agent_documents.rs (K123). Made up. */
import { deflateRawSync } from "node:zlib";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { documentText, formatPages, readDocumentTool } from "../../../packages/agent/src/documents.js";
import { csvRows, markupText, openZip, sheetText, xlsxSheets } from "../../../packages/agent/src/office.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const le = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); for (let i = 0, v = n; i < bytes; i++, v = Math.floor(v / 256)) b[i] = v % 256; return b; };
type Entry = [string, string | Buffer, { method?: number; size?: number }?];
/** A zip as openZip reads it (no checksums: it does not look at them). */
function zip(entries: Entry[]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  for (const [name, content, o] of entries) {
    const data = Buffer.from(content);
    const method = o?.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const size = o?.size ?? data.length;
    const file = Buffer.from(name);
    const local = Buffer.concat([le(0x04034b50, 4), le(20, 2), le(0, 2), le(method, 2), le(0, 8), le(packed.length, 4), le(size, 4), le(file.length, 2), le(0, 2), file, packed]);
    central.push(Buffer.concat([le(0x02014b50, 4), le(20, 2), le(20, 2), le(0, 2), le(method, 2), le(0, 8), le(packed.length, 4), le(size, 4), le(file.length, 2), le(0, 6), le(0, 2), le(0, 4), le(at, 4), file]));
    locals.push(local);
    at += local.length;
  }
  const dir = Buffer.concat(central);
  return Buffer.concat([...locals, dir, le(0x06054b50, 4), le(0, 4), le(entries.length, 2), le(entries.length, 2), le(dir.length, 4), le(at, 4), le(0, 2)]);
}

const sheet = (rows: string) => `<worksheet><sheetData>${rows}</sheetData></worksheet>`;
const long = "A sentence about the made-up shop. ".repeat(150) + "\n\nAnother paragraph, קצת עברית 🙂. ".repeat(120);
const xlsx = zip([
  ["xl/sharedStrings.xml", "<sst><si><t>Name</t></si><si><r><t>Two </t></r><r><t xml:space=\"preserve\">runs &amp; more</t></r></si><si><t>&#x5D0;&#65; &unknown; &quot;q&quot;</t></si></sst>"],
  ["xl/workbook.xml", '<workbook><sheets><sheet name="One &amp; only" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/><sheet name="Gone" r:id="rId9"/></sheets></workbook>'],
  ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="x" Target="/xl/worksheets/sheet2.xml"/></Relationships>'],
  ["xl/worksheets/sheet1.xml", sheet('<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>\n<row r="2"><c r="B2" t="b"><v>1</v></c><c t="b"><v>0</v></c><c r="A2"><v>3.5</v></c><c r="E2" t="inlineStr"><is><t>in\tline</t></is></c><c r="F2"/><c r="G2" t="s"><v>99</v></c><c r="H2" t="s"></c><c r="I2" t="s"><v></v></c></row><row r="3"></row>')],
  ["xl/worksheets/sheet2.xml", sheet('<row><c t="s"><v>2</v></c></row>'.repeat(3)), { method: 0 }],
]);
const pptx = zip([
  ["ppt/slides/slide10.xml", "<p:sld><a:p><a:r><a:t>Last</a:t></a:r></a:p></p:sld>"],
  ["ppt/slides/slide2.xml", "<p:sld><a:p><a:r><a:t>Title </a:t></a:r><a:r><a:t>two</a:t></a:r></a:p><a:p><a:t>  </a:t></a:p><a:p><a:t>point &lt;1&gt;</a:t></a:p></p:sld>"],
  ["ppt/slides/slide1.xml", "<p:sld></p:sld>", { method: 9 }],
  ["ppt/slides/_rels/slide1.xml.rels", "x"],
]);
const page = (body: string) => `<html><head><title>no</title></head><body>${body}</body></html>`;
const epub = zip([
  ["META-INF/container.xml", '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'],
  ["OPS/book.opf", '<package><manifest><item id="a" href="text/one.xhtml"/><item href="text/two%20b.xhtml#top" id="b"/><item id="c" href="../OPS/text/empty.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/><itemref idref="c"/><itemref idref="zz"/></spine></package>'],
  ["OPS/text/one.xhtml", page(`<h1>One</h1><p>A&nbsp;&nbsp;b<br/>c<TAB/>d &mdash; &Hellip; &#0; &#1234567; &#x41; &copy; &amp;lt;</p><style>p{}</style><p>${long}</p>`)],
  ["OPS/text/two b.xhtml", page("<div>Two</div><ul><li>x</li><li>y</li></ul><text:h>head</text:h><br data-tab='1'>end<hr><pre>   spaced   </pre>")],
  ["OPS/text/empty.xhtml", page("  ")],
]);
const bare = zip([["b.html", "<p>bee</p>"], ["a.HTM", "<p>ay</p>"], ["note.txt", "no"]]);
const odt = zip([["content.xml", `<office:document-content><text:h>Heading</text:h><text:p>${long}</text:p><text:list-item><text:p>item<text:tab/>x</text:p></text:list-item></office:document-content>`]]);
const bomb = zip([["content.xml", "<p>abc</p>".repeat(50), { size: 10 }]]);

const files: Array<[string, Buffer]> = [
  ["book.XLSX", xlsx], ["deck.pptx", pptx], ["b.epub", epub], ["bare.epub", bare], ["t.odt", odt], ["lie.odt", bomb], ["notes.md", Buffer.from(long)], ["empty.txt", Buffer.alloc(0)],
  ["dense.txt", Buffer.from("x".repeat(7000))], [".xlsx", Buffer.from("plain")], ["broken.pptx", Buffer.from("not a zip at all, but long enough to be looked at")],
];
const folder = mkdtempSync(join(tmpdir(), "documents-"));
try {
  for (const [name, data] of files) {
    let out: unknown;
    try {
      const doc = await documentText(data, name);
      out = [doc.kind, doc.pages];
      writeFileSync(join(folder, name), data);
      for (const input of [{}, { from_page: 2 }, { from_page: 2, to_page: 2 }, { query: " Sentence  SHOP " }, { query: "zzz" }]) {
        const r = await readDocumentTool.run({ path: name, ...input }, { workspace: folder } as never);
        add("read", { name, ...input }, r.output);
      }
      add("format", { name, budget: 100 }, [formatPages(doc, 0, 99, 100).text, formatPages(doc, 0, 99, 100).last]);
    } catch (err) {
      out = (err as Error).message;
    }
    add("document", { name, hex: data.toString("hex") }, out);
  }
} finally {
  rmSync(folder, { recursive: true, force: true });
}
add("names", { hex: xlsx.toString("hex") }, openZip(xlsx).names);
add("sheets", { hex: xlsx.toString("hex"), max: 1 }, xlsxSheets(xlsx, 1).map((s) => [sheetText(s), s.more]));
for (const text of ['a,b,c\n1,"two, and\n""three""",\r\n', "a\tb\n", "", "x", '""', 'a"b,c\n\n\n', "1\n2\n3\n4\n"]) for (const max of [500, 2]) add("csv", { text, max }, csvRows(text, max));
for (const xml of ["", "<p>a</p><p></p><p></p><p>b</p>", "<script>x</script><SCRIPT a>y</SCRIPT>k", "&#x110000; &#12345678; &;& &amp", "a &LT; b", "<h>h</h><hx>no</hx><h7>no</h7>"]) add("markup", { xml }, markupText(xml));
writeGolden("agent-documents", cases);
