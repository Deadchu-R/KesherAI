//! Markdown documents and the chat's document tool. Storage and export are supplied by the caller.

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;
use kesher_base::js::{self, js_space};
use kesher_base::json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

const MAX: usize = 2 * 1024 * 1024;
const MAX_VERSIONS: usize = 20;
const MERGE_MS: f64 = 60_000.0;

// JavaScript's \s, including BOM and excluding NEL.
macro_rules! space_pattern {
    ($before:literal, $after:literal) => {
        concat!($before, r"[\t-\r \x{a0}\x{1680}\x{2000}-\x{200a}\x{2028}\x{2029}\x{202f}\x{205f}\x{3000}\x{feff}]", $after)
    };
}

static ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^(?-u:[\w-]){1,80}$", false));
static SPACE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(space_pattern!("", "+"), false));
static HEADING_PREFIX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(space_pattern!("^#+", "*"), false));
static HEADING: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(space_pattern!(r"^(#{1,6})", r"+([^\r\n\x{2028}\x{2029}]*)$"), false));
static CR: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\r", false));
static BLANK_LINES: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"\n{3,}", false));
static FORMAT_PREFIX: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^\.", false));

/// An error exposed by the document store or tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DocError {
    pub message: String,
    pub status_code: Option<u16>,
}

impl DocError {
    pub fn new(message: impl Into<String>, status_code: Option<u16>) -> Self {
        Self { message: message.into(), status_code }
    }
}

impl std::fmt::Display for DocError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.message.fmt(f)
    }
}

impl std::error::Error for DocError {}

type Result<T> = std::result::Result<T, DocError>;

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn set(doc: &mut Value, key: &str, value: Value) {
    if let Value::Obj(fields) = doc {
        if let Some((_, was)) = fields.iter_mut().find(|(k, _)| k == key) {
            *was = value;
        } else {
            fields.push((key.into(), value));
        }
    }
}

fn unset(doc: &mut Value, key: &str) {
    if let Value::Obj(fields) = doc {
        fields.retain(|(k, _)| k != key);
    }
}

fn prop_text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn js_string(value: &Value) -> String {
    match value {
        Value::Str(s) => s.clone(),
        Value::Arr(values) => values.iter().map(|v| string_or(Some(v), "")).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        _ => value.write(),
    }
}

fn string_or(value: Option<&Value>, fallback: &str) -> String {
    value.filter(|v| **v != Value::Null).map_or_else(|| fallback.into(), js_string)
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|n| n != 0.0 && !n.is_nan()),
        _ => true,
    }
}

fn array(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn copy(from: &Value, key: &str, to: &mut Value, dest: &str) {
    if let Some(value) = from.get(key) {
        set(to, dest, value.clone());
    } else {
        unset(to, dest);
    }
}

fn same_number(a: Option<&Value>, b: Option<&Value>) -> bool {
    let number = a.and_then(Value::as_f64);
    number.is_some() && number == b.and_then(Value::as_f64)
}

fn version_number(doc: &Value) -> Value {
    doc.get("ver").filter(|v| **v != Value::Null).cloned().unwrap_or_else(|| {
        Value::number((array(doc.get("versions")).len() + 1) as f64)
    })
}

/// Returns the current document or a copy with a kept version's title and body.
pub fn doc_at_version(doc: &Value, ver: &Value) -> Option<Value> {
    let equal = |v: &Value| v == ver || same_number(Some(v), Some(ver));
    let mut out = doc.clone();
    if !equal(&version_number(doc)) {
        let kept = array(doc.get("versions")).iter().find(|v| v.get("ver").is_some_and(equal))?;
        copy(kept, "title", &mut out, "title");
        copy(kept, "body", &mut out, "body");
        set(&mut out, "ver", ver.clone());
    }
    Some(out)
}

fn keep_version(doc: &mut Value, mut before: Value, force: bool, io: &dyn DocIo) {
    let history = array(doc.get("versions"));
    let merge = !force && !truthy(doc.get("sealed")) && history.last().is_some_and(|last| {
        io.date_ms(prop_text(&before, "at")).zip(io.date_ms(prop_text(last, "at")))
            .is_some_and(|(now, then)| now - then <= MERGE_MS)
    });
    if force {
        set(doc, "sealed", Value::Bool(true));
    } else {
        unset(doc, "sealed");
    }
    if !merge {
        let ver = version_number(doc);
        set(&mut before, "ver", ver.clone());
        let history = array(doc.get("versions"));
        let kept = history.iter().skip(history.len().saturating_sub(MAX_VERSIONS - 1));
        set(doc, "versions", Value::Arr(kept.cloned().chain([before]).collect()));
        let next = match ver {
            Value::Str(s) => Value::text(s + "1"),
            _ => Value::number(ver.as_f64().unwrap_or(f64::from(truthy(Some(&ver)))) + 1.0),
        };
        set(doc, "ver", next);
    }
}

fn replace(re: &RegexMatcher, text: &str, replacement: &str, global: bool) -> String {
    let mut out = String::new();
    let mut end = 0;
    re.find_iter(text.as_bytes(), |m| {
        out.push_str(&text[end..m.start()]);
        out.push_str(replacement);
        end = m.end();
        global
    }).expect("fixed expression");
    out.push_str(&text[end..]);
    out
}

fn words(body: &str) -> Value {
    // Splitting on the whitespace runs and dropping empty fields counts the gaps between words.
    let body = js::trim(body);
    if body.is_empty() {
        return Value::number(0.0);
    }
    let mut count = 1;
    SPACE.find_iter(body.as_bytes(), |_| {
        count += 1;
        true
    }).expect("fixed expression");
    Value::number(f64::from(count))
}

/// Finds the heading and the next heading at its level or higher. Offsets count UTF-16 units.
pub fn find_section(body: &str, heading: &str) -> Option<(usize, usize)> {
    let want = replace(&HEADING_PREFIX, js::trim(heading), "", false).to_lowercase();
    let mut caps = HEADING.new_captures().ok()?;
    let mut start = None;
    let mut offset = 0;
    for line in body.split('\n') {
        if HEADING.captures(line.as_bytes(), &mut caps).ok()? {
            let level = caps.get(1)?.len();
            if let Some((at, first_level)) = start {
                if level <= first_level {
                    return Some((at, offset));
                }
            } else {
                let text = caps.get(2)?;
                if js::trim(&line[text.start()..text.end()]).to_lowercase() == want {
                    start = Some((offset, level));
                }
            }
        }
        offset += js::len(line) + 1;
    }
    start.map(|(at, _)| (at, offset - 1))
}

/// A validated document file and the options used for owned writes.
pub struct DocFile<'a> {
    dir: &'a Path,
    id: &'a str,
}

impl DocFile<'_> {
    pub fn path(&self) -> PathBuf {
        self.dir.join(format!("{}.json", self.id))
    }

    pub fn owner_name(&self) -> String {
        format!("doc/{}", self.id)
    }

    pub fn data_dir(&self) -> &Path {
        self.dir.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."))
    }

    pub const MODE: u32 = 0o600;
}

/// The result and optional replacement text produced under the owning file's lock.
pub struct DocChange {
    pub text: Option<String>,
    pub result: Value,
}

/// Files, clock, and notifications used by the store.
pub trait DocIo {
    fn names(&self, dir: &Path) -> Result<Vec<String>>;
    fn read(&self, path: &Path) -> Result<Option<String>>;
    /// Runs the change atomically with respect to other owners. Pass existing text as-is, even if damaged.
    /// The adapter may select the kesherd owner at each call, with a local fallback.
    fn update_owned(&self, file: &DocFile<'_>, change: &mut dyn FnMut(Option<&str>) -> Result<DocChange>) -> Result<Value>;
    /// Removes only this validated file from its supplied folder. Missing files succeed.
    fn remove_owned(&self, file: &DocFile<'_>) -> Result<()>;
    /// Creates the parent and atomically replaces the file via a unique temp file in the same directory.
    fn write_import(&self, path: &Path, text: &str, mode: u32) -> Result<()>;
    fn uuid(&self) -> String;
    fn now_iso(&self) -> String;
    fn date_ms(&self, text: &str) -> Option<f64> {
        crate::sessions_usage::iso_ms(text.as_bytes())
    }
    fn changed(&self, event: &str, rev: f64);
}

fn parse(text: &str) -> Result<Value> {
    Value::parse(text).ok_or_else(|| DocError::new("Unexpected end of JSON input", None))
}

fn title(text: &str) -> &str {
    js::head(js::trim(text), 160)
}

fn new_doc(id: &str, title: &str, body: &str, extras: &Value, time: String) -> Value {
    let mut doc = obj([
        ("id", Value::text(id)),
        ("title", Value::text(if title.is_empty() { "Document" } else { title })),
        ("body", Value::text(js::head(body, MAX))),
    ]);
    for key in ["convId", "source"] {
        if truthy(extras.get(key)) {
            copy(extras, key, &mut doc, key);
        }
    }
    set(&mut doc, "rev", Value::number(0.0));
    set(&mut doc, "updatedAt", Value::text(time));
    doc
}

/// One folder's document store.
pub struct DocStore {
    dir: PathBuf,
    writes: Mutex<()>,
}

impl DocStore {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self { dir: dir.into(), writes: Mutex::new(()) }
    }

    fn file<'a>(&'a self, id: &'a str) -> Result<DocFile<'a>> {
        if !js::found(&ID, id) {
            return Err(DocError::new("Bad document id.", Some(400)));
        }
        Ok(DocFile { dir: &self.dir, id })
    }

    pub fn get(&self, io: &dyn DocIo, id: &str) -> Result<Option<Value>> {
        let file = self.file(id)?;
        io.read(&file.path()).ok().flatten().filter(|text| !text.is_empty()).as_deref().map(parse).transpose()
    }

    pub fn list(&self, io: &dyn DocIo) -> Result<Vec<Value>> {
        let names = io.names(&self.dir).unwrap_or_default();
        let mut docs = Vec::new();
        for id in names.iter().filter_map(|name| name.strip_suffix(".json")) {
            let Some(doc) = self.get(io, id).ok().flatten().filter(|doc| truthy(Some(doc))) else {
                continue;
            };
            let body = doc.get("body").and_then(Value::as_str)
                .ok_or_else(|| DocError::new("d.body.split is not a function", None))?;
            let mut row = obj([]);
            copy(&doc, "id", &mut row, "id");
            copy(&doc, "title", &mut row, "title");
            set(&mut row, "words", words(body));
            if truthy(doc.get("convId")) {
                copy(&doc, "convId", &mut row, "convId");
            }
            copy(&doc, "updatedAt", &mut row, "updatedAt");
            docs.push(row);
        }
        docs.sort_by(|a, b| prop_text(b, "updatedAt").cmp(prop_text(a, "updatedAt")));
        Ok(docs)
    }

    pub fn create(&self, io: &dyn DocIo, input: &Value) -> Result<Value> {
        let conv = input.get("convId").filter(|v| truthy(Some(v)));
        let id = conv.map_or_else(|| io.uuid(), |v| format!("chat-{}", js_string(v)));
        let existing = if conv.is_some() { self.get(io, &id)? } else { None };
        if let Some(doc) = existing.filter(|doc| truthy(Some(doc))) {
            return Ok(doc);
        }
        let raw_title = input.get("title").and_then(Value::as_str)
            .ok_or_else(|| DocError::new("p.title.trim is not a function", None))?;
        let doc = new_doc(&id, title(raw_title), &string_or(input.get("body"), ""), input, io.now_iso());
        io.update_owned(&self.file(&id)?, &mut |text| {
            if let Some(text) = text.filter(|text| !text.is_empty()) {
                return Ok(DocChange { text: None, result: parse(text)? });
            }
            Ok(DocChange { text: Some(doc.write()), result: doc.clone() })
        })
    }

    pub fn update(
        &self, io: &dyn DocIo, id: &str, force: bool, edit: impl Fn(&mut Value) -> Result<()>,
    ) -> Result<Value> {
        let out = {
            let _turn = self.writes.lock().expect("document write lock");
            io.update_owned(&self.file(id)?, &mut |text| {
                let text = text.filter(|text| !text.is_empty())
                    .ok_or_else(|| DocError::new("No such document.", Some(404)))?;
                let mut doc = parse(text)?;
                let mut before = obj([]);
                for (src, dst) in [("rev", "rev"), ("updatedAt", "at"), ("title", "title"), ("body", "body")] {
                    copy(&doc, src, &mut before, dst);
                }
                edit(&mut doc)?;
                if js::len(prop_text(&doc, "body")) > MAX {
                    return Err(DocError::new("This document is too long (2 MB).", Some(413)));
                }
                keep_version(&mut doc, before, force, io);
                let rev = doc.get("rev").and_then(Value::as_f64).unwrap_or(f64::NAN) + 1.0;
                set(&mut doc, "rev", Value::number(rev));
                set(&mut doc, "updatedAt", Value::text(io.now_iso()));
                Ok(DocChange { text: Some(doc.write()), result: doc })
            })?
        };
        io.changed(&format!("change:{id}"), out.get("rev").and_then(Value::as_f64).unwrap_or(f64::NAN));
        Ok(out)
    }

    pub fn save(&self, io: &dyn DocIo, id: &str, input: &Value) -> Result<Value> {
        let body = input.get("body").and_then(Value::as_str)
            .ok_or_else(|| DocError::new("body must be text.", Some(400)))?;
        self.update(io, id, false, |doc| {
            let rev = input.get("rev");
            if rev != doc.get("rev") && !same_number(rev, doc.get("rev")) {
                return Err(DocError::new("The document changed; load it and save again.", Some(409)));
            }
            set(doc, "body", Value::text(body));
            update_title(doc, input);
            Ok(())
        })
    }

    pub fn restore(&self, io: &dyn DocIo, id: &str, rev: &Value) -> Result<Value> {
        self.update(io, id, true, |doc| {
            let version = array(doc.get("versions")).iter()
                .find(|v| v.get("rev") == Some(rev) || same_number(v.get("rev"), Some(rev)))
                .cloned().ok_or_else(|| DocError::new("No such version.", Some(404)))?;
            copy(&version, "title", doc, "title");
            copy(&version, "body", doc, "body");
            Ok(())
        })
    }

    pub fn import_pages(&self, io: &dyn DocIo, pages: &Path) -> Result<usize> {
        let mut count = 0;
        for name in io.names(pages).unwrap_or_default() {
            let Some(id) = name.strip_suffix(".json") else { continue };
            let Ok(file) = self.file(id) else { continue };
            if truthy(self.get(io, id).ok().flatten().as_ref()) {
                continue;
            }
            let Some(page) = io.read(&pages.join(&name)).ok().flatten().as_deref().and_then(Value::parse) else { continue };
            let Some(body) = page.get("content").and_then(Value::as_str) else { continue };
            let time = page.get("updatedAt").and_then(Value::as_str).map_or_else(|| io.now_iso(), str::to_owned);
            let doc = new_doc(id, title(&string_or(page.get("title"), "")), body, &Value::Null, time);
            io.write_import(&file.path(), &doc.write(), DocFile::MODE)?;
            count += 1;
        }
        Ok(count)
    }

    pub fn remove(&self, io: &dyn DocIo, id: &str) -> Result<()> {
        io.remove_owned(&self.file(id)?)?;
        io.changed(&format!("change:{id}"), -1.0);
        Ok(())
    }
}

/// Shares a store by the supplied directory string, including its spelling.
pub fn doc_store_for(dir: &str) -> Arc<DocStore> {
    static STORES: LazyLock<Mutex<HashMap<String, Arc<DocStore>>>> = LazyLock::new(Mutex::default);
    STORES.lock().expect("document store registry").entry(dir.into()).or_insert_with(|| Arc::new(DocStore::new(dir))).clone()
}

fn update_title(doc: &mut Value, input: &Value) {
    let title = title(prop_text(input, "title"));
    if !title.is_empty() {
        set(doc, "title", Value::text(title));
    }
}

/// A document converted by the export adapter.
pub struct ExportedDoc {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub file_name: String,
}

/// The document converter (including any PDF renderer) and the asset store.
pub trait DocExports {
    fn export_doc(&self, doc: &Value, format: &str) -> Result<ExportedDoc>;
    fn save_asset(&self, data: &[u8], mime_type: &str, options: &Value) -> Result<String>;
}

const DESCRIPTION: &str = "This chat's document, which the user sees and edits in KesherAI (no Word needed): use it when the user wants a document, summary, report, essay outline, letter or notes to keep. Markdown: # headings, lists, > quotes, tables, code. action 'read' returns it. action 'export' saves the document as a real file in format pdf, docx (Word) or md and returns its link: use it when the user wants a PDF or Word file, then give them that link exactly as returned; never say it is a PDF unless 'export' with format pdf succeeded. 'write' replaces it all (title, body). 'append' adds text at the end. 'section' replaces the section under a heading (heading: its text; body: the new section, including its heading line); a heading not found is added at the end. Write in the user's language, the language of this conversation, unless they ask for another: never ask which language to use. Read first when the user may have edited it. id: another document's id (when the user names one, as in #/docs/<id>); leave it out for this chat's own.";

fn strings(values: &[&str]) -> Value {
    Value::Arr(values.iter().copied().map(Value::text).collect())
}

fn slice_index(text: &str, units: usize) -> usize {
    let mut offset = 0;
    for (at, ch) in text.char_indices() {
        if offset == units {
            return at;
        }
        offset += ch.len_utf16();
    }
    text.len()
}

fn edit_section(previous: &str, heading: &str, body: &str) -> String {
    let Some((start, end)) = find_section(previous, heading) else {
        return format!("{}\n\n{body}", previous.trim_end_matches(js_space));
    };
    let prefix = &previous[..slice_index(previous, start)];
    let suffix = &previous[slice_index(previous, end)..];
    let replaced = format!("{prefix}{}\n\n{suffix}", body.trim_end_matches(js_space));
    replace(&BLANK_LINES, &replaced, "\n\n", true).trim_end_matches(js_space).into()
}

/// The chat's single document tool.
pub struct DocTool<'a> {
    store: &'a DocStore,
    conv_id: &'a str,
    id: String,
    title: &'a dyn Fn() -> String,
    exports: Option<&'a dyn DocExports>,
}

/// Supplies the document tool for a chat, with export offered when an adapter is supplied.
pub fn doc_tools<'a>(
    store: &'a DocStore, conv_id: &'a str, title: &'a dyn Fn() -> String, exports: Option<&'a dyn DocExports>,
) -> [DocTool<'a>; 1] {
    [DocTool { store, conv_id, id: format!("chat-{conv_id}"), title, exports }]
}

impl DocTool<'_> {
    /// The tool's metadata and input schema in their wire order.
    pub fn spec(&self) -> Value {
        let mut actions = vec!["read", "write", "append", "section"];
        if self.exports.is_some() {
            actions.push("export");
        }
        let text = || obj([("type", Value::text("string"))]);
        let properties = obj([
            ("action", obj([("type", Value::text("string")), ("enum", strings(&actions))])),
            ("format", obj([
                ("type", Value::text("string")),
                ("enum", strings(&["pdf", "docx", "md"])),
                ("description", Value::text("For action 'export'.")),
            ])),
            ("id", text()),
            ("title", text()),
            ("body", text()),
            ("heading", text()),
        ]);
        let schema = obj([
            ("type", Value::text("object")),
            ("properties", properties),
            ("required", strings(&["action"])),
        ]);
        obj([
            ("risk", Value::text("read")),
            ("spec", obj([
                ("name", Value::text("document")),
                ("description", Value::text(DESCRIPTION)),
                ("inputSchema", schema),
            ])),
        ])
    }

    fn own(&self, io: &dyn DocIo, input: &Value) -> Result<Value> {
        let id = prop_text(input, "id");
        if !id.is_empty() && id != self.id {
            return self.store.get(io, id).ok().flatten().filter(|doc| truthy(Some(doc)))
                .ok_or_else(|| DocError::new(format!("No document \"{id}\"."), None));
        }
        if let Some(doc) = self.store.get(io, &self.id)?.filter(|v| *v != Value::Null) {
            return Ok(doc);
        }
        let mut title = prop_text(input, "title").to_owned();
        if title.is_empty() {
            title = (self.title)();
        }
        self.store.create(io, &obj([("title", Value::text(title)), ("convId", Value::text(self.conv_id))]))
    }

    fn export(&self, doc: &Value, input: &Value) -> Result<String> {
        let files = self.exports.ok_or_else(|| DocError::new("Exporting is not available here.", None))?;
        let format = string_or(input.get("format"), "");
        let format = replace(&FORMAT_PREFIX, &js::trim(&format).to_lowercase(), "", false);
        let (format, label) = match format.as_str() {
            "pdf" => ("pdf", "PDF"),
            "docx" | "word" | "doc" => ("docx", "Word"),
            "md" | "markdown" => ("md", "MD"),
            _ => return Err(DocError::new("Give the format: pdf, docx or md.", None)),
        };
        let made = files.export_doc(doc, format)?;
        let mut meta = obj([("fileName", Value::text(&made.file_name))]);
        copy(doc, "id", &mut meta, "docId");
        let id = files.save_asset(&made.data, &made.mime_type, &obj([("meta", meta)]))?;
        let kb = (made.data.len().saturating_add(512) / 1024).max(1);
        let name = made.file_name;
        Ok(format!("Saved {name} ({label}, {kb} KB): [{name}](/api/assets/{id}). Give the user this link exactly as written."))
    }

    pub fn run(&self, io: &dyn DocIo, input: &Value) -> Result<Value> {
        let action = string_or(input.get("action"), "read");
        let doc = self.own(io, input)?;
        let output = match action.as_str() {
            "read" => {
                let title = doc.get("title").map_or_else(|| "undefined".into(), js_string);
                let body = doc.get("body").filter(|v| truthy(Some(v))).map_or_else(|| "(empty)".into(), js_string);
                format!("# {title}\n\n{body}")
            }
            "export" => self.export(&doc, input)?,
            _ => self.edit(io, &doc, &action, input)?,
        };
        Ok(obj([("output", Value::text(output))]))
    }

    fn edit(&self, io: &dyn DocIo, doc: &Value, action: &str, input: &Value) -> Result<String> {
        let body = replace(&CR, prop_text(input, "body"), "", true);
        if js::trim(&body).is_empty() {
            return Err(DocError::new("Give the text (body).", None));
        }
        let id = prop_text(doc, "id");
        let saved = self.store.update(io, id, true, |doc| {
            let previous = prop_text(doc, "body");
            let next = match action {
                "write" => body.clone(),
                "append" => {
                    let previous = previous.trim_end_matches(js_space);
                    let gap = if previous.is_empty() { "" } else { "\n\n" };
                    format!("{previous}{gap}{body}")
                }
                "section" => edit_section(previous, &string_or(input.get("heading"), ""), &body),
                _ => return Err(DocError::new(format!("Unknown action \"{action}\"."), None)),
            };
            set(doc, "body", Value::text(next));
            if action == "write" {
                update_title(doc, input);
            }
            Ok(())
        })?;
        let ver = js_string(&version_number(&saved));
        let count = words(prop_text(&saved, "body")).write();
        let id = prop_text(&saved, "id");
        Ok(format!("Saved v{ver} ({count} words). The user sees it at #/docs/{id}. This saved the document in KesherAI only: it is not a PDF or Word file (use action 'export' for that)."))
    }
}
