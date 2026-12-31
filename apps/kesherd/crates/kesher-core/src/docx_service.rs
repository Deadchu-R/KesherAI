//! Word files and documents together, and a document as a file to keep or send: the logic of
//! packages/core/src/docx-service.ts and doc-export.ts. Library only: nothing calls it yet. The documents, the pictures
//! and the allowed folders are behind [`Documents`] and [`Assets`]; a PDF is printed by the caller's renderer.

use std::fs;
use std::path::PathBuf;

use kesher_base::js::{head, trim};
use kesher_base::json::Value;

use crate::chat_export;
use crate::docx_read::{data_url_image, docx_to_markdown, guard_docx_path, DocxError, MAX_DOCX_BYTES};
use crate::docx_write::{markdown_to_docx, write_docx_file};
use crate::zip_write::write_zip;

const MAX_BODY: usize = 2 * 1024 * 1024;

/// A document, as much of it as Word files need.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Doc {
    pub id: String,
    pub title: String,
    pub body: String,
    /// The Word file it was brought in from.
    pub source: Option<String>,
}

/// The documents.
pub trait Documents {
    /// One document.
    fn get(&self, id: &str) -> Option<Doc>;
    /// Makes a new document.
    fn create(&self, title: &str, body: &str, source: Option<&str>) -> Result<Doc, String>;
    /// Sets the Word file of a document.
    fn set_source(&self, id: &str, path: &str) -> Result<(), String>;
}

/// The pictures.
pub trait Assets {
    /// A picture's bytes.
    fn get(&self, id: &str) -> Option<Vec<u8>>;
    /// Saves a picture of an imported Word file and gives its id.
    fn save(&self, data: &[u8], mime: &str) -> String;
}

/// What the Word features need.
pub struct DocxDeps<'a> {
    pub docs: &'a dyn Documents,
    pub assets: &'a dyn Assets,
    /// The folders a Word file may be read from or written to.
    pub roots: &'a [PathBuf],
}

/// Where a Word file comes from.
pub enum Source<'a> {
    /// A path in an allowed folder.
    Path(&'a str),
    /// An uploaded file.
    Upload { name: &'a str, data: &'a [u8] },
}

fn error(status: u16, message: impl Into<String>) -> DocxError {
    DocxError { status, message: message.into() }
}

fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn read_docx_file(path: &str, roots: &[PathBuf]) -> Result<(String, Vec<u8>, String), DocxError> {
    let abs = guard_docx_path(path, roots)?;
    let Some(meta) = fs::metadata(&abs).ok().filter(fs::Metadata::is_file) else {
        return Err(error(404, "No such file."));
    };
    if meta.len() > MAX_DOCX_BYTES as u64 {
        return Err(error(400, "The file is larger than 30 MB."));
    }
    let data = fs::read(&abs).map_err(|e| error(500, e.to_string()))?;
    let stem = abs.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let title = if stem.is_empty() { "Document" } else { head(&stem, 160) }.to_string();
    Ok((abs.to_string_lossy().into_owned(), data, title))
}

/// Brings a Word file in as a new document that remembers the file.
///
/// # Errors
/// As the guard and the reader give them; status 500 when the store refuses.
pub fn import_docx(deps: &DocxDeps<'_>, from: Source<'_>) -> Result<Doc, DocxError> {
    let (data, title, source) = match from {
        Source::Path(path) => {
            let (abs, data, title) = read_docx_file(path, deps.roots)?;
            (data, title, Some(abs))
        }
        Source::Upload { name, data } => {
            let stem = name.rfind('.').filter(|&at| at + 1 < name.len()).map_or(name, |at| &name[..at]);
            let cut = head(stem, 160);
            (data.to_vec(), if cut.is_empty() { "Document" } else { cut }.to_string(), None)
        }
    };
    let body = docx_to_markdown(&data, &mut |img, mime| format!("/api/assets/{}", deps.assets.save(img, mime)))?;
    deps.docs.create(&title, head(&body, MAX_BODY), source.as_deref()).map_err(|e| error(500, e))
}

fn load_image(assets: &dyn Assets, src: &str) -> Option<Vec<u8>> {
    let id = src.strip_prefix("/api/assets/").filter(|id| {
        id.len() == 36 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
    });
    match id {
        Some(id) => assets.get(id),
        None => data_url_image(src).map(|image| image.data),
    }
}

/// A document as the bytes of a real Word file.
///
/// # Errors
/// When the document is too big.
pub fn export_docx(deps: &DocxDeps<'_>, title: &str, body: &str) -> Result<Vec<u8>, String> {
    markdown_to_docx(title, body, &mut |src| load_image(deps.assets, src))
}

/// Saves a document as a Word file: over the file it came from, or at `path` (which then becomes its file). Gives the
/// path written and whether a .bak copy of the old file was made.
///
/// # Errors
/// Status 404 for no such document, 400 for no path, and as the writer gives them.
pub fn save_docx(deps: &DocxDeps<'_>, id: &str, path: Option<&str>) -> Result<(String, bool), DocxError> {
    let doc = deps.docs.get(id).ok_or_else(|| error(404, "No such document."))?;
    let Some(to) = path.filter(|p| !p.is_empty()).or(doc.source.as_deref().filter(|p| !p.is_empty())) else {
        return Err(error(400, "This document did not come from a Word file: give the path to save to."));
    };
    let bytes = export_docx(deps, &doc.title, &doc.body).map_err(|e| error(400, e))?;
    let (done, bak) = write_docx_file(to, deps.roots, &bytes)?;
    let done = done.to_string_lossy().into_owned();
    if doc.source.as_deref() != Some(done.as_str()) {
        deps.docs.set_source(id, &done).map_err(|e| error(500, e))?;
    }
    Ok((done, bak))
}

const TOOLS: &str = r##"[{"risk":"read","spec":{"name":"docx_open","description":"Opens a Word (.docx) file from the user's folders (Documents, Desktop, Downloads...) as a KesherAI document and returns its id; the user sees it at #/docs/<id> and can edit it. Use the document tool with that id to read or change it, then docx_save to write it back to the Word file. path: the full path of the file.","inputSchema":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}},{"risk":"write","spec":{"name":"docx_save","description":"Saves a KesherAI document as a real Word (.docx) file: over the Word file it was opened from (the old file is kept once as <name>.docx.bak), or at path (a full path in the user's folders) when it has none. doc_id: the document's id.","inputSchema":{"type":"object","properties":{"doc_id":{"type":"string"},"path":{"type":"string"}},"required":["doc_id"]}}}]"##;

/// The agent tools `docx_open` and `docx_save`: their risk and spec.
pub fn docx_tools() -> Value {
    Value::parse(TOOLS).expect("fixed JSON")
}

fn argument(input: &Value, key: &str) -> String {
    match input.get(key) {
        None | Some(Value::Null) => String::new(),
        Some(Value::Str(text)) => text.clone(),
        Some(Value::Obj(_)) => "[object Object]".into(),
        Some(value) => value.write(),
    }
}

/// Runs `docx_open` or `docx_save` and gives the tool's text; `None` for any other name.
pub fn run_docx_tool(name: &str, input: &Value, deps: &DocxDeps<'_>) -> Option<Result<String, DocxError>> {
    match name {
        "docx_open" => Some(import_docx(deps, Source::Path(&argument(input, "path"))).map(|d| {
            let words = d.body.split(space).filter(|w| !w.is_empty()).count();
            format!("Opened \"{}\" as document {id} ({words} words). The user sees it at #/docs/{id}. Read it with the document tool (id: {id}).", d.title, id = d.id)
        })),
        "docx_save" => {
            let path = input.get("path").and_then(Value::as_str);
            Some(save_docx(deps, &argument(input, "doc_id"), path).map(|(path, bak)| {
                format!("Saved the Word file {path}{}.", if bak { " (the old file is kept as .bak)" } else { "" })
            }))
        }
        _ => None,
    }
}

// ---------------------------------------------------------------- doc-export.ts

/// The formats a document can be exported to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DocFormat {
    Pdf,
    Docx,
    Md,
}

impl DocFormat {
    /// The format's name, also the file extension.
    pub fn name(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Docx => "docx",
            Self::Md => "md",
        }
    }

    /// The MIME type.
    pub fn mime_type(self) -> &'static str {
        match self {
            Self::Pdf => "application/pdf",
            Self::Docx => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            Self::Md => "text/markdown",
        }
    }
}

/// A format name the model or a route gave.
pub fn parse_doc_format(raw: &str) -> Option<DocFormat> {
    let lower = trim(raw).to_lowercase();
    match lower.strip_prefix('.').unwrap_or(&lower) {
        "pdf" => Some(DocFormat::Pdf),
        "docx" | "word" | "doc" => Some(DocFormat::Docx),
        "md" | "markdown" => Some(DocFormat::Md),
        _ => None,
    }
}

fn esc_xml(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

#[derive(Clone, Copy, Default)]
struct Marks {
    bold: bool,
    italic: bool,
    mono: bool,
    size: u32,
    rtl: bool,
    indent: u32,
}

fn run(text: &str, m: Marks) -> String {
    let mut props = String::new();
    if m.bold {
        props.push_str("<w:b/>");
    }
    if m.italic {
        props.push_str("<w:i/>");
    }
    if m.mono {
        props.push_str("<w:rFonts w:ascii=\"Consolas\" w:hAnsi=\"Consolas\"/>");
    }
    if m.size != 0 {
        props.push_str(&format!("<w:sz w:val=\"{}\"/>", m.size));
    }
    if m.rtl {
        props.push_str("<w:rtl/>");
    }
    if !props.is_empty() {
        props = format!("<w:rPr>{props}</w:rPr>");
    }
    format!("<w:r>{props}<w:t xml:space=\"preserve\">{}</w:t></w:r>", esc_xml(text))
}

/// `[text](address)` as its text alone.
fn without_links(line: &str) -> String {
    let (mut out, mut rest) = (String::new(), line);
    while let Some(open) = rest.find('[') {
        let inner = &rest[open + 1..];
        let link = inner.find(']').filter(|&close| close > 0).and_then(|close| {
            let target = inner[close + 1..].strip_prefix('(')?;
            let end = target.find(|c: char| c == ')' || space(c))?;
            target[end..].starts_with(')').then(|| (&inner[..close], &target[end + 1..]))
        });
        out.push_str(&rest[..open]);
        match link {
            Some((text, after)) => {
                out.push_str(text);
                rest = after;
            }
            None => {
                out.push('[');
                rest = inner;
            }
        }
    }
    out + rest
}

/// The length of the marked piece that starts at `at`: `**bold**`, `` `code` `` or `*italic*`.
fn marked(text: &str, at: usize) -> Option<usize> {
    let s = &text[at..];
    if let Some(inner) = s.strip_prefix("**") {
        if let Some(n) = inner.find('*').filter(|&n| n > 0 && inner[n..].starts_with("**")) {
            return Some(n + 4);
        }
    }
    if let Some(inner) = s.strip_prefix('`') {
        return inner.find('`').filter(|&n| n > 0).map(|n| n + 2);
    }
    let inner = s.strip_prefix('*')?;
    let before = text[..at].chars().next_back();
    if before.is_some_and(|c| c == '*' || c == '_' || c.is_ascii_alphanumeric()) {
        return None;
    }
    if inner.chars().next().is_none_or(|c| c == '*' || space(c)) {
        return None;
    }
    inner.find('*').map(|n| n + 2)
}

fn runs(line: &str, base: Marks) -> String {
    let text = without_links(line);
    let mut pieces = Vec::new();
    let (mut from, mut at) = (0, 0);
    while at < text.len() {
        if let Some(n) = marked(&text, at) {
            pieces.push(&text[from..at]);
            pieces.push(&text[at..at + n]);
            at += n;
            from = at;
        } else {
            at += text[at..].chars().next().map_or(1, char::len_utf8);
        }
    }
    pieces.push(&text[from..]);
    let inside = |p: &str, mark: &str, over: usize| p.len() > over && p.starts_with(mark) && p.ends_with(mark);
    pieces
        .into_iter()
        .filter(|p| !p.is_empty())
        .map(|p| {
            if inside(p, "**", 4) {
                run(&p[2..p.len() - 2], Marks { bold: true, ..base })
            } else if inside(p, "`", 2) {
                run(&p[1..p.len() - 1], Marks { mono: true, rtl: false, ..base })
            } else if inside(p, "*", 2) {
                run(&p[1..p.len() - 1], Marks { italic: true, ..base })
            } else {
                run(p, base)
            }
        })
        .collect()
}

fn para(out: &mut String, text: &str, mut m: Marks) {
    let rtl = text.chars().any(|c| ('\u{590}'..='\u{5ff}').contains(&c));
    let body = if m.mono {
        run(text, Marks { mono: true, size: m.size, ..Marks::default() })
    } else {
        m.rtl = rtl;
        runs(text, m)
    };
    let bidi = if rtl { "<w:bidi/>" } else { "" };
    let indent = if m.indent != 0 { format!("<w:ind w:start=\"{}\"/>", m.indent) } else { String::new() };
    out.push_str(&format!("<w:p><w:pPr>{bidi}<w:spacing w:after=\"120\"/>{indent}</w:pPr>{body}</w:p>"));
}

/// What follows the white space after a mark; `None` when there is none.
fn after_space(s: &str) -> Option<&str> {
    s.starts_with(space).then(|| s.trim_start_matches(space))
}

fn bullet(line: &str) -> Option<&str> {
    line.trim_start_matches(space).strip_prefix(['-', '*', '+']).and_then(after_space)
}

fn numbered(line: &str) -> bool {
    let s = line.trim_start_matches(space);
    let rest = s.trim_start_matches(|c: char| c.is_ascii_digit());
    rest.len() < s.len() && rest.strip_prefix(['.', ')']).and_then(after_space).is_some()
}

fn heading(line: &str) -> Option<(usize, &str)> {
    let level = line.len() - line.trim_start_matches('#').len();
    let text = if (1..=6).contains(&level) { after_space(&line[level..])? } else { return None };
    (!text.contains(['\u{2028}', '\u{2029}'])).then_some((level, text))
}

fn table_rule(line: &str) -> bool {
    let s = line.trim_start_matches(space);
    let s = s.strip_prefix('|').unwrap_or(s).trim_start_matches(space);
    s.strip_prefix(':').unwrap_or(s).starts_with("--")
}

fn word_paragraphs(title: &str, md: &str) -> String {
    let mut out = String::new();
    let plain = Marks::default();
    let indented = Marks { indent: 360, ..plain };
    para(&mut out, title, Marks { bold: true, size: 40, ..plain });
    let mut in_code = false;
    for raw in md.replace('\r', "").split('\n') {
        if raw.starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if in_code {
            para(&mut out, if raw.is_empty() { " " } else { raw }, Marks { mono: true, size: 20, ..plain });
            continue;
        }
        let line = raw.trim_end_matches(space);
        let trimmed = trim(line);
        if trimmed.is_empty() {
            continue;
        }
        if let Some((level, text)) = heading(line) {
            para(&mut out, text, Marks { bold: true, size: [36, 32, 28, 26, 24, 24][level - 1], ..plain });
        } else if let Some(rest) = bullet(line) {
            para(&mut out, &format!("• {rest}"), indented);
        } else if numbered(line) {
            para(&mut out, trimmed, indented);
        } else if let Some(rest) = line.strip_prefix('>') {
            let rest = rest.strip_prefix(space).unwrap_or(rest);
            para(&mut out, rest, Marks { italic: true, ..indented });
        } else if table_rule(line) && line.contains('|') {
        } else if line.trim_start_matches(space).starts_with('|') {
            let inner = trimmed.strip_prefix('|').unwrap_or(trimmed);
            let inner = inner.strip_suffix('|').unwrap_or(inner);
            para(&mut out, &inner.split('|').map(trim).collect::<Vec<_>>().join("   |   "), plain);
        } else {
            para(&mut out, line, plain);
        }
    }
    out
}

/// A document as a small, valid Word file (one part for the text, no styles file).
///
/// # Errors
/// When the file is too big for a ZIP.
pub fn doc_to_docx(title: &str, md: &str) -> Result<Vec<u8>, String> {
    const TYPES: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/></Types>";
    const RELS: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>";
    let document = format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?><w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1134\" w:right=\"1134\" w:bottom=\"1134\" w:left=\"1134\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>", word_paragraphs(title, md));
    write_zip(&[("[Content_Types].xml", TYPES.as_bytes()), ("_rels/.rels", RELS.as_bytes()), ("word/document.xml", document.as_bytes())])
}

/// Removes the first `<div class="...">text</div>` of a class.
fn without_div(html: String, class: &str) -> String {
    let open = format!("<div class=\"{class}\">");
    let mut from = 0;
    while let Some(at) = html[from..].find(&open).map(|at| at + from) {
        let inner = &html[at + open.len()..];
        match inner.find('<') {
            Some(end) if inner[end..].starts_with("</div>") => {
                return format!("{}{}", &html[..at], &inner[end + 6..]);
            }
            _ => from = at + open.len(),
        }
    }
    html
}

/// A document as the print-ready page the desktop app turns into a PDF.
pub fn doc_to_html(title: &str, md: &str) -> String {
    let text = |s: &str| Value::text(s);
    let event = Value::Obj(vec![("type".into(), text("assistant")), ("text".into(), text(md))]);
    let chat = Value::Obj(vec![
        ("title".into(), text(title)),
        ("modelId".into(), text("")),
        ("events".into(), Value::Arr(vec![event])),
    ]);
    // The date is only in the line removed below.
    let page = chat_export::html(&chat, true, &|_| String::new());
    without_div(without_div(page, "who"), "meta")
}

/// A finished export.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportedDoc {
    pub data: Vec<u8>,
    pub mime_type: &'static str,
    pub file_name: String,
}

/// Turns a print-ready page and its title into PDF bytes; `None` when it cannot.
pub type PdfRenderer<'a> = &'a dyn Fn(&str, &str) -> Option<Vec<u8>>;

/// Exports a document.
///
/// # Errors
/// When the document is empty, or a PDF is asked for and there is no renderer or it fails.
pub fn export_doc(title: &str, body: &str, format: DocFormat, render_pdf: Option<PdfRenderer<'_>>) -> Result<ExportedDoc, String> {
    if trim(body).is_empty() {
        return Err("The document is empty: write it first.".into());
    }
    let ext = format.name();
    let named = Value::Obj(vec![("title".into(), Value::text(title))]);
    let file_name = chat_export::file_name(&named, ext).unwrap_or_else(|| {
        // The 80th unit is half a character: it is left out.
        let clean: String = title.chars().map(|c| if c < ' ' || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
        format!("{}.{ext}", head(trim(&kesher_base::js::one_space(&clean)), 80))
    });
    let data = match format {
        DocFormat::Md => format!("# {title}\n\n{body}\n").into_bytes(),
        DocFormat::Docx => doc_to_docx(title, body)?,
        DocFormat::Pdf => {
            let render = render_pdf.ok_or("A PDF cannot be made here (only the KesherAI desktop app on the computer can print one). Export it as Word (docx) or Markdown instead, or use the document's PDF button in the Docs page.")?;
            render(&doc_to_html(title, body), title)
                .filter(|data| !data.is_empty())
                .ok_or("The PDF could not be made. Try Word (docx) or Markdown instead.")?
        }
    };
    Ok(ExportedDoc { data, mime_type: format.mime_type(), file_name })
}
