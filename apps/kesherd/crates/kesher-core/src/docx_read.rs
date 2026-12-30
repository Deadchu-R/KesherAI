//! The reading half of `packages/core/src/docx-io.ts`: a Word file as Markdown, the layout the round trip drops, and the
//! small helpers around them. The TypeScript reads the file with `mammoth`; this reads the same parts of the zip
//! (`crate::zip`) with a small XML reader of its own (headings, lists, tables, links, bold, italic, strike, line breaks,
//! pictures) and then follows `blocksMd` of the TypeScript step by step, so the Markdown is the same. Nothing calls it yet.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;

use crate::agent_files::resolve_in_workspace;
use crate::zip::{read_zip, Limits};

/// The biggest Word file brought in.
pub const MAX_DOCX_BYTES: usize = 30 * 1024 * 1024;
/// MIME type of a .docx.
pub const DOCX_MIME: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/// The largest `word/document.xml` the lossy-layout scan unpacks.
const MAX_DOCUMENT_XML: u64 = 64 * 1024 * 1024;

/// An error with the status the route answers with, as `httpError` of the TypeScript.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocxError {
    pub status: u16,
    pub message: String,
}

fn http_error(status: u16, message: &str) -> DocxError {
    DocxError { status, message: message.to_string() }
}

/// Keeps a picture and says the address the Markdown uses for it: `(bytes, mime type)`.
pub type SaveImage<'a> = &'a mut dyn FnMut(&[u8], &str) -> String;

/// What JavaScript's `\s` (and `trim`) counts as white space.
fn js_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

fn trim(s: &str) -> &str {
    s.trim_matches(js_space)
}

/// `s.replace(/\s+/g, " ")`.
fn collapse(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_space = false;
    for c in s.chars() {
        if js_space(c) {
            if !in_space {
                out.push(' ');
            }
            in_space = true;
        } else {
            in_space = false;
            out.push(c);
        }
    }
    out
}

// ---------------------------------------------------------------- paths

/// `path.extname`, lower-cased.
fn extension(path: &str) -> String {
    let base = path.rsplit(['/', '\\']).next().unwrap_or("");
    match base.rfind('.') {
        Some(at) if at > 0 && base != ".." => base[at..].to_lowercase(),
        _ => String::new(),
    }
}

/// A path the model or a route gave, checked: it must be an absolute .docx path inside one of the allowed folders (no
/// `..`, no link leading out).
///
/// # Errors
/// Status 400 (not a .docx path) or 403 (outside the allowed folders).
pub fn guard_docx_path(path: &str, roots: &[PathBuf]) -> Result<PathBuf, DocxError> {
    if path.is_empty() || path.contains('\0') || !Path::new(path).has_root() || extension(path) != ".docx" {
        return Err(http_error(400, "Give the full path of a .docx file."));
    }
    for root in roots {
        if let Ok(found) = resolve_in_workspace(root, path) {
            return Ok(found);
        }
    }
    Err(http_error(403, "This file is not in a folder KesherAI may use (Documents, Desktop, Downloads...)."))
}

// ---------------------------------------------------------------- XML

struct El {
    name: String,
    attrs: Vec<(String, String)>,
    kids: Vec<Xml>,
}

enum Xml {
    El(El),
    Text(String),
}

impl El {
    fn new(name: &str) -> El {
        El { name: name.to_string(), attrs: Vec::new(), kids: Vec::new() }
    }

    fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn elements(&self) -> impl Iterator<Item = &El> {
        self.kids.iter().filter_map(|k| if let Xml::El(e) = k { Some(e) } else { None })
    }

    fn child(&self, name: &str) -> Option<&El> {
        self.elements().find(|e| e.name == name)
    }

    fn descendant(&self, name: &str) -> Option<&El> {
        for e in self.elements() {
            if e.name == name {
                return Some(e);
            }
            if let Some(found) = e.descendant(name) {
                return Some(found);
            }
        }
        None
    }

    fn text(&self) -> String {
        self.kids
            .iter()
            .map(|k| match k {
                Xml::Text(t) => t.clone(),
                Xml::El(e) => e.text(),
            })
            .collect()
    }

    /// The `w:val` of a child property, when there is the child.
    fn val_of(&self, child: &str) -> Option<&str> {
        self.child(child).map(|c| c.attr("w:val").unwrap_or(""))
    }

    /// A switch property (`w:b`): on unless its value says off.
    fn on(&self, child: &str) -> bool {
        self.child(child).is_some_and(|c| !matches!(c.attr("w:val"), Some("false" | "0" | "off")))
    }
}

fn unescape_xml(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let decoded = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => '&',
                "lt" => '<',
                "gt" => '>',
                "quot" => '"',
                "apos" => '\'',
                _ => {
                    let n = match name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => name.strip_prefix('#')?.parse().ok()?,
                    };
                    char::from_u32(n).filter(|&c| c != '\0')?
                }
            };
            Some((c, end + 1))
        });
        match decoded {
            Some((c, used)) => {
                out.push(c);
                rest = &rest[used..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The index of the `>` that closes the tag at the start of `rest` (quotes may hold a `>`).
fn tag_end(rest: &str) -> Option<usize> {
    let mut quote = 0u8;
    for (i, &b) in rest.as_bytes().iter().enumerate() {
        match (quote, b) {
            (0, b'"' | b'\'') => quote = b,
            (0, b'>') => return Some(i),
            (q, _) if q != 0 && b == q => quote = 0,
            _ => {}
        }
    }
    None
}

fn parse_tag(inner: &str) -> Option<El> {
    let inner = inner.trim_start();
    let name_end = inner.find(|c: char| c.is_whitespace()).unwrap_or(inner.len());
    let mut el = El::new(&inner[..name_end]);
    let mut rest = inner[name_end..].trim_start();
    while !rest.is_empty() {
        let eq = rest.find('=')?;
        let key = rest[..eq].trim().to_string();
        let after = rest[eq + 1..].trim_start();
        let quote = after.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        let close = after[1..].find(quote)?;
        el.attrs.push((key, unescape_xml(&after[1..1 + close])));
        rest = after[close + 2..].trim_start();
    }
    Some(el)
}

/// A well-formed XML part as a tree (comments, processing instructions and a doctype are skipped); `None` when it is not.
fn parse_xml(src: &str) -> Option<El> {
    let mut stack = vec![El::new("#root")];
    let mut i = 0;
    while i < src.len() {
        let rest = &src[i..];
        if !rest.starts_with('<') {
            let end = rest.find('<').unwrap_or(rest.len());
            stack.last_mut()?.kids.push(Xml::Text(unescape_xml(&rest[..end])));
            i += end;
        } else if rest.starts_with("<!--") {
            i += rest.find("-->")? + 3;
        } else if let Some(body) = rest.strip_prefix("<![CDATA[") {
            let end = body.find("]]>")?;
            stack.last_mut()?.kids.push(Xml::Text(body[..end].to_string()));
            i += 9 + end + 3;
        } else if rest.starts_with("<?") {
            i += rest.find("?>")? + 2;
        } else if rest.starts_with("<!") {
            i += rest.find('>')? + 1;
        } else if let Some(body) = rest.strip_prefix("</") {
            let end = body.find('>')?;
            let done = stack.pop()?;
            if done.name != body[..end].trim() || stack.is_empty() {
                return None;
            }
            stack.last_mut()?.kids.push(Xml::El(done));
            i += 2 + end + 1;
        } else {
            let end = tag_end(rest)?;
            let inner = &rest[1..end];
            let empty = inner.ends_with('/');
            let el = parse_tag(inner.strip_suffix('/').unwrap_or(inner))?;
            i += end + 1;
            if empty {
                stack.last_mut()?.kids.push(Xml::El(el));
            } else {
                if stack.len() > 256 {
                    return None;
                }
                stack.push(el);
            }
        }
    }
    if stack.len() != 1 {
        return None;
    }
    stack.pop()?.kids.into_iter().find_map(|k| if let Xml::El(e) = k { Some(e) } else { None })
}

// ---------------------------------------------------------------- the tree of HTML-like blocks

#[derive(Clone)]
struct Node {
    tag: &'static str,
    attrs: Vec<(&'static str, String)>,
    kids: Vec<Kid>,
}

#[derive(Clone)]
enum Kid {
    Text(String),
    Node(Node),
}

impl Node {
    fn new(tag: &'static str, kids: Vec<Kid>) -> Node {
        Node { tag, attrs: Vec::new(), kids }
    }

    fn attr(&self, name: &str) -> &str {
        self.attrs.iter().find(|(k, _)| *k == name).map_or("", |(_, v)| v.as_str())
    }
}

/// Adds a piece to a list of children: text joins the text before it and a mark joins the same mark before it (as the
/// simplified HTML of `mammoth` does, so `**a****b**` never appears).
fn append(out: &mut Vec<Kid>, kid: Kid) {
    match kid {
        Kid::Text(t) => match out.last_mut() {
            Some(Kid::Text(before)) => before.push_str(&t),
            _ if t.is_empty() => {}
            _ => out.push(Kid::Text(t)),
        },
        Kid::Node(n) => match out.last_mut() {
            Some(Kid::Node(before)) if before.tag == n.tag && matches!(n.tag, "strong" | "em" | "s") => {
                for k in n.kids {
                    append(&mut before.kids, k);
                }
            }
            _ => out.push(Kid::Node(n)),
        },
    }
}

// ---------------------------------------------------------------- the Word file

#[derive(Default)]
struct Numbering {
    /// `w:numId` to `w:abstractNumId`.
    nums: HashMap<String, String>,
    /// (`w:abstractNumId`, `w:ilvl`) to "ordered".
    levels: HashMap<(String, String), bool>,
}

impl Numbering {
    fn read(root: &El) -> Numbering {
        let mut n = Numbering::default();
        for e in root.elements() {
            if e.name == "w:abstractNum" {
                let id = e.attr("w:abstractNumId").unwrap_or("").to_string();
                for lvl in e.elements().filter(|l| l.name == "w:lvl") {
                    let ordered = lvl.val_of("w:numFmt").is_some_and(|f| f != "bullet");
                    n.levels.insert((id.clone(), lvl.attr("w:ilvl").unwrap_or("0").to_string()), ordered);
                }
            } else if e.name == "w:num" {
                if let Some(abs) = e.val_of("w:abstractNumId") {
                    n.nums.insert(e.attr("w:numId").unwrap_or("").to_string(), abs.to_string());
                }
            }
        }
        n
    }

    fn ordered(&self, num: &str, level: &str) -> bool {
        self.nums.get(num).and_then(|abs| self.levels.get(&(abs.clone(), level.to_string()))).copied().unwrap_or(false)
    }
}

struct Reader<'a> {
    files: &'a [(String, Vec<u8>)],
    rels: HashMap<String, String>,
    numbering: Numbering,
    styles: HashMap<String, String>,
    defaults: HashMap<String, String>,
    overrides: HashMap<String, String>,
    save: SaveImage<'a>,
}

/// Open lists while the paragraphs of a document are read: the list of each level, the innermost last.
#[derive(Default)]
struct Lists {
    open: Vec<Node>,
    done: Vec<Kid>,
}

impl Lists {
    /// Closes the innermost list: it goes into the last item of the list around it, or is finished.
    fn close(&mut self) {
        let Some(list) = self.open.pop() else { return };
        match self.open.last_mut() {
            Some(parent) => {
                if !matches!(parent.kids.last(), Some(Kid::Node(_))) {
                    parent.kids.push(Kid::Node(Node::new("li", Vec::new())));
                }
                if let Some(Kid::Node(li)) = parent.kids.last_mut() {
                    li.kids.push(Kid::Node(list));
                }
            }
            None => self.done.push(Kid::Node(list)),
        }
    }

    fn item(&mut self, level: usize, ordered: bool, kids: Vec<Kid>) {
        let tag = if ordered { "ol" } else { "ul" };
        while self.open.len() > level + 1 {
            self.close();
        }
        if self.open.len() == level + 1 && self.open[level].tag != tag {
            self.close();
        }
        while self.open.len() < level + 1 {
            self.open.push(Node::new(tag, Vec::new()));
        }
        self.open[level].kids.push(Kid::Node(Node::new("li", kids)));
    }

    /// Everything finished, to go before the next block.
    fn take(&mut self, out: &mut Vec<Kid>) {
        while !self.open.is_empty() {
            self.close();
        }
        out.append(&mut self.done);
    }
}

fn heading_level(style_id: &str, style_name: &str) -> Option<usize> {
    let level = |s: &str, prefix: &str| -> Option<usize> {
        let s = s.to_lowercase();
        let digit = s.strip_prefix(prefix)?;
        let mut chars = digit.chars();
        let d = chars.next()?.to_digit(10)?;
        (chars.next().is_none() && (1..=6).contains(&d)).then_some(d as usize)
    };
    level(style_id, "heading").or_else(|| level(style_name, "heading "))
}

impl Reader<'_> {
    fn file(&self, name: &str) -> Option<&[u8]> {
        self.files.iter().find(|(n, _)| n == name).map(|(_, d)| d.as_slice())
    }

    fn xml(&self, name: &str) -> Option<El> {
        self.file(name).and_then(|d| parse_xml(&String::from_utf8_lossy(d)))
    }

    fn content_type(&self, part: &str) -> String {
        let ext = part.rsplit('.').next().unwrap_or("").to_lowercase();
        self.overrides.get(&format!("/{part}")).or_else(|| self.defaults.get(&ext)).cloned().unwrap_or_else(|| "application/octet-stream".into())
    }

    fn picture(&mut self, rel_id: &str, alt: String) -> Option<Node> {
        let target = self.rels.get(rel_id)?.clone();
        let mut parts: Vec<&str> = if target.starts_with('/') { Vec::new() } else { vec!["word"] };
        for piece in target.split('/') {
            match piece {
                "" | "." => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other),
            }
        }
        let part = parts.join("/");
        let data = self.file(&part)?.to_vec();
        let mime = self.content_type(&part);
        let src = (self.save)(&data, &mime);
        let mut img = Node::new("img", Vec::new());
        img.attrs.push(("src", src));
        if !alt.is_empty() {
            img.attrs.push(("alt", alt));
        }
        Some(img)
    }

    fn run(&mut self, run: &El, out: &mut Vec<Kid>) {
        let mut content: Vec<Kid> = Vec::new();
        for e in run.elements() {
            match e.name.as_str() {
                "w:t" => append(&mut content, Kid::Text(e.text())),
                "w:tab" => append(&mut content, Kid::Text("\t".into())),
                "w:noBreakHyphen" => append(&mut content, Kid::Text("\u{2011}".into())),
                "w:softHyphen" => append(&mut content, Kid::Text("\u{ad}".into())),
                "w:br" if matches!(e.attr("w:type"), None | Some("textWrapping")) => append(&mut content, Kid::Node(Node::new("br", Vec::new()))),
                "w:drawing" => {
                    let rel = e.descendant("a:blip").and_then(|b| b.attr("r:embed")).map(str::to_string);
                    let alt = e
                        .descendant("wp:docPr")
                        .map(|d| d.attr("descr").filter(|s| !s.is_empty()).or_else(|| d.attr("title")).unwrap_or("").to_string())
                        .unwrap_or_default();
                    if let Some(img) = rel.and_then(|r| self.picture(&r, alt)) {
                        append(&mut content, Kid::Node(img));
                    }
                }
                "w:pict" => {
                    let rel = e.descendant("v:imagedata").and_then(|b| b.attr("r:id")).map(str::to_string);
                    if let Some(img) = rel.and_then(|r| self.picture(&r, String::new())) {
                        append(&mut content, Kid::Node(img));
                    }
                }
                _ => {}
            }
        }
        if content.is_empty() {
            return;
        }
        let props = run.child("w:rPr");
        let marked = |tag: &'static str, kids: Vec<Kid>| vec![Kid::Node(Node::new(tag, kids))];
        if props.is_some_and(|p| p.on("w:strike") || p.on("w:dstrike")) {
            content = marked("s", content);
        }
        if props.is_some_and(|p| p.on("w:i")) {
            content = marked("em", content);
        }
        if props.is_some_and(|p| p.on("w:b")) {
            content = marked("strong", content);
        }
        for k in content {
            append(out, k);
        }
    }

    fn inline(&mut self, parent: &El, out: &mut Vec<Kid>) {
        for e in parent.elements() {
            match e.name.as_str() {
                "w:r" => self.run(e, out),
                "w:hyperlink" => {
                    let mut kids = Vec::new();
                    self.inline(e, &mut kids);
                    if kids.is_empty() {
                        continue;
                    }
                    let anchor = e.attr("w:anchor").map(|a| format!("#{a}"));
                    let href = match e.attr("r:id").and_then(|id| self.rels.get(id)) {
                        Some(target) => Some(format!("{target}{}", anchor.unwrap_or_default())),
                        None => anchor,
                    };
                    let mut link = Node::new("a", kids);
                    if let Some(h) = href {
                        link.attrs.push(("href", h));
                    }
                    append(out, Kid::Node(link));
                }
                "w:ins" | "w:smartTag" | "w:fldSimple" | "w:sdtContent" => self.inline(e, out),
                "w:sdt" => {
                    if let Some(c) = e.child("w:sdtContent") {
                        self.inline(c, out);
                    }
                }
                _ => {}
            }
        }
    }

    fn paragraph(&mut self, p: &El, out: &mut Vec<Kid>, lists: &mut Lists) {
        let mut kids = Vec::new();
        self.inline(p, &mut kids);
        if kids.is_empty() {
            return;
        }
        let props = p.child("w:pPr");
        let num = props.and_then(|pr| pr.child("w:numPr")).and_then(|n| {
            let id = n.val_of("w:numId")?;
            (id != "0" && !id.is_empty()).then(|| (id.to_string(), n.val_of("w:ilvl").unwrap_or("0").to_string()))
        });
        if let Some((id, level)) = num {
            let ordered = self.numbering.ordered(&id, &level);
            lists.item(level.parse().unwrap_or(0).min(8), ordered, kids);
            return;
        }
        lists.take(out);
        let style = props.and_then(|pr| pr.val_of("w:pStyle")).unwrap_or("");
        let name = self.styles.get(style).map_or("", String::as_str);
        let tag = match heading_level(style, name) {
            Some(1) => "h1",
            Some(2) => "h2",
            Some(3) => "h3",
            Some(4) => "h4",
            Some(5) => "h5",
            Some(6) => "h6",
            _ => "p",
        };
        out.push(Kid::Node(Node::new(tag, kids)));
    }

    fn table(&mut self, tbl: &El) -> Node {
        let mut rows = Vec::new();
        for tr in tbl.elements().filter(|e| e.name == "w:tr") {
            let mut cells = Vec::new();
            for tc in tr.elements().filter(|e| e.name == "w:tc") {
                let mut kids = Vec::new();
                self.blocks(tc, &mut kids);
                cells.push(Kid::Node(Node::new("td", kids)));
            }
            rows.push(Kid::Node(Node::new("tr", cells)));
        }
        Node::new("table", rows)
    }

    fn blocks(&mut self, parent: &El, out: &mut Vec<Kid>) {
        let mut lists = Lists::default();
        self.blocks_in(parent, out, &mut lists);
        lists.take(out);
    }

    fn blocks_in(&mut self, parent: &El, out: &mut Vec<Kid>, lists: &mut Lists) {
        for e in parent.elements() {
            match e.name.as_str() {
                "w:p" => self.paragraph(e, out, lists),
                "w:tbl" => {
                    lists.take(out);
                    let t = self.table(e);
                    out.push(Kid::Node(t));
                }
                "w:sdt" => {
                    if let Some(c) = e.child("w:sdtContent") {
                        self.blocks_in(c, out, lists);
                    }
                }
                "w:ins" | "w:sdtContent" => self.blocks_in(e, out, lists),
                _ => {}
            }
        }
    }
}

fn read_reader<'a>(files: &'a [(String, Vec<u8>)], save: SaveImage<'a>) -> Reader<'a> {
    let mut r = Reader { files, rels: HashMap::new(), numbering: Numbering::default(), styles: HashMap::new(), defaults: HashMap::new(), overrides: HashMap::new(), save };
    if let Some(root) = r.xml("word/_rels/document.xml.rels") {
        for rel in root.elements() {
            if let (Some(id), Some(target)) = (rel.attr("Id"), rel.attr("Target")) {
                r.rels.insert(id.to_string(), target.to_string());
            }
        }
    }
    if let Some(root) = r.xml("word/numbering.xml") {
        r.numbering = Numbering::read(&root);
    }
    if let Some(root) = r.xml("word/styles.xml") {
        for style in root.elements().filter(|e| e.name == "w:style") {
            if let Some(id) = style.attr("w:styleId") {
                r.styles.insert(id.to_string(), style.val_of("w:name").unwrap_or("").to_string());
            }
        }
    }
    if let Some(root) = r.xml("[Content_Types].xml") {
        for e in root.elements() {
            match (e.name.as_str(), e.attr("ContentType")) {
                ("Default", Some(t)) => drop(r.defaults.insert(e.attr("Extension").unwrap_or("").to_lowercase(), t.to_string())),
                ("Override", Some(t)) => drop(r.overrides.insert(e.attr("PartName").unwrap_or("").to_string(), t.to_string())),
                _ => {}
            }
        }
    }
    r
}

// ---------------------------------------------------------------- Word to Markdown (`blocksMd` and its helpers)

/// Text that is safe inside Markdown inline text.
fn esc_md(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    for c in s.chars() {
        if matches!(c, '\\' | '`' | '*' | '_' | '[' | ']') {
            out.push('\\');
        }
        out.push(c);
    }
    let after = |from: usize| out[from..].chars().next().is_some_and(js_space);
    let hashes = out.chars().take_while(|&c| c == '#').count();
    let digits = out.chars().take_while(char::is_ascii_digit).count();
    let marker = if (1..=6).contains(&hashes) {
        after(hashes)
    } else if out.starts_with('>') {
        true
    } else if out.starts_with(['-', '+']) {
        after(1)
    } else if digits > 0 {
        out[digits..].starts_with(['.', ')']) && after(digits + 1)
    } else {
        false
    };
    if marker {
        out.insert(0, '\\');
    }
    out
}

/// One mark around text, without the edge spaces of the text (`** a **` is not bold in Markdown).
fn wrap(text: String, mark: &str) -> String {
    let lead = text.len() - text.trim_start_matches(js_space).len();
    let rest = &text[lead..];
    let core = rest.trim_end_matches(js_space);
    if core.is_empty() {
        return text;
    }
    format!("{}{mark}{core}{mark}{}", &text[..lead], &rest[core.len()..])
}

fn inline_md(kids: &[Kid]) -> String {
    let mut out = String::new();
    for k in kids {
        let n = match k {
            Kid::Text(t) => {
                out.push_str(&esc_md(t));
                continue;
            }
            Kid::Node(n) => n,
        };
        match n.tag {
            "strong" | "b" => out.push_str(&wrap(inline_md(&n.kids), "**")),
            "em" | "i" => out.push_str(&wrap(inline_md(&n.kids), "*")),
            "s" | "del" | "strike" => out.push_str(&wrap(inline_md(&n.kids), "~~")),
            "br" => out.push_str("  \n"),
            "a" => {
                let text = inline_md(&n.kids);
                let href = n.attr("href");
                if !href.is_empty() && !href.starts_with('#') && !trim(&text).is_empty() {
                    let safe: String = href.chars().map(|c| if c == ')' { "%29".to_string() } else if js_space(c) { "%20".to_string() } else { c.to_string() }).collect();
                    out.push_str(&format!("[{text}]({safe})"));
                } else {
                    out.push_str(&text);
                }
            }
            "img" => out.push_str(&format!("![{}]({})", esc_md(n.attr("alt")), n.attr("src"))),
            _ => out.push_str(&inline_md(&n.kids)),
        }
    }
    out
}

fn plain(n: &Node) -> String {
    n.kids
        .iter()
        .map(|k| match k {
            Kid::Text(t) => t.clone(),
            Kid::Node(c) => plain(c),
        })
        .collect()
}

/// A paragraph inside a list item or a cell is just its content.
fn flatten_para(kids: &[Kid]) -> Vec<Kid> {
    let mut out = Vec::new();
    for k in kids {
        match k {
            Kid::Node(n) if n.tag == "p" => {
                out.extend(flatten_para(&n.kids));
                out.push(Kid::Text(" ".into()));
            }
            other => out.push(other.clone()),
        }
    }
    out
}

fn list_md(list: &Node, depth: usize, out: &mut Vec<String>) {
    let mut n = 0;
    for li in &list.kids {
        let Kid::Node(li) = li else { continue };
        if li.tag != "li" {
            continue;
        }
        let text: Vec<Kid> = li.kids.iter().filter(|k| !matches!(k, Kid::Node(c) if c.tag == "ul" || c.tag == "ol")).cloned().collect();
        n += 1;
        let bullet = if list.tag == "ol" { format!("{n}.") } else { "-".to_string() };
        out.push(format!("{}{bullet} {}", "  ".repeat(depth), trim(&inline_md(&flatten_para(&text)))));
        for sub in &li.kids {
            if let Kid::Node(s) = sub {
                if s.tag == "ul" || s.tag == "ol" {
                    list_md(s, depth + 1, out);
                }
            }
        }
    }
}

fn table_md(table: &Node) -> String {
    fn walk(n: &Node, rows: &mut Vec<Vec<String>>) {
        for k in &n.kids {
            let Kid::Node(k) = k else { continue };
            if k.tag == "tr" {
                let cells = k.kids.iter().filter_map(|c| if let Kid::Node(c) = c { Some(c) } else { None }).filter(|c| c.tag == "td" || c.tag == "th");
                rows.push(cells.map(|c| trim(&collapse(&inline_md(&flatten_para(&c.kids))).replace('|', "\\|")).to_string()).collect());
            } else {
                walk(k, rows);
            }
        }
    }
    let mut rows: Vec<Vec<String>> = Vec::new();
    walk(table, &mut rows);
    if rows.is_empty() {
        return String::new();
    }
    // The header row is shown bold by the Word file (and by our export), so its own bold is not kept as text.
    for c in &mut rows[0] {
        if c.len() >= 4 && c.starts_with("**") && c.ends_with("**") {
            *c = c[2..c.len() - 2].to_string();
        }
    }
    let cols = rows.iter().map(Vec::len).max().unwrap_or(0);
    if cols == 0 {
        return String::new();
    }
    let line = |r: &[String]| format!("| {} |", (0..cols).map(|i| r.get(i).map_or("", String::as_str)).collect::<Vec<_>>().join(" | "));
    let mut lines = vec![line(&rows[0]), line(&vec!["---".to_string(); cols])];
    lines.extend(rows[1..].iter().map(|r| line(r)));
    lines.join("\n")
}

fn is_block(tag: &str) -> bool {
    matches!(tag, "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "ul" | "ol" | "table" | "blockquote" | "pre" | "hr" | "div")
}

fn blocks_md(kids: &[Kid]) -> Vec<String> {
    let mut out = Vec::new();
    let mut loose: Vec<Kid> = Vec::new();
    fn flush(loose: &mut Vec<Kid>, out: &mut Vec<String>) {
        let t = inline_md(loose);
        let t = trim(&t);
        if !t.is_empty() {
            out.push(t.to_string());
        }
        loose.clear();
    }
    for k in kids {
        let n = match k {
            Kid::Node(n) if is_block(n.tag) => n,
            other => {
                loose.push(other.clone());
                continue;
            }
        };
        flush(&mut loose, &mut out);
        match n.tag {
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                let t = collapse(&inline_md(&n.kids).replace("**", ""));
                let t = trim(&t);
                if !t.is_empty() {
                    out.push(format!("{} {t}", "#".repeat(usize::from(n.tag.as_bytes()[1] - b'0'))));
                }
            }
            "p" => {
                let t = inline_md(&n.kids);
                if !trim(&t).is_empty() {
                    out.push(trim(&t).to_string());
                }
            }
            "ul" | "ol" => {
                let mut lines = Vec::new();
                list_md(n, 0, &mut lines);
                if !lines.is_empty() {
                    out.push(lines.join("\n"));
                }
            }
            "table" => {
                let t = table_md(n);
                if !t.is_empty() {
                    out.push(t);
                }
            }
            "blockquote" => out.push(blocks_md(&n.kids).join("\n\n").split('\n').map(|l| format!("> {l}")).collect::<Vec<_>>().join("\n")),
            "pre" => out.push(format!("```\n{}\n```", plain(n).trim_end_matches('\n'))),
            "hr" => out.push("---".into()),
            _ => out.extend(blocks_md(&n.kids)),
        }
    }
    flush(&mut loose, &mut out);
    out
}

fn limits() -> Limits {
    Limits { archive: usize::MAX, files: 20_000, file: MAX_DOCUMENT_XML, total: 512 << 20 }
}

fn looks_zipped(data: &[u8]) -> bool {
    data.len() >= 4 && data[0] == 0x50 && data[1] == 0x4b
}

/// A Word file as Markdown.
///
/// # Errors
/// Status 400 when the bytes are not a Word file, are too big or cannot be read.
pub fn docx_to_markdown(data: &[u8], save_image: SaveImage<'_>) -> Result<String, DocxError> {
    if !looks_zipped(data) {
        return Err(http_error(400, "This is not a Word (.docx) file."));
    }
    if data.len() > MAX_DOCX_BYTES {
        return Err(http_error(400, "The file is larger than 30 MB."));
    }
    let unreadable = || http_error(400, "This Word file could not be read.");
    let files = read_zip(data, &limits()).map_err(|_| unreadable())?;
    let mut reader = read_reader(&files, save_image);
    let document = reader.xml("word/document.xml").ok_or_else(unreadable)?;
    let body = document.child("w:body").ok_or_else(unreadable)?;
    let mut kids = Vec::new();
    reader.blocks(body, &mut kids);
    Ok(blocks_md(&kids).join("\n\n"))
}

// ---------------------------------------------------------------- the layout the round trip drops

/// Whether `xml` has the tag `w:<tag>` with any value other than the plain ones (or with no value at all). Attributes
/// are matched up to the next `<` or `>`, so the scan stays linear.
fn has_tag(xml: &str, tag: &str, plain: Option<&dyn Fn(&str) -> bool>) -> bool {
    let open = format!("<w:{tag}");
    let mut from = 0;
    while let Some(at) = xml[from..].find(&open) {
        let start = from + at + open.len();
        from += at + 1;
        let rest = &xml[start..];
        if !rest.starts_with(|c: char| js_space(c) || c == '/' || c == '>') {
            continue;
        }
        let end = rest.find(['<', '>']);
        let Some(end) = end.filter(|&e| rest.as_bytes()[e] == b'>') else { continue };
        let attrs = &rest[..end];
        let val = attrs.find("w:val=\"").and_then(|v| {
            let v = &attrs[v + 7..];
            v.find('"').map(|q| &v[..q])
        });
        if plain.is_none_or(|p| val.is_none_or(|v| !p(v))) {
            return true;
        }
        from = start + end;
    }
    false
}

fn has_page_break(xml: &str) -> bool {
    let mut from = 0;
    while let Some(at) = xml[from..].find("<w:br") {
        let start = from + at + 5;
        from += at + 1;
        let rest = &xml[start..];
        let Some(first) = rest.chars().next().filter(|&c| js_space(c)) else { continue };
        let rest = &rest[first.len_utf8()..];
        let segment = &rest[..rest.find(['<', '>']).unwrap_or(rest.len())];
        if segment.contains("w:type=\"page\"") {
            return true;
        }
    }
    false
}

/// Layout a Word file has that the Markdown round trip drops: underline, colour, alignment other than left/justified,
/// page breaks and set fonts. Each feature once, in a fixed order; empty when the file is not a readable .docx.
pub fn docx_lossy_features(data: &[u8]) -> Vec<String> {
    if !looks_zipped(data) {
        return Vec::new();
    }
    let Ok(files) = read_zip(data, &limits()) else { return Vec::new() };
    let Some((_, bytes)) = files.iter().find(|(n, _)| n == "word/document.xml") else { return Vec::new() };
    let text = String::from_utf8_lossy(bytes);
    let xml = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut found = Vec::new();
    if has_tag(xml, "u", Some(&|v| matches!(v, "0" | "false" | "none"))) {
        found.push("underline".to_string());
    }
    if has_tag(xml, "color", Some(&|v| matches!(v, "auto" | "000000"))) {
        found.push("colour".to_string());
    }
    if has_tag(xml, "jc", Some(&|v| matches!(v, "left" | "start" | "both"))) {
        found.push("alignment".to_string());
    }
    if has_page_break(xml) {
        found.push("page break".to_string());
    }
    if has_tag(xml, "rFonts", None) {
        found.push("fonts".to_string());
    }
    found
}

// ---------------------------------------------------------------- helpers

fn is_letter(c: char) -> bool {
    static LETTER: OnceLock<RegexMatcher> = OnceLock::new();
    let matcher = LETTER.get_or_init(|| RegexMatcher::new(r"\p{L}").expect("a fixed pattern compiles"));
    let mut buf = [0u8; 4];
    matches!(matcher.is_match(c.encode_utf8(&mut buf).as_bytes()), Ok(true))
}

fn is_rtl_letter(c: char) -> bool {
    matches!(c, '\u{590}'..='\u{8ff}' | '\u{fb1d}'..='\u{fdff}' | '\u{fe70}'..='\u{feff}')
}

/// Whether a text is right to left: most of its letters are Hebrew or Arabic.
pub fn is_rtl_text(text: &str) -> bool {
    let (mut rtl, mut all) = (0usize, 0usize);
    for c in text.chars().filter(|&c| is_letter(c)) {
        all += 1;
        if is_rtl_letter(c) {
            rtl += 1;
        }
    }
    all > 0 && rtl * 2 > all
}

/// The type, width and height of a picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImageInfo {
    /// `png`, `jpg` or `gif`.
    pub kind: &'static str,
    pub width: u32,
    pub height: u32,
}

/// Width and height of a PNG, JPEG or GIF (from its header).
pub fn image_info(d: &[u8]) -> Option<ImageInfo> {
    let be32 = |at: usize| u32::from_be_bytes([d[at], d[at + 1], d[at + 2], d[at + 3]]);
    let be16 = |at: usize| (u32::from(d[at]) << 8) | u32::from(d[at + 1]);
    if d.len() > 24 && d[0] == 0x89 && d[1] == 0x50 {
        return Some(ImageInfo { kind: "png", width: be32(16), height: be32(20) });
    }
    if d.len() > 10 && d[0] == 0x47 && d[1] == 0x49 && d[2] == 0x46 {
        return Some(ImageInfo { kind: "gif", width: u32::from(d[6]) | (u32::from(d[7]) << 8), height: u32::from(d[8]) | (u32::from(d[9]) << 8) });
    }
    if d.len() > 4 && d[0] == 0xff && d[1] == 0xd8 {
        let mut i = 2;
        while i + 9 < d.len() {
            if d[i] != 0xff {
                return None;
            }
            let m = d[i + 1];
            if (0xc0..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc {
                return Some(ImageInfo { kind: "jpg", height: be16(i + 5), width: be16(i + 7) });
            }
            i += 2 + be16(i + 2) as usize;
        }
    }
    None
}

/// `Buffer.from(text, "base64")` for text of the base64 letters and `=` only.
fn base64_bytes(text: &str) -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0u32);
    for c in text.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => break,
        };
        bits = (bits << 6) | u32::from(v);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
            bits &= (1 << have) - 1;
        }
    }
    out
}

/// A picture of a document: its bytes and its MIME type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DataImage {
    pub data: Vec<u8>,
    pub mime_type: String,
}

/// An image's `data:` address as bytes.
pub fn data_url_image(src: &str) -> Option<DataImage> {
    let rest = src.strip_prefix("data:image/")?;
    let (subtype, payload) = rest.split_once(";base64,")?;
    if subtype.is_empty() || !subtype.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'+' | b'-')) {
        return None;
    }
    if payload.is_empty() || !payload.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=')) {
        return None;
    }
    Some(DataImage { data: base64_bytes(payload), mime_type: format!("image/{subtype}") })
}
