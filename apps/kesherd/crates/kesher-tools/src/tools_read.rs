//! The tools that only read: `list_files`, `read_file` (tools.ts), `read_document` (documents.ts), `code_map`,
//! `find_symbol` and `find_assets` (code-intel.ts), as one runner over the ports that already do the work. Paths go
//! through [`Roots`], as in the TypeScript. Change both sides together. A library only: nothing runs it yet.
//!
//! Known differences, all on the side of refusing: PDF and Word files are refused (the app reads them), only a regular
//! file is read, and the text for a missing document is our own. `search` is not here: its pattern is a JavaScript
//! regular expression.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::atomic::AtomicBool;

use kesher_base::js::trim;
use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent_files::{list_files, read_file, Roots};
use kesher_core::tools_api::CodeIntelRequest;

use crate::{code_intel, documents};

const NAMES: [&str; 6] = ["list_files", "read_file", "read_document", "code_map", "find_symbol", "find_assets"];
const MAX_DOCUMENT: u64 = 200 * 1024 * 1024;
const NO_FOLDER: &str = "This conversation has no project folder.";

/// The read tools of one chat.
#[derive(Debug)]
pub struct ReadTools {
    roots: Roots,
}

/// A string argument (`str` of tools.ts): absent is empty unless required.
fn string<'a>(input: &'a Value, key: &str, required: bool) -> Result<&'a str, String> {
    match input.get(key) {
        Some(v) => v.as_str(),
        None if !required => Some(""),
        None => None,
    }
    .ok_or_else(|| format!("Missing or invalid \"{key}\" (expected a string)."))
}

/// A trimmed string argument, empty when it is not a string (`str` of code-intel.ts).
fn word<'a>(input: &'a Value, key: &str) -> &'a str {
    trim(input.get(key).and_then(Value::as_str).unwrap_or_default())
}

/// JavaScript's `Number` of a value that is there; `None` for what is not a number.
fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Null => Some(0.0),
        Value::Str(s) if trim(s).is_empty() => Some(0.0),
        Value::Str(s) => trim(s).parse().ok(),
        other => other.as_f64(),
    }
    .filter(|n: &f64| n.is_finite())
}

/// A whole number at least `min`.
fn whole(n: f64, min: u64) -> u64 {
    // `as` saturates.
    (n.floor().max(0.0) as u64).max(min)
}

/// Node's `extname`: with the dot, empty for a name like `.env`.
fn extension(path: &str) -> String {
    Path::new(path).extension().map_or_else(String::new, |e| format!(".{}", e.to_string_lossy()))
}

impl ReadTools {
    pub fn new(roots: Roots) -> ReadTools {
        ReadTools { roots }
    }

    fn list(&self, input: &Value, stop: &AtomicBool) -> Result<String, String> {
        let path = string(input, "path", false)?;
        let glob = string(input, "glob", false)?;
        list_files(&self.roots, path, glob, stop)
    }

    fn read(&self, input: &Value) -> Result<String, String> {
        let path = string(input, "path", true)?;
        // `input.offset ?? 1`, and `Number(input.limit ?? …) || …`.
        let offset = input.get("offset").map(|v| match v {
            Value::Null => 1,
            v => number(v).map_or(1, |n| whole(n, 1)),
        });
        let limit = input.get("limit").map(|v| match number(v) {
            Some(n) if n != 0.0 => whole(n, 1),
            _ => 0,
        });
        let read = read_file(&self.roots, path, offset, limit)?;
        if !read.wants_outline {
            return Ok(read.body);
        }
        let outline = self.outline(path);
        Ok(if outline.is_empty() { read.body } else { format!("{outline}\n\n{}", read.body) })
    }

    /// `fileOutline` of read-memo.ts, for a file `read_file` just read.
    fn outline(&self, path: &str) -> String {
        const MAX: usize = 80;
        let Some(text) = self.roots.resolve(path).ok().and_then(|p| fs::read(p).ok()) else { return String::new() };
        let text = String::from_utf8_lossy(&text);
        let symbols = code_intel::symbols_with_lines(&text, &extension(path), MAX);
        if symbols.is_empty() {
            return String::new();
        }
        let mut lines = vec![format!("Outline of {path} ({} lines; read a part with offset/limit):", text.split('\n').count())];
        lines.extend(symbols.iter().map(|(name, line)| format!("  L{line} {name}")));
        if symbols.len() >= MAX {
            lines.push("  … (more below)".to_string());
        }
        lines.join("\n")
    }

    fn document(&self, input: &Value) -> Result<String, String> {
        let given = match input.get("path") {
            None | Some(Value::Null) => "",
            Some(v) => v.as_str().ok_or("Missing or invalid \"path\" (expected a string).")?,
        };
        let full = self.roots.resolve(given)?;
        let info = fs::metadata(&full).map_err(|_| format!("{given} does not exist."))?;
        if !info.is_file() {
            return Err(format!("{given} is not a file."));
        }
        let too_big = || "The document is too big (over 200 MB).".to_string();
        if info.len() > MAX_DOCUMENT {
            return Err(too_big());
        }
        let mut data = Vec::new();
        File::open(&full).and_then(|f| f.take(MAX_DOCUMENT + 1).read_to_end(&mut data)).map_err(|_| format!("{given} cannot be read."))?;
        if data.len() as u64 > MAX_DOCUMENT {
            return Err(too_big());
        }
        let name = full.file_name().map_or_else(String::new, |n| n.to_string_lossy().into_owned());
        let doc = documents::document_text(&data, &name)?.ok_or("PDF and Word files are read by the app, not by this engine yet.")?;
        let page = |key: &str| input.get(key).and_then(number).map_or(0, |n| whole(n, 0) as usize);
        let query = input.get("query").and_then(Value::as_str).unwrap_or_default();
        Ok(documents::read_document(&doc, query, page("from_page"), page("to_page")))
    }

    fn code(&self, tool: &str, input: &Value) -> Result<String, String> {
        let root = self.roots.workspace.clone().ok_or(NO_FOLDER)?;
        let path = if tool == "code_map" { word(input, "path") } else { "" };
        let under = if path.is_empty() { None } else { Some(self.roots.resolve(path)?) };
        let key = if tool == "find_symbol" { "name" } else { "query" };
        let request = CodeIntelRequest { tool: tool.to_string(), root, under, query: word(input, key).to_string() };
        let (status, body) = code_intel::code_intel_reply(&request);
        let body = Value::parse(&body).ok_or("The answer could not be made.")?;
        let text = |k: &str| body.get(k).and_then(Value::as_str).map(str::to_string);
        match text("output") {
            Some(output) if status == 200 => Ok(output),
            _ => Err(text("error").unwrap_or_else(|| "The project could not be read.".to_string())),
        }
    }

    /// Runs one call.
    ///
    /// # Errors
    /// The text the model is told.
    pub fn call(&self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        let input = &call.arguments;
        let output = match call.name.as_str() {
            "list_files" => self.list(input, stop),
            "read_file" => self.read(input),
            "read_document" => self.document(input),
            name @ ("code_map" | "find_symbol" | "find_assets") => self.code(name, input),
            other => Err(format!("There is no tool called \"{}\".", other.chars().take(100).collect::<String>())),
        }?;
        ToolOutput::from_value(&Value::Obj(vec![("output".into(), Value::Str(output))])).ok_or_else(|| "The answer could not be made.".to_string())
    }
}

impl ToolRunner for ReadTools {
    fn specs(&self) -> Vec<ToolSpec> {
        NAMES.iter().filter_map(|n| crate::registry::own(n)).map(|t| t.spec).collect()
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.call(call, stop)
    }
}
