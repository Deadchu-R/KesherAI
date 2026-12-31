//! Markdown as a Word file (`docx-io.ts`: `markdownToDocx` and `writeDocxFile`), with our own OOXML writer over
//! [`crate::zip_write`] in place of the `docx` library. The XML differs from the library's; what `docx_read` reads
//! back is the same. Nothing calls it yet.

use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::docx_read::{DocxError, guard_docx_path, image_info, is_rtl_text};
use crate::zip_write::write_zip;

/// The most Markdown made into a document.
pub const MAX_MARKDOWN_BYTES: usize = 8 * 1024 * 1024;
/// The most table cells of one document (a single wide row widens every row).
const MAX_CELLS: usize = 100_000;
/// The most picture bytes of one document.
const MAX_IMAGE_BYTES: usize = 64 * 1024 * 1024;
/// How deep marks may nest; deeper text is kept as it is written.
const MAX_DEPTH: usize = 16;

const TOO_BIG: &str = "The document is too big.";

/// Reads a picture the Markdown points to.
pub type LoadImage<'a> = &'a mut dyn FnMut(&str) -> Option<Vec<u8>>;

#[derive(Clone, Copy, Default)]
struct Marks {
    bold: bool,
    italics: bool,
    strike: bool,
    code: bool,
    link: bool,
}

#[derive(Default)]
struct Paragraph {
    heading: usize,
    bullet: Option<usize>,
    ordered: Option<usize>,
    quote: bool,
    code: bool,
    rtl: bool,
}

struct Patterns {
    inline: RegexMatcher,
    fence: RegexMatcher,
    heading: RegexMatcher,
    row: RegexMatcher,
    rule: RegexMatcher,
    item: RegexMatcher,
    quote: RegexMatcher,
    line: RegexMatcher,
    next_block: RegexMatcher,
    hard_break: RegexMatcher,
}

impl Patterns {
    fn new() -> Patterns {
        let p = |source: &str| js::pattern(source, false);
        // `.` of JavaScript also stops at a carriage return and the two Unicode line ends.
        let inline = r"!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*\*(D+?)\*\*\*|\*\*(D+?)\*\*|`([^`]+)`|\*([^*\s](?:[^*]*[^*\s])?)\*|~~(D+?)~~|\\([\\`*_\[\]#>+.\-)(!~|])";
        Patterns {
            inline: p(&inline.replace('D', r"[^\n\r\x{2028}\x{2029}]")),
            fence: p(r"^```"),
            heading: p(r"^(#{1,6}){S}+(.*)$"),
            row: p(r"^{S}*\|.*\|{S}*$"),
            rule: p(r"^{S}*\|(?:{S}|[:|-])+\|{S}*$"),
            item: p(r"^({S}*)([-*+]|[0-9]+[.)]){S}+(.*)$"),
            quote: p(r"^>{S}?(.*)$"),
            line: p(r"^{S}*(?:---+|\*\*\*+|___+){S}*$"),
            next_block: p(r"^(#{1,6}{S}|```|>|{S}*([-*+]|[0-9]+[.)]){S}|{S}*\|)"),
            hard_break: p(r"( {2,}|\\)$"),
        }
    }
}

fn is(pattern: &RegexMatcher, text: &str) -> bool {
    pattern.is_match(text.as_bytes()).unwrap_or(false)
}

/// The groups of the first match from `at`: group `0` is the whole match.
fn groups<'t>(pattern: &RegexMatcher, text: &'t str, at: usize) -> Option<(usize, usize, Vec<Option<&'t str>>)> {
    let mut caps = pattern.new_captures().ok()?;
    if !pattern.captures_at(text.as_bytes(), at, &mut caps).ok()? {
        return None;
    }
    let whole = caps.get(0)?;
    let all = (0..caps.len()).map(|i| caps.get(i).and_then(|m| text.get(m.start()..m.end()))).collect();
    Some((whole.start(), whole.end(), all))
}

/// Text safe inside XML; what XML 1.0 cannot hold is dropped.
fn xml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\t' | '\n' | '\r' => out.push(c),
            c if c < ' ' || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
            c => out.push(c),
        }
    }
    out
}

/// Text as runs: a line break inside it is a break before the next run.
fn runs(text: &str, m: Marks, rtl: bool, out: &mut String) {
    for (i, part) in text.split('\n').enumerate() {
        out.push_str("<w:r><w:rPr>");
        if m.code {
            out.push_str("<w:rFonts w:ascii=\"Consolas\" w:hAnsi=\"Consolas\" w:cs=\"Consolas\"/>");
        }
        for (on, tag) in [(m.bold, "b"), (m.bold && rtl, "bCs"), (m.italics, "i"), (m.italics && rtl, "iCs"), (m.strike, "strike")] {
            if on {
                out.push_str(&format!("<w:{tag}/>"));
            }
        }
        if m.link {
            out.push_str("<w:color w:val=\"0563C1\"/><w:u w:val=\"single\"/>");
        }
        if rtl {
            out.push_str("<w:rtl/>");
        }
        out.push_str("</w:rPr>");
        if i > 0 {
            out.push_str("<w:br/>");
        }
        out.push_str(&format!("<w:t xml:space=\"preserve\">{}</w:t></w:r>", xml(part)));
    }
}

struct Writer<'a> {
    patterns: Patterns,
    load: LoadImage<'a>,
    body: String,
    /// Relationship targets after the two fixed ones: the picture or the link of `rId{n + 3}`.
    rels: Vec<(&'static str, String, bool)>,
    media: Vec<(String, Vec<u8>)>,
    image_bytes: usize,
    cells: usize,
}

impl Writer<'_> {
    fn relation(&mut self, kind: &'static str, target: String, external: bool) -> String {
        self.rels.push((kind, target, external));
        format!("rId{}", self.rels.len() + 2)
    }

    fn picture(&mut self, source: &str, alt: &str, out: &mut String) -> Result<bool, String> {
        let Some(data) = (self.load)(source) else { return Ok(false) };
        let Some(info) = image_info(&data) else { return Ok(false) };
        self.image_bytes = self.image_bytes.saturating_add(data.len());
        if self.image_bytes > MAX_IMAGE_BYTES {
            return Err(TOO_BIG.into());
        }
        let k = (560.0 / f64::from(info.width.max(1))).min(1.0);
        // 9525 EMU to a pixel; a header may claim any height, so it is capped at what Word takes.
        let emu = |side: u32| ((f64::from(side) * k).round().clamp(1.0, 100_000.0) as u64) * 9525;
        let (cx, cy) = (emu(info.width), emu(info.height));
        let n = self.media.len() + 1;
        let name = format!("image{n}.{}", info.kind);
        let id = self.relation("image", format!("media/{name}"), false);
        self.media.push((format!("word/media/{name}"), data));
        let alt = xml(if alt.is_empty() { "image" } else { alt });
        out.push_str(&format!(
            "<w:r><w:drawing><wp:inline><wp:extent cx=\"{cx}\" cy=\"{cy}\"/><wp:docPr id=\"{n}\" name=\"{alt}\" descr=\"{alt}\" title=\"{alt}\"/><a:graphic><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic><pic:nvPicPr><pic:cNvPr id=\"{n}\" name=\"{alt}\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed=\"{id}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{cx}\" cy=\"{cy}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>"
        ));
        Ok(true)
    }

    /// The inline XML of a piece of Markdown.
    fn inline(&mut self, text: &str, rtl: bool, marks: Marks, depth: usize, out: &mut String) -> Result<(), String> {
        let (mut at, mut from) = (0, 0);
        while depth < MAX_DEPTH && from < text.len() {
            let Some((start, end, m)) = groups(&self.patterns.inline, text, from) else { break };
            let group = |i: usize| m.get(i).copied().flatten();
            // The single star's look-behind: not after a star, a word character or a backslash.
            let before = start.checked_sub(1).and_then(|i| text.as_bytes().get(i));
            if group(8).is_some() && before.is_some_and(|&c| c == b'*' || c == b'\\' || c == b'_' || c.is_ascii_alphanumeric()) {
                from = start + 1;
                continue;
            }
            if start > at {
                runs(&text[at..start], marks, rtl, out);
            }
            (at, from) = (end, end);
            let inner = depth + 1;
            if let Some(source) = group(2) {
                let alt = group(1).unwrap_or_default();
                if !self.picture(source, alt, out)? {
                    let said = if alt.is_empty() { "[image]".to_string() } else { format!("[{alt}]") };
                    runs(&said, marks, rtl, out);
                }
            } else if let Some(address) = group(4) {
                let label = group(3).unwrap_or_default();
                let lower = address.to_ascii_lowercase();
                if ["http:", "https:", "mailto:"].iter().any(|s| lower.starts_with(s)) {
                    let mut kids = String::new();
                    self.inline(label, rtl, Marks { link: true, ..marks }, inner, &mut kids)?;
                    let id = self.relation("hyperlink", address.to_string(), true);
                    out.push_str(&format!("<w:hyperlink r:id=\"{id}\">{kids}</w:hyperlink>"));
                } else {
                    runs(label, marks, rtl, out);
                }
            } else if let Some(t) = group(5) {
                self.inline(t, rtl, Marks { bold: true, italics: true, ..marks }, inner, out)?;
            } else if let Some(t) = group(6) {
                self.inline(t, rtl, Marks { bold: true, ..marks }, inner, out)?;
            } else if let Some(t) = group(7) {
                runs(t, Marks { code: true, ..marks }, rtl, out);
            } else if let Some(t) = group(8) {
                self.inline(t, rtl, Marks { italics: true, ..marks }, inner, out)?;
            } else if let Some(t) = group(9) {
                self.inline(t, rtl, Marks { strike: true, ..marks }, inner, out)?;
            } else if let Some(t) = group(10) {
                runs(t, marks, rtl, out);
            }
        }
        if at < text.len() {
            runs(&text[at..], marks, rtl, out);
        }
        Ok(())
    }

    fn paragraph(&mut self, text: &str, o: &Paragraph) -> Result<(), String> {
        let rtl = o.rtl || is_rtl_text(&plain_text(text));
        let mut children = String::new();
        if o.code {
            runs(text, Marks { code: true, ..Marks::default() }, rtl, &mut children);
        } else {
            self.inline(text, rtl, Marks::default(), 0, &mut children)?;
        }
        let mut props = String::new();
        if o.heading > 0 {
            props.push_str(&format!("<w:pStyle w:val=\"Heading{}\"/>", o.heading));
        }
        if let Some((num, level)) = o.bullet.map(|l| (1, l)).or(o.ordered.map(|l| (2, l))) {
            props.push_str(&format!("<w:numPr><w:ilvl w:val=\"{}\"/><w:numId w:val=\"{num}\"/></w:numPr>", level.min(8)));
        }
        if o.quote {
            props.push_str("<w:pBdr><w:left w:val=\"single\" w:sz=\"12\" w:space=\"8\" w:color=\"AAAAAA\"/></w:pBdr>");
        }
        if rtl {
            props.push_str("<w:bidi/>");
        }
        if o.quote {
            props.push_str("<w:ind w:left=\"567\"/>");
        }
        self.body.push_str(&format!("<w:p><w:pPr>{props}</w:pPr>{children}</w:p>"));
        Ok(())
    }

    fn table(&mut self, rows: &[Vec<String>]) -> Result<(), String> {
        let cols = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
        self.cells = self.cells.saturating_add(cols.saturating_mul(rows.len()));
        if self.cells > MAX_CELLS {
            return Err(TOO_BIG.into());
        }
        let all: Vec<&str> = rows.iter().flatten().map(String::as_str).collect();
        let rtl = is_rtl_text(&plain_text(&all.join(" ")));
        // Widths in fiftieths of a percent.
        let width = 100 / cols * 50;
        self.body.push_str("<w:tbl><w:tblPr>");
        if rtl {
            self.body.push_str("<w:bidiVisual/>");
        }
        self.body.push_str("<w:tblW w:w=\"5000\" w:type=\"pct\"/><w:tblBorders>");
        for side in ["top", "left", "bottom", "right", "insideH", "insideV"] {
            self.body.push_str(&format!("<w:{side} w:val=\"single\" w:sz=\"4\" w:color=\"auto\"/>"));
        }
        self.body.push_str("</w:tblBorders></w:tblPr><w:tblGrid>");
        self.body.push_str(&"<w:gridCol w:w=\"100\"/>".repeat(cols));
        self.body.push_str("</w:tblGrid>");
        for (ri, row) in rows.iter().enumerate() {
            self.body.push_str(if ri == 0 { "<w:tr><w:trPr><w:tblHeader/></w:trPr>" } else { "<w:tr>" });
            for c in 0..cols {
                let cell = row.get(c).map_or("", String::as_str);
                let text = if ri == 0 && !cell.is_empty() { format!("**{cell}**") } else { cell.to_string() };
                self.body.push_str(&format!("<w:tc><w:tcPr><w:tcW w:w=\"{width}\" w:type=\"pct\"/></w:tcPr>"));
                self.paragraph(&text, &Paragraph { rtl, ..Paragraph::default() })?;
                self.body.push_str("</w:tc>");
            }
            self.body.push_str("</w:tr>");
        }
        self.body.push_str("</w:tbl><w:p/>");
        Ok(())
    }

    fn markdown(&mut self, md: &str) -> Result<(), String> {
        let md = md.replace('\r', "");
        let lines: Vec<&str> = md.split('\n').collect();
        let mut i = 0;
        while i < lines.len() {
            let line = lines[i];
            if js::trim(line).is_empty() {
                i += 1;
                continue;
            }
            if is(&self.patterns.fence, line) {
                let first = i + 1;
                i = first;
                while i < lines.len() && !is(&self.patterns.fence, lines[i]) {
                    i += 1;
                }
                let code = &lines[first.min(i)..i];
                for c in if code.is_empty() { &[""][..] } else { code } {
                    self.paragraph(c, &Paragraph { code: true, ..Paragraph::default() })?;
                }
            } else if let Some((_, _, m)) = groups(&self.patterns.heading, line, 0) {
                let level = m.get(1).copied().flatten().map_or(1, str::len);
                let text = m.get(2).copied().flatten().unwrap_or_default();
                self.paragraph(js::trim(text), &Paragraph { heading: level, ..Paragraph::default() })?;
            } else if is(&self.patterns.row, line) && lines.get(i + 1).is_some_and(|l| is(&self.patterns.rule, l)) {
                let mut rows = vec![cells(line)];
                i += 2;
                while i < lines.len() && is(&self.patterns.row, lines[i]) {
                    rows.push(cells(lines[i]));
                    i += 1;
                }
                i -= 1;
                self.table(&rows)?;
            } else if let Some((_, _, m)) = groups(&self.patterns.item, line, 0) {
                let group = |n: usize| m.get(n).copied().flatten().unwrap_or_default();
                let level = group(1).chars().map(|c| if c == '\t' { 2 } else { 1 }).sum::<usize>() / 2;
                let ordered = group(2).bytes().any(|b| b.is_ascii_digit());
                let o = if ordered { Paragraph { ordered: Some(level), ..Paragraph::default() } } else { Paragraph { bullet: Some(level), ..Paragraph::default() } };
                self.paragraph(group(3), &o)?;
            } else if let Some((_, _, m)) = groups(&self.patterns.quote, line, 0) {
                self.paragraph(m.get(1).copied().flatten().unwrap_or_default(), &Paragraph { quote: true, ..Paragraph::default() })?;
            } else if is(&self.patterns.line, line) {
                self.body.push_str("<w:p><w:pPr><w:pBdr><w:bottom w:val=\"single\" w:sz=\"6\" w:space=\"1\" w:color=\"999999\"/></w:pBdr></w:pPr></w:p>");
            } else {
                // Its lines up to a blank line or the next block; two spaces or a backslash at an end break the line.
                let mut text = js::trim(line).to_string();
                while i + 1 < lines.len() && !js::trim(lines[i + 1]).is_empty() && !is(&self.patterns.next_block, lines[i + 1]) {
                    text.push(if is(&self.patterns.hard_break, lines[i]) { '\n' } else { ' ' });
                    i += 1;
                    text.push_str(js::trim(lines[i]));
                }
                self.paragraph(&text, &Paragraph::default())?;
            }
            i += 1;
        }
        Ok(())
    }
}

/// A table line's cells.
fn cells(line: &str) -> Vec<String> {
    let t = js::trim(line);
    let t = t.strip_prefix('|').unwrap_or(t);
    let t = t.strip_suffix('|').unwrap_or(t);
    let mut out = vec![String::new()];
    let mut escaped = false;
    for c in t.chars() {
        match (c, out.last_mut()) {
            ('|', _) if !escaped => out.push(String::new()),
            // The backslash before a bar only keeps it in the cell.
            ('|', Some(cell)) => {
                cell.pop();
                cell.push('|');
            }
            (c, Some(cell)) => cell.push(c),
            (_, None) => {}
        }
        escaped = c == '\\';
    }
    out.iter().map(|c| js::trim(c).to_string()).collect()
}

/// The text without pictures, link addresses and marks, to tell its direction.
fn plain_text(md: &str) -> String {
    let without = |text: &str, pattern: &str, group: Option<usize>| {
        let pattern = js::pattern(pattern, false);
        let (mut out, mut at) = (String::new(), 0);
        while let Some((start, end, m)) = groups(&pattern, text, at) {
            out.push_str(&text[at..start]);
            out.push_str(group.and_then(|g| m.get(g).copied().flatten()).unwrap_or_default());
            at = end;
        }
        out.push_str(&text[at..]);
        out
    };
    let mut text = md.to_string();
    if text.contains('[') {
        text = without(&without(&text, r"!\[[^\]]*\]\([^)]*\)", None), r"\[([^\]]+)\]\([^)]*\)", Some(1));
    }
    text.retain(|c| !matches!(c, '*' | '`' | '~' | '\\'));
    text
}

const NS: &str = "xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"";
const DRAWING_NS: &str = "xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"";
const DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>";
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const WORD: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml";

fn styles() -> String {
    let mut out = format!("{DECLARATION}<w:styles {NS}><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/></w:style>");
    for (level, size) in [32, 26, 24, 22, 22, 22].into_iter().enumerate() {
        let n = level + 1;
        out.push_str(&format!("<w:style w:type=\"paragraph\" w:styleId=\"Heading{n}\"><w:name w:val=\"heading {n}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val=\"{level}\"/></w:pPr><w:rPr><w:b/><w:color w:val=\"2E74B5\"/><w:sz w:val=\"{size}\"/><w:szCs w:val=\"{size}\"/></w:rPr></w:style>"));
    }
    out + "</w:styles>"
}

fn numbering() -> String {
    let mut out = format!("{DECLARATION}<w:numbering {NS}>");
    for (id, ordered) in [(0, false), (1, true)] {
        out.push_str(&format!("<w:abstractNum w:abstractNumId=\"{id}\">"));
        for level in 0..9 {
            let (format, text) = if ordered { ("decimal", format!("%{}.", level + 1)) } else { ("bullet", "•".to_string()) };
            let left = 720 * (level + 1);
            out.push_str(&format!("<w:lvl w:ilvl=\"{level}\"><w:start w:val=\"1\"/><w:numFmt w:val=\"{format}\"/><w:lvlText w:val=\"{text}\"/><w:lvlJc w:val=\"start\"/><w:pPr><w:ind w:left=\"{left}\" w:hanging=\"360\"/></w:pPr></w:lvl>"));
        }
        out.push_str("</w:abstractNum>");
    }
    out + "<w:num w:numId=\"1\"><w:abstractNumId w:val=\"0\"/></w:num><w:num w:numId=\"2\"><w:abstractNumId w:val=\"1\"/></w:num></w:numbering>"
}

/// Markdown as the bytes of a Word file. `title` goes into the file's properties, not into the text.
///
/// # Errors
/// When the Markdown, its tables or its pictures are too big.
pub fn markdown_to_docx(title: &str, md: &str, load: LoadImage<'_>) -> Result<Vec<u8>, String> {
    if md.len() > MAX_MARKDOWN_BYTES {
        return Err(TOO_BIG.into());
    }
    let mut w = Writer { patterns: Patterns::new(), load, body: String::new(), rels: Vec::new(), media: Vec::new(), image_bytes: 0, cells: 0 };
    w.markdown(md)?;
    if w.body.is_empty() {
        w.body.push_str("<w:p/>");
    }
    let document = format!("{DECLARATION}<w:document {NS} {DRAWING_NS}><w:body>{}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>", w.body);
    let types = format!(
        "{DECLARATION}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Default Extension=\"png\" ContentType=\"image/png\"/><Default Extension=\"jpg\" ContentType=\"image/jpeg\"/><Default Extension=\"gif\" ContentType=\"image/gif\"/><Override PartName=\"/word/document.xml\" ContentType=\"{WORD}.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"{WORD}.styles+xml\"/><Override PartName=\"/word/numbering.xml\" ContentType=\"{WORD}.numbering+xml\"/><Override PartName=\"/docProps/core.xml\" ContentType=\"application/vnd.openxmlformats-package.core-properties+xml\"/></Types>"
    );
    let rels = |all: String| format!("{DECLARATION}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">{all}</Relationships>");
    let root = rels(format!("<Relationship Id=\"rId1\" Type=\"{REL}/officeDocument\" Target=\"word/document.xml\"/><Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties\" Target=\"docProps/core.xml\"/>"));
    let mut links = format!("<Relationship Id=\"rId1\" Type=\"{REL}/styles\" Target=\"styles.xml\"/><Relationship Id=\"rId2\" Type=\"{REL}/numbering\" Target=\"numbering.xml\"/>");
    for (n, (kind, target, external)) in w.rels.iter().enumerate() {
        let mode = if *external { " TargetMode=\"External\"" } else { "" };
        links.push_str(&format!("<Relationship Id=\"rId{}\" Type=\"{REL}/{kind}\" Target=\"{}\"{mode}/>", n + 3, xml(target)));
    }
    let core = format!("{DECLARATION}<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:title>{}</dc:title><dc:creator>KesherAI</dc:creator></cp:coreProperties>", xml(js::head(title, 160)));
    let (links, styles, numbering) = (rels(links), styles(), numbering());
    let mut files: Vec<(&str, &[u8])> = vec![
        ("[Content_Types].xml", types.as_bytes()),
        ("_rels/.rels", root.as_bytes()),
        ("docProps/core.xml", core.as_bytes()),
        ("word/document.xml", document.as_bytes()),
        ("word/styles.xml", styles.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
        ("word/_rels/document.xml.rels", links.as_bytes()),
    ];
    files.extend(w.media.iter().map(|(name, data)| (name.as_str(), data.as_slice())));
    write_zip(&files)
}

/// Writes a Word file over the original: the first time, the old file is kept beside it as `<name>.docx.bak`, and the
/// new one is written whole before it takes the old one's place. Gives the path and whether a copy was kept now.
///
/// # Errors
/// As [`guard_docx_path`], and status 500 when the disk refuses.
pub fn write_docx_file(path: &str, roots: &[PathBuf], data: &[u8]) -> Result<(PathBuf, bool), DocxError> {
    static TURN: AtomicU64 = AtomicU64::new(0);
    let abs = guard_docx_path(path, roots)?;
    let failed = |e: std::io::Error| DocxError { status: 500, message: e.to_string() };
    let beside = |end: String| {
        let mut name = abs.clone().into_os_string();
        name.push(end);
        PathBuf::from(name)
    };
    let mut bak = false;
    let copy = beside(".bak".into());
    // A link at the copy's name counts as a copy: nothing is ever written through it.
    if abs.is_file() && fs::symlink_metadata(&copy).is_err() {
        fs::copy(&abs, &copy).map_err(failed)?;
        bak = true;
    }
    let tmp = beside(format!(".{}.{}.tmp", std::process::id(), TURN.fetch_add(1, Ordering::Relaxed)));
    let written = fs::File::create_new(&tmp).and_then(|mut f| f.write_all(data)).and_then(|()| fs::rename(&tmp, &abs));
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(failed(e));
    }
    Ok((abs, bak))
}
