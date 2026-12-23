//! Office, EPUB, LibreOffice and text files as text by page (K123), as packages/agent's office.ts and documents.ts do
//! it: change them together. `tests/agent_documents.rs` replays what the TypeScript writes. PDF and Word (.docx) are
//! read by JavaScript libraries (unpdf, mammoth) and stay in TypeScript.

use std::sync::OnceLock;

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use crate::agent_rules::{js_space, pattern};

/// The most a file may unpack to, in total.
const MAX_TOTAL: u64 = 64 * 1024 * 1024;
const MAX_ENTRIES: usize = 4000;
/// Columns kept of a row (Excel has 16384); a made-up cell name cannot fill memory.
const MAX_COLUMN: u64 = 1 << 20;

macro_rules! re {
    ($source:expr) => {
        re!($source, false)
    };
    ($source:expr, $any_case:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| pattern($source, $any_case))
    }};
}

/// Each match with its groups (`None`: a group that did not take part), up to `N` of them.
fn matches<'a, const N: usize>(re: &RegexMatcher, text: &'a str) -> Vec<[Option<&'a str>; N]> {
    let mut out = Vec::new();
    let Ok(mut caps) = re.new_captures() else { return out };
    let _ = re.captures_iter(text.as_bytes(), &mut caps, |c| {
        out.push(std::array::from_fn(|i| c.get(i).and_then(|m| text.get(m.start()..m.end()))));
        true
    });
    out
}

fn first<'a>(re: &RegexMatcher, text: &'a str) -> Option<&'a str> {
    matches::<2>(re, text).first().and_then(|m| m[1])
}

fn replace(re: &RegexMatcher, text: &str, with: impl Fn(&str) -> &'static str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut last = 0;
    let _ = re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[last..m.start()]);
        out.push_str(with(&text[m.start()..m.end()]));
        last = m.end();
        true
    });
    out.push_str(&text[last..]);
    out
}

/// A zip's files by name, read on demand.
pub struct Zip<'a> {
    data: &'a [u8],
    /// Name, method, unpacked size, packed size and local header offset, in the directory's order.
    entries: Vec<(String, u16, u64, usize, usize)>,
    used: u64,
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(data.get(at..at.checked_add(2)?)?.try_into().ok()?))
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(data.get(at..at.checked_add(4)?)?.try_into().ok()?))
}

fn slice(data: &[u8], from: usize, len: usize) -> &[u8] {
    let from = from.min(data.len());
    &data[from..from.saturating_add(len).min(data.len())]
}

/// The error for a file that is not a zip.
pub const NOT_ZIP: &str = "This is not a valid Office file (no zip directory).";

impl<'a> Zip<'a> {
    pub fn open(data: &'a [u8]) -> Result<Zip<'a>, &'static str> {
        let end = (data.len().saturating_sub(65_557)..=data.len().checked_sub(22).ok_or(NOT_ZIP)?)
            .rev()
            .find(|&at| u32_at(data, at) == Some(0x0605_4b50))
            .ok_or(NOT_ZIP)?;
        let count = usize::from(u16_at(data, end + 10).unwrap_or(0)).min(MAX_ENTRIES);
        let mut at = u32_at(data, end + 16).unwrap_or(0) as usize;
        let mut entries: Vec<(String, u16, u64, usize, usize)> = Vec::new();
        let mut index = std::collections::HashMap::new();
        for _ in 0..count {
            if at.saturating_add(46) > data.len() || u32_at(data, at) != Some(0x0201_4b50) {
                break;
            }
            let short = |o: usize| u16_at(data, at + o).unwrap_or(0);
            let long = |o: usize| u32_at(data, at + o).unwrap_or(0);
            let (name_len, extra, comment) = (usize::from(short(28)), usize::from(short(30)), usize::from(short(32)));
            let name = String::from_utf8_lossy(slice(data, at + 46, name_len)).into_owned();
            let entry = (name.clone(), short(10), u64::from(long(24)), long(20) as usize, long(42) as usize);
            match index.get(&name) {
                Some(&i) => entries[i] = entry,
                None => {
                    index.insert(name, entries.len());
                    entries.push(entry);
                }
            }
            at += 46 + name_len + extra + comment;
        }
        Ok(Zip { data, entries, used: 0 })
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.entries.iter().map(|e| e.0.as_str())
    }

    /// A file's bytes; `None` when it is missing, damaged or too big.
    pub fn read(&mut self, name: &str) -> Option<Vec<u8>> {
        let (_, method, size, packed, local) = self.entries.iter().find(|e| e.0 == name)?;
        let data = self.data;
        if local.saturating_add(30) > data.len() || u32_at(data, *local) != Some(0x0403_4b50) || self.used + size > MAX_TOTAL {
            return None;
        }
        let start = local + 30 + usize::from(u16_at(data, local + 26)?) + usize::from(u16_at(data, local + 28)?);
        let body = slice(data, start, *packed);
        let out = match method {
            0 => body.to_vec(),
            // Never more than the entry says (nor the total left): a lying header stops here.
            8 => {
                let max = (*size).min(MAX_TOTAL - self.used).max(1) as usize;
                crate::gzip::inflate(body, max).map(|(out, _)| out).filter(|out| out.len() <= max)?
            }
            _ => return None,
        };
        self.used += out.len() as u64;
        Some(out)
    }

    /// The same as text; "" when it cannot be read.
    fn text(&mut self, name: &str) -> Option<String> {
        self.read(name).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
    }
}

/// Replaces `&name;`, `&#n;` and `&#xn;`; `with` answers `None` for one to leave as it is.
fn entities(s: &str, with: impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at + 1..];
        let body = tail.find(|c: char| !(c.is_ascii_alphanumeric() || c == '#')).filter(|&end| tail[end..].starts_with(';'));
        match body.and_then(|end| with(&tail[..end]).map(|text| (end, text))) {
            Some((end, text)) => {
                out.push_str(&text);
                rest = &tail[end + 1..];
            }
            None => {
                out.push('&');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The code of a numbered entity (`#65`, `#x41`), when it is one.
fn numbered(e: &str) -> Option<u32> {
    let digits = e.strip_prefix('#')?;
    let (digits, radix) = digits.strip_prefix(['x', 'X']).map_or((digits, 10), |d| (d, 16));
    if digits.is_empty() || !digits.chars().all(|c| c.is_digit(radix)) {
        return None;
    }
    Some(u32::from_str_radix(digits, radix).unwrap_or(u32::MAX))
}

fn unescape(s: &str) -> String {
    entities(s, |e| {
        Some(match e {
            "lt" => "<".into(),
            "gt" => ">".into(),
            "amp" => "&".into(),
            "quot" => "\"".into(),
            "apos" => "'".into(),
            _ => {
                let code = numbered(e).filter(|&n| n <= 0x10ffff)?;
                char::from_u32(code).unwrap_or('\u{fffd}').to_string()
            }
        })
    })
}

/// The text inside every `<tag>…</tag>` (any prefix) of `re`, joined.
fn texts_of(xml: &str, re: &RegexMatcher) -> String {
    matches::<2>(re, xml).iter().map(|m| unescape(m[1].unwrap_or_default())).collect()
}

fn text_tags() -> &'static RegexMatcher {
    re!(r"<(?:(?-u:\w)+:)?t(?:{S}[^>]*)?>([^<]*)</(?:(?-u:\w)+:)?t>")
}

/// One sheet as rows of cell text.
#[derive(Debug, Clone, PartialEq)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    /// Rows left out (over the limit).
    pub more: usize,
}

fn column(letters: &str) -> u64 {
    letters.bytes().fold(0u64, |n, c| n.saturating_mul(26).saturating_add(u64::from(c - b'A') + 1)).saturating_sub(1)
}

/// An Excel workbook's sheets as rows of text (formulas as their last value).
pub fn xlsx_sheets(data: &[u8], max_rows: usize) -> Result<Vec<Sheet>, &'static str> {
    let mut zip = Zip::open(data)?;
    let strings = zip.text("xl/sharedStrings.xml").unwrap_or_default();
    let shared: Vec<String> = matches::<2>(re!(r"<si>([\s\S]*?)</si>"), &strings).iter().map(|m| texts_of(m[1].unwrap_or_default(), text_tags())).collect();
    let book = zip.text("xl/workbook.xml").unwrap_or_default();
    let rels = zip.text("xl/_rels/workbook.xml.rels").unwrap_or_default();
    let targets: Vec<(&str, String)> = matches::<3>(re!(r#"<Relationship{B}[^>]*{B}Id="([^"]+)"[^>]*{B}Target="([^"]+)""#), &rels)
        .iter()
        .map(|m| {
            let path = m[2].unwrap_or_default();
            let path = path.strip_prefix('/').unwrap_or(path);
            (m[1].unwrap_or_default(), format!("xl/{}", path.strip_prefix("xl/").unwrap_or(path)))
        })
        .collect();
    let mut sheets = Vec::new();
    for found in matches::<3>(re!(r#"<sheet{B}[^>]*{B}name="([^"]*)"[^>]*{B}r:id="([^"]+)""#), &book) {
        let id = found[2].unwrap_or_default();
        let target = targets.iter().rev().find(|(i, _)| *i == id).map_or("", |(_, t)| t.as_str());
        let Some(xml) = zip.text(target) else { continue };
        let (mut rows, mut more) = (Vec::new(), 0);
        for r in matches::<2>(re!(r"<row{B}[^>]*>([\s\S]*?)</row>"), &xml) {
            if rows.len() >= max_rows {
                more += 1;
                continue;
            }
            let mut row: Vec<String> = Vec::new();
            for c in matches::<3>(re!(r"<c{B}([^>]*?)(?:/>|>([\s\S]*?)</c>)"), r[1].unwrap_or_default()) {
                let attrs = c[1].unwrap_or_default();
                let body = c[2].unwrap_or_default();
                let v = first(re!(r"<v>([^<]*)</v>"), body);
                let value = match first(re!(r#"{B}t="((?-u:\w)+)""#), attrs) {
                    Some("s") => v.map(|v| v.trim_matches(js_space)).and_then(|v| if v.is_empty() { Some(0) } else { v.parse::<usize>().ok() }).and_then(|i| shared.get(i).cloned()).unwrap_or_default(),
                    Some("inlineStr") => texts_of(body, text_tags()),
                    Some("b") => if v == Some("1") { "TRUE" } else { "FALSE" }.to_string(),
                    _ => unescape(v.unwrap_or_default()),
                };
                let col = first(re!(r#"{B}r="([A-Z]+)[0-9]+""#), attrs).map_or(row.len(), |letters| column(letters).min(MAX_COLUMN) as usize);
                if col >= row.len() {
                    row.resize(col, String::new());
                    row.push(value);
                } else {
                    row[col] = value;
                }
            }
            rows.push(row);
        }
        sheets.push(Sheet { name: unescape(found[1].unwrap_or_default()), rows, more });
    }
    Ok(sheets)
}

/// A PowerPoint deck's slides as text, in order (each paragraph on its own line).
pub fn pptx_slides(data: &[u8]) -> Result<Vec<String>, &'static str> {
    let mut zip = Zip::open(data)?;
    let mut slides: Vec<(f64, String)> = zip
        .names()
        .filter_map(|n| {
            let digits = n.strip_prefix("ppt/slides/slide")?.strip_suffix(".xml")?;
            (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())).then(|| (digits.parse().unwrap_or(f64::MAX), n.to_string()))
        })
        .collect();
    slides.sort_by(|a, b| a.0.total_cmp(&b.0));
    Ok(slides
        .iter()
        .map(|(_, name)| {
            let xml = zip.text(name).unwrap_or_default();
            let lines: Vec<String> = matches::<2>(re!(r"<a:p>([\s\S]*?)</a:p>"), &xml).iter().map(|p| texts_of(p[1].unwrap_or_default(), text_tags())).filter(|l| !l.trim_matches(js_space).is_empty()).collect();
            lines.join("\n")
        })
        .collect())
}

/// A sheet as tab-separated lines (what the model reads).
pub fn sheet_text(s: &Sheet) -> String {
    let lines: Vec<String> = s
        .rows
        .iter()
        .map(|r| {
            let cells: Vec<String> = r.iter().map(|c| replace(re!(r"[\t\r\n]+"), c, |_| " ")).collect();
            cells.join("\t").trim_end_matches('\t').to_string()
        })
        .collect();
    let more = if s.more > 0 { format!("\n… {} more rows", s.more) } else { String::new() };
    format!("Sheet \"{}\"\n{}{more}", s.name, lines.join("\n"))
}

/// Rows of a CSV or TSV file (quoted fields with commas, quotes and line breaks inside), and how many were left out.
pub fn csv_rows(text: &str, max_rows: usize, separator: Option<char>) -> (Vec<Vec<String>>, usize) {
    let separator = separator.unwrap_or_else(|| if text.split('\n').next().unwrap_or_default().contains('\t') { '\t' } else { ',' });
    let (mut rows, mut row, mut cell, mut quoted, mut more) = (Vec::new(), Vec::new(), String::new(), false, 0);
    let mut end_row = |row: &mut Vec<String>, cell: &mut String, rows: &mut Vec<Vec<String>>| {
        row.push(std::mem::take(cell));
        let done = std::mem::take(row);
        if rows.len() < max_rows {
            rows.push(done);
        } else {
            more += 1;
        }
    };
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' && chars.peek() == Some(&'"') {
                chars.next();
                cell.push('"');
            } else if c == '"' {
                quoted = false;
            } else {
                cell.push(c);
            }
        } else if c == '"' && cell.is_empty() {
            quoted = true;
        } else if c == separator {
            row.push(std::mem::take(&mut cell));
        } else if c == '\n' {
            end_row(&mut row, &mut cell, &mut rows);
        } else if c != '\r' {
            cell.push(c);
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        end_row(&mut row, &mut cell, &mut rows);
    }
    (rows, more)
}

/// The readable text of an XHTML or ODF XML part: blocks on their own lines, tags dropped, entities decoded.
pub fn markup_text(xml: &str) -> String {
    let s = replace(re!(r"<script[\s\S]*?</script>|<style[\s\S]*?</style>|<head[\s\S]*?</head>", true), xml, |_| "");
    let s = replace(re!(r"<(?:(?-u:\w)+:)?(?:br|tab){B}[^>]*/?>", true), &s, |tag| if tag.to_ascii_lowercase().contains("tab") { " " } else { "\n" });
    let s = replace(re!(r"</?(?:(?-u:\w)+:)?(?:p|div|h[1-6]|li|tr|section|article|blockquote|h|list-item|table-row){B}[^>]*>", true), &s, |_| "\n");
    let s = replace(re!(r"<[^>]+>"), &s, |_| "");
    let s = entities(&s, |e| {
        if let Some(digits) = e.strip_prefix('#') {
            // At most 7 decimal digits, or `x` and 6 hex ones.
            let n = numbered(e).filter(|_| digits.len() <= 7)?;
            return Some(if n > 0 && n <= 0x10ffff { char::from_u32(n).unwrap_or('\u{fffd}').to_string() } else { String::new() });
        }
        if e.is_empty() || !e.bytes().all(|b| b.is_ascii_alphabetic()) {
            return None;
        }
        let named = match e.to_ascii_lowercase().as_str() {
            "nbsp" => " ",
            "lt" => "<",
            "gt" => ">",
            "amp" => "&",
            "quot" => "\"",
            "apos" => "'",
            "shy" => "",
            "ndash" => "–",
            "mdash" => "—",
            "hellip" => "…",
            "rsquo" => "’",
            "lsquo" => "‘",
            "rdquo" => "”",
            "ldquo" => "“",
            _ => return None,
        };
        Some(named.to_string())
    });
    let s = replace(re!("[ \t\u{a0}]+"), &s, |_| " ");
    let s = replace(re!(" *\n *"), &s, |_| "\n");
    let s = replace(re!("\n{3,}"), &s, |_| "\n\n");
    s.trim_matches(js_space).to_string()
}

/// `decodeURIComponent`, keeping what it would refuse.
fn decode_component(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = s.get(at + 1..at + 3).filter(|h| bytes[at] == b'%' && h.bytes().all(|b| b.is_ascii_hexdigit())).and_then(|h| u8::from_str_radix(h, 16).ok());
        match code {
            Some(b) => {
                out.push(b);
                at += 3;
            }
            None => {
                out.push(bytes[at]);
                at += 1;
            }
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| s.to_string())
}

/// An EPUB book's chapters in reading order (the OPF spine), as text; at most 400.
pub fn epub_chapters(data: &[u8]) -> Result<Vec<String>, &'static str> {
    let mut zip = Zip::open(data)?;
    let container = zip.text("META-INF/container.xml").unwrap_or_default();
    let opf_path = first(re!(r#"full-path="([^"]+)""#), &container).map(str::to_string).or_else(|| zip.names().find(|n| n.ends_with(".opf")).map(str::to_string));
    let opf = opf_path.as_ref().and_then(|p| zip.text(p)).unwrap_or_default();
    let base = opf_path.as_ref().and_then(|p| p.rfind('/').map(|at| &p[..=at])).unwrap_or("");
    let items: Vec<(&str, &str)> = matches::<1>(re!(r"<(?:(?-u:\w)+:)?item{B}[^>]*>"), &opf)
        .iter()
        .filter_map(|m| {
            let tag = m[0]?;
            Some((first(re!(r#"{B}id="([^"]+)""#), tag)?, first(re!(r#"{B}href="([^"]+)""#), tag)?))
        })
        .collect();
    let join = |href: &str| {
        let full = format!("{base}{}", decode_component(href.split('#').next().unwrap_or_default()));
        let mut out: Vec<&str> = Vec::new();
        for part in full.split('/') {
            match part {
                ".." => {
                    out.pop();
                }
                "" | "." => {}
                part => out.push(part),
            }
        }
        out.join("/")
    };
    let mut order: Vec<String> = matches::<2>(re!(r#"<(?:(?-u:\w)+:)?itemref{B}[^>]*idref="([^"]+)""#), &opf).iter().filter_map(|m| items.iter().rev().find(|(id, _)| Some(*id) == m[1]).map(|(_, href)| join(href))).collect();
    if order.is_empty() {
        order = zip.names().filter(|n| {
            let low = n.to_ascii_lowercase();
            [".html", ".htm", ".xhtml", ".xhtm"].iter().any(|e| low.ends_with(e))
        }).map(str::to_string).collect();
        order.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    }
    Ok(order.iter().take(400).map(|n| markup_text(&zip.text(n).unwrap_or_default())).filter(|t| !t.is_empty()).collect())
}

/// A LibreOffice document's (.odt, .odp) text from its content.xml.
pub fn odf_text(data: &[u8]) -> Result<String, &'static str> {
    Ok(markup_text(&Zip::open(data)?.text("content.xml").unwrap_or_default()))
}

/// A document's text by page.
#[derive(Debug, Clone, PartialEq)]
pub struct DocumentText {
    pub name: String,
    pub pages: Vec<String>,
    /// `pdf`, `docx`, `xlsx`, `pptx` or `text`.
    pub kind: &'static str,
}

/// Cuts long text into parts at a paragraph or sentence end near `size` (UTF-16 units, as JavaScript counts).
fn chunk(text: &str, size: usize) -> Vec<String> {
    if text.is_empty() {
        return vec![String::new()];
    }
    let units: Vec<u16> = text.encode_utf16().collect();
    let trimmed = |u: &[u16]| String::from_utf16_lossy(u).trim_matches(js_space).to_string();
    let mut out = Vec::new();
    let mut rest = &units[..];
    while rest.len() > size {
        let last = |a: u16, b: u16| (0..=size.min(rest.len() - 2)).rev().find(|&i| rest[i] == a && rest[i + 1] == b);
        let newline = u16::from(b'\n');
        let mut cut = last(newline, newline).unwrap_or(0);
        if cut * 2 < size {
            cut = last(u16::from(b'.'), u16::from(b' ')).map_or(0, |i| i + 1);
        }
        if cut * 2 < size {
            cut = size;
        }
        out.push(trimmed(&rest[..cut]));
        rest = &rest[cut..];
    }
    out.push(trimmed(rest));
    out
}

/// The text of a PowerPoint, Excel, EPUB, LibreOffice or text file, by page; `None` for a PDF or Word file, which the
/// app reads.
pub fn document_text(data: &[u8], name: &str) -> Result<Option<DocumentText>, &'static str> {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let ext = base.rfind('.').filter(|&at| at > 0).map_or_else(String::new, |at| base[at..].to_lowercase());
    let (kind, pages): (&'static str, Vec<String>) = match ext.as_str() {
        ".pdf" | ".docx" => return Ok(None),
        ".xlsx" => ("xlsx", xlsx_sheets(data, 500)?.iter().flat_map(|s| chunk(&sheet_text(s), 6000)).collect()),
        ".pptx" => ("pptx", pptx_slides(data)?.iter().enumerate().map(|(i, t)| format!("Slide {}\n{t}", i + 1)).collect()),
        ".epub" => ("text", epub_chapters(data)?.iter().flat_map(|c| chunk(c, 6000)).collect()),
        ".odt" | ".odp" => ("docx", chunk(&odf_text(data)?, 3000)),
        _ => ("text", chunk(&String::from_utf8_lossy(data), 3000)),
    };
    Ok(Some(DocumentText { name: name.to_string(), pages, kind }))
}

/// Pages for the model, each marked with its number, within `budget` characters; and the last page included.
pub fn format_pages(doc: &DocumentText, from: usize, to: usize, budget: usize) -> (String, usize) {
    let label = match doc.kind {
        "pdf" => "page",
        "pptx" => "slide",
        _ => "part",
    };
    let mut parts: Vec<String> = Vec::new();
    let from = from.max(1);
    let (mut used, mut last) = (0, from - 1);
    for i in from..=to.min(doc.pages.len()) {
        let body = &doc.pages[i - 1];
        let body = if body.is_empty() { "(no text on this page — it may be a picture)" } else { body };
        let block = format!("--- {}, {label} {i} ---\n{body}", doc.name);
        let length = block.encode_utf16().count();
        if used + length > budget && !parts.is_empty() {
            break;
        }
        used += length;
        parts.push(block);
        last = i;
    }
    (parts.join("\n\n"), last)
}

/// `read_document`'s answer: the pages that mention every word of `query`, or a range of pages (0: not given).
pub fn read_document(doc: &DocumentText, query: &str, from: usize, to: usize) -> String {
    let total = doc.pages.len();
    let (name, many) = (&doc.name, if doc.kind == "pdf" { "pages" } else { "parts" });
    let query = query.trim_matches(js_space).to_lowercase();
    if !query.is_empty() {
        let words: Vec<&str> = query.split(js_space).filter(|w| !w.is_empty()).collect();
        let hits: Vec<usize> = doc.pages.iter().enumerate().filter(|(_, p)| {
            let p = p.to_lowercase();
            words.iter().all(|w| p.contains(w))
        }).map(|(i, _)| i + 1).collect();
        if hits.is_empty() {
            return format!("\"{query}\" is not in {name} ({total} {many}).");
        }
        let text: Vec<String> = hits.iter().take(15).map(|&i| format_pages(doc, i, i, 8000).0).collect();
        let shown = if hits.len() > 15 { " (first 15 shown)" } else { "" };
        return format!("{name}: {} page(s) mention it{shown}.\n\n{}", hits.len(), text.join("\n\n"));
    }
    let to = if to == 0 { total } else { to.min(total) };
    let (text, last) = format_pages(doc, from.max(1), to, 40_000);
    let more = if last < to {
        format!("\n\n(Read up to {} {last} of {total}. Call again with from_page: {} to read on.)", if doc.kind == "pdf" { "page" } else { "part" }, last + 1)
    } else {
        String::new()
    };
    format!("{name}: {total} {many}.\n\n{text}{more}")
}
