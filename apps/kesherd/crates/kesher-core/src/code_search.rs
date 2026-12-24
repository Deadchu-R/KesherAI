//! `/v1/code-search`: the agent's `search` tool, done with ripgrep's libraries: a regular expression (any case) over
//! the text files under a folder, with an optional path glob. The same rules as the TypeScript it stands in for
//! (`searchTool` in packages/agent/src/tools.ts, the fallback), and it also leaves out what `.gitignore` names.
//! Read-only: it never follows a link.

use std::fs::{self, File};
use std::io::Read;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::sinks::{Lossy, UTF8};
use grep_searcher::{Searcher, SearcherBuilder};
use ignore::WalkBuilder;

use crate::protocol::{error_body, Request};
use crate::search::{hits_json, SearchError, SearchHit};

/// Folders never searched: `IGNORED_DIRS` in packages/agent/src/workspace.ts; change both together.
pub(crate) const SKIP: [&str; 17] = [
    ".git", "node_modules", "dist", "build", "out", ".next", ".venv", "venv", "__pycache__", ".cache", "target", "Library", "Temp", "Binaries",
    "Intermediate", "DerivedDataCache", "Saved",
];
/// A file bigger than this is skipped.
const MAX_FILE: u64 = 1024 * 1024;
/// The most hits a request may ask for.
const MAX_LIMIT: usize = 1000;
/// The longest line text sent, in UTF-16 units.
const MAX_TEXT: usize = 240;
/// How long one search may take; the caller then searches by itself.
const MAX_TIME: Duration = Duration::from_secs(10);

/// What to search for, checked.
#[derive(Debug, PartialEq)]
pub struct CodeSearchRequest {
    /// The folder, a full path.
    pub root: PathBuf,
    /// A regular expression (Rust syntax), matched against each line, any case.
    pub pattern: String,
    /// Only files whose path matches this glob (`**`, `*`, `?`, `{a,b}`; any case).
    pub glob: Option<String>,
    /// Put before each file's path when the glob is matched (the folder's place in the project, ending in `/`).
    pub prefix: String,
    /// The most hits, 1 to 1000.
    pub limit: usize,
}

impl CodeSearchRequest {
    /// Reads `root`, `pattern`, `glob`, `prefix` and `limit`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let root = req.query_value("root").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("root must be a full path")?;
        let pattern = req.query_value("pattern").filter(|p| !p.is_empty()).ok_or("pattern is missing")?;
        let limit = req.query_value("limit").and_then(|l| l.parse().ok()).filter(|l| (1..=MAX_LIMIT).contains(l)).ok_or("limit must be 1 to 1000")?;
        let glob = req.query_value("glob").filter(|g| !g.is_empty());
        let prefix = req.query_value("prefix").unwrap_or_default();
        Ok(CodeSearchRequest { root, pattern, glob, prefix, limit })
    }
}

/// The status and body that answer a code search.
pub fn code_search_reply(request: &CodeSearchRequest) -> (u16, String) {
    match search_code(request, Instant::now() + MAX_TIME) {
        Ok(hits) => (200, hits_json(&hits)),
        Err(CodeSearchError::BadPattern) => (400, error_body("the pattern or glob is not supported")),
        Err(CodeSearchError::Search(SearchError::Unreadable)) => (404, error_body("the folder cannot be read")),
        Err(CodeSearchError::Search(SearchError::TooSlow)) => (503, error_body("the search took too long")),
    }
}

/// Why a code search gave no answer.
#[derive(Debug, PartialEq)]
pub enum CodeSearchError {
    /// The pattern or the glob does not compile here.
    BadPattern,
    /// The folder could not be searched.
    Search(SearchError),
}

/// The glob as a regular expression, as `globToRegExp` (packages/agent/src/workspace.ts) writes it.
pub(crate) fn glob_regex(glob: &str) -> String {
    let mut re = String::from("^");
    let mut chars = glob.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '*' if chars.next_if_eq(&'*').is_some() => re.push_str(if chars.next_if_eq(&'/').is_some() { "(?:.*/)?" } else { ".*" }),
            '*' => re.push_str("[^/]*"),
            '?' => re.push_str("[^/]"),
            '{' => re.push_str("(?:"),
            '}' => re.push(')'),
            ',' => re.push('|'),
            '.' | '+' | '^' | '$' | '(' | ')' | '|' | '[' | ']' | '\\' => {
                re.push('\\');
                re.push(c);
            }
            _ => re.push(c),
        }
    }
    re.push('$');
    re
}

fn glob_matches(searcher: &mut Searcher, glob: &RegexMatcher, path: &str) -> bool {
    let mut found = false;
    let sink = UTF8(|_, _| {
        found = true;
        Ok(false)
    });
    searcher.search_slice(glob, path.as_bytes(), sink).is_ok() && found
}

/// A line as it is sent: JavaScript's `trim`, then at most `MAX_TEXT` UTF-16 units (never half a character).
fn shown(line: &str) -> String {
    let line = line.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
    let mut units = 0;
    line.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_TEXT
        })
        .collect()
}

/// Searches the folder, in name order (by bytes), until `limit` hits or the deadline.
pub fn search_code(request: &CodeSearchRequest, deadline: Instant) -> Result<Vec<SearchHit>, CodeSearchError> {
    let matcher = RegexMatcherBuilder::new()
        .case_insensitive(true)
        .line_terminator(Some(b'\n'))
        .build(&request.pattern)
        .map_err(|_| CodeSearchError::BadPattern)?;
    let glob = match &request.glob {
        Some(g) => Some(RegexMatcherBuilder::new().case_insensitive(true).build(&glob_regex(g)).map_err(|_| CodeSearchError::BadPattern)?),
        None => None,
    };
    // A file is not a folder to search (the walker would search it): the same 404 as a missing one.
    fs::read_dir(&request.root).map_err(|_| CodeSearchError::Search(SearchError::Unreadable))?;
    // No byte-order-mark handling: the lines are what the TypeScript reads as UTF-8.
    let mut searcher = SearcherBuilder::new().line_number(true).bom_sniffing(false).build();
    let mut names = SearcherBuilder::new().build();
    let walk = WalkBuilder::new(&request.root)
        .standard_filters(false)
        .git_ignore(true)
        .git_exclude(true)
        .parents(true)
        .follow_links(false)
        .sort_by_file_name(|a, b| a.cmp(b))
        .filter_entry(|e| !(e.depth() > 0 && e.file_type().is_some_and(|t| t.is_dir()) && e.file_name().to_str().is_some_and(|n| SKIP.contains(&n))))
        .build();
    let mut hits: Vec<SearchHit> = Vec::new();
    for entry in walk {
        if hits.len() >= request.limit {
            break;
        }
        if Instant::now() >= deadline {
            return Err(CodeSearchError::Search(SearchError::TooSlow));
        }
        // Only regular files: a link is neither followed nor read.
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Some(parts) = entry.path().strip_prefix(&request.root).ok().and_then(|p| p.iter().map(|part| part.to_str()).collect::<Option<Vec<_>>>())
        else {
            continue;
        };
        let path = parts.join("/");
        if crate::guard::secret(entry.path()) {
            continue;
        }
        if glob.as_ref().is_some_and(|g| !glob_matches(&mut names, g, &format!("{}{path}", request.prefix))) {
            continue;
        }
        let mut bytes = Vec::new();
        let read = File::open(entry.path()).and_then(|f| f.take(MAX_FILE + 1).read_to_end(&mut bytes));
        if read.is_err() || bytes.len() as u64 > MAX_FILE || bytes.contains(&0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes).replace("\r\n", "\n");
        let sink = Lossy(|line, found: &str| {
            hits.push(SearchHit { path: path.clone(), line: line as usize, text: shown(found.strip_suffix('\n').unwrap_or(found)) });
            Ok(hits.len() < request.limit)
        });
        // An error here is one file's; the others are still searched.
        let _ = searcher.search_slice(&matcher, text.as_bytes(), sink);
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::parse_request;
    use std::path::Path;

    /// A fresh folder for one test, removed when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kesherd-code-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        fn write(&self, path: &str, bytes: &[u8]) {
            let full = self.0.join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, bytes).unwrap();
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn request(root: &Path, pattern: &str, glob: Option<&str>, limit: usize) -> CodeSearchRequest {
        CodeSearchRequest { root: root.to_path_buf(), pattern: pattern.into(), glob: glob.map(str::to_string), prefix: String::new(), limit }
    }

    fn places(t: &TempDir, pattern: &str, glob: Option<&str>, limit: usize) -> Vec<String> {
        let hits = search_code(&request(&t.0, pattern, glob, limit), Instant::now() + MAX_TIME).unwrap();
        hits.iter().map(|h| format!("{}:{}:{}", h.path, h.line, h.text)).collect()
    }

    #[test]
    fn matches_skips_ignored_and_caps() {
        let t = TempDir::new("finds");
        // `.gitignore` counts inside a git repository, as for ripgrep.
        t.write(".git/HEAD", b"ref: refs/heads/main\n");
        t.write(".gitignore", b"ignored.txt\nlogs/\n");
        t.write("ignored.txt", b"foo");
        t.write("logs/a.log", b"foo");
        t.write("node_modules/b.js", b"foo");
        t.write("bin.dat", b"foo\0");
        t.write("big.txt", &b"foo ".repeat(300_000));
        t.write("src/a.ts", b"  const Foo = 1;\r\nlet x;\r\nfoo()\r\n");
        t.write("src/deep/b.cs", "\u{5e9}\u{5dc}\u{5d5}\u{5dd} FOO".as_bytes());
        t.write(".env", b"foo=1");
        assert_eq!(
            places(&t, "fo+", None, 100),
            ["src/a.ts:1:const Foo = 1;", "src/a.ts:3:foo()", "src/deep/b.cs:1:\u{5e9}\u{5dc}\u{5d5}\u{5dd} FOO"]
        );
        assert_eq!(places(&t, "fo+", None, 2).len(), 2);
        assert_eq!(places(&t, "\\)$", None, 100), ["src/a.ts:3:foo()"], "$ is the line's end, CRLF too");
        assert_eq!(places(&t, "foo", Some("**/*.CS"), 100).len(), 1);
        assert_eq!(places(&t, "foo", Some("*.cs"), 100).len(), 0, "one * stays in one folder");
        assert_eq!(places(&t, "foo", Some("src/*.{ts,js}"), 100).len(), 2);
        let mut inside = request(&t.0.join("src"), "foo", Some("src/*.ts"), 100);
        inside.prefix = "src/".into();
        assert_eq!(search_code(&inside, Instant::now() + MAX_TIME).unwrap().len(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_link() {
        let (t, other) = (TempDir::new("links"), TempDir::new("links-target"));
        other.write("secret.txt", b"foo");
        std::os::unix::fs::symlink(&other.0, t.0.join("folder")).unwrap();
        std::os::unix::fs::symlink(other.0.join("secret.txt"), t.0.join("file.txt")).unwrap();
        assert!(places(&t, "foo", None, 10).is_empty());
    }

    #[test]
    fn errors_and_the_query() {
        let t = TempDir::new("errors");
        t.write("a.txt", b"foo");
        assert_eq!(code_search_reply(&request(&t.0.join("nope"), "foo", None, 5)).0, 404);
        assert_eq!(code_search_reply(&request(&t.0.join("a.txt"), "foo", None, 5)).0, 404, "a file is not a folder");
        assert_eq!(code_search_reply(&request(&t.0, "(", None, 5)).0, 400);
        assert_eq!(search_code(&request(&t.0, "foo", None, 5), Instant::now()), Err(CodeSearchError::Search(SearchError::TooSlow)));
        let from = |query: &str| CodeSearchRequest::from_request(&parse_request(format!("GET /v1/code-search?{query} HTTP/1.1").as_bytes()).unwrap());
        let root = if cfg!(windows) { "C%3A%5Cw" } else { "%2Fw" };
        let ok = from(&format!("root={root}&pattern=a%2B&glob=*.rs&prefix=x%2F&limit=300")).unwrap();
        assert!(ok.pattern == "a+" && ok.glob.as_deref() == Some("*.rs") && ok.prefix == "x/" && ok.limit == 300);
        assert!(from("root=w&pattern=a&limit=5").is_err());
        assert!(from(&format!("root={root}&limit=5")).is_err());
        assert!(from(&format!("root={root}&pattern=a&limit=0")).is_err());
    }
}
