//! The `search` tool (tools.ts; change both sides together), over kesher-core's `search_code`.
//! `tests/tools_search.rs` replays what the TypeScript writes. A library only: nothing calls it.
//!
//! It answers as the app does with kesherd's search on: what `.gitignore` names and key files are left out. The
//! expressions only JavaScript reads are left to the app with [`APP_PATTERN`]. The approval gate is the caller's.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use grep_matcher::Matcher;
use grep_regex::RegexMatcherBuilder;
use kesher_base::json::{Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolOutput, ToolRunner, ToolSpec};
use kesher_core::agent_files::{display_path, Roots};
use kesher_core::code_search::{search_code, CodeSearchError, CodeSearchRequest};
use kesher_core::search::SearchError;

use crate::js_pattern;

/// The answer for an expression the app searches with.
pub const APP_PATTERN: &str = "This regular expression is searched by the app.";
const SEARCH_HITS: usize = 300;
const SEARCH_TIME: Duration = Duration::from_secs(10);

/// The search tool of a chat.
#[derive(Debug)]
pub struct SearchTool {
    roots: Roots,
}

impl SearchTool {
    #[must_use]
    pub fn new(roots: Roots) -> SearchTool {
        SearchTool { roots }
    }

    /// Runs one call.
    ///
    /// # Errors
    /// The text the model is told.
    pub fn call(&self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        if call.name != "search" {
            return Err(format!("There is no tool called \"{}\".", call.name.chars().take(100).collect::<String>()));
        }
        let output = self.search(&call.arguments, stop)?;
        ToolOutput::from_value(&Value::Obj(vec![("output".into(), Value::Str(output))])).ok_or_else(|| "The answer could not be made.".into())
    }

    fn search(&self, input: &Value, stop: &AtomicBool) -> Result<String, String> {
        let root = self.roots.workspace.as_deref().ok_or("This conversation has no project folder. Start a code conversation to work with files.")?;
        let given = text(input, "pattern")?.ok_or_else(|| expected("pattern"))?;
        let (pattern, note) = pattern_of(given)?;
        let glob = text(input, "glob")?.filter(|g| !g.is_empty());
        let path = text(input, "path")?.filter(|p| !p.is_empty());
        let dir = self.roots.resolve(path.unwrap_or("."))?;
        let real = |p: &Path| fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
        let inside = real(&dir).starts_with(real(root));
        let at = if inside { display_path(root, &dir) } else { ".".into() };
        let prefix = if at == "." { String::new() } else { format!("{at}/") };
        let request = CodeSearchRequest { root: dir.clone(), pattern, glob: glob.map(str::to_string), prefix: prefix.clone(), limit: SEARCH_HITS };
        let hits = match search_code(&request, Instant::now() + SEARCH_TIME) {
            Ok(hits) => hits,
            // A file or a folder that is not there has no matches, as the TypeScript's walk answers.
            Err(CodeSearchError::Search(SearchError::Unreadable)) => Vec::new(),
            Err(CodeSearchError::Search(SearchError::TooSlow)) => return Err("The search took too long; search a smaller folder (path).".into()),
            Err(CodeSearchError::BadPattern) => return Err(APP_PATTERN.into()),
        };
        if stop.load(Ordering::Relaxed) {
            return Err("Stopped.".into());
        }
        let grants: Vec<String> = self.roots.extra.iter().filter(|g| **g != dir).map(|g| g.display().to_string()).collect();
        if hits.is_empty() && inside && !grants.is_empty() {
            return Ok(format!("{note}No matches in your own folder. You can also search: {} (pass it as path).", grants.join(", ")));
        }
        let lines: Vec<String> = hits
            .iter()
            .map(|h| {
                let file = if inside { format!("{prefix}{}", h.path) } else { h.path.split('/').fold(dir.clone(), |at: PathBuf, part| at.join(part)).display().to_string() };
                format!("{file}:{}: {}", h.line, h.text)
            })
            .collect();
        Ok(format!("{note}{}", if lines.is_empty() { "No matches.".into() } else { lines.join("\n") }))
    }
}

/// The expression to search with, and the note that goes before the answer.
fn pattern_of(given: &str) -> Result<(String, &'static str), String> {
    if js_pattern::js_refuses(given) {
        if !given.chars().any(char::is_alphanumeric) {
            return Err(format!("Invalid regular expression: /{given}/i"));
        }
        let mut literal = String::new();
        for c in given.chars() {
            if ".*+?^${}()|[]\\".contains(c) {
                literal.push('\\');
            }
            literal.push(c);
        }
        return Ok((literal, "[Not a valid regular expression, so it was searched as plain text.]\n"));
    }
    let rust = js_pattern::rust_pattern(given).ok_or(APP_PATTERN)?;
    // One that matches an empty line counts lines differently, as in `rustPattern`.
    let matcher = RegexMatcherBuilder::new().case_insensitive(true).build(&rust).map_err(|_| APP_PATTERN)?;
    if matcher.is_match(b"").unwrap_or(true) {
        return Err(APP_PATTERN.into());
    }
    Ok((rust, ""))
}

fn expected(key: &str) -> String {
    format!("Missing or invalid \"{key}\" (expected a string).")
}

/// `str` of tools.ts: a member that is not a string is an error; `None` when it is not there.
fn text<'a>(input: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    input.get(key).map(|v| v.as_str().ok_or_else(|| expected(key))).transpose()
}

impl ToolRunner for SearchTool {
    fn specs(&self) -> Vec<ToolSpec> {
        crate::registry::own("search").map(|t| t.spec).into_iter().collect()
    }

    fn run(&mut self, call: &ToolCall, stop: &AtomicBool) -> Result<ToolOutput, String> {
        self.call(call, stop)
    }
}
