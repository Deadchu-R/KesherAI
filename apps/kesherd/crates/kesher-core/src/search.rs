//! `/v1/folder-search`: finds a text in the text files under a folder. The same rules as the TypeScript it stands in for
//! (`searchFolder` in packages/core/src/folder-search.ts), which stays as the fallback: change both together.
//! Read-only: it opens files for reading and never follows a link.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use crate::protocol::{error_body, json_string, Request};

/// Folders that are caches or dependencies, never searched.
const SKIP: [&str; 9] = ["node_modules", ".git", "__pycache__", ".venv", "venv", "build", ".next", ".cache", "dist"];
/// A file bigger than this is skipped (it is not source code a person reads).
const MAX_FILE: u64 = 1024 * 1024;
/// The most files looked at in one search.
const MAX_FILES: usize = 3000;
/// The most hits a request may ask for.
const MAX_LIMIT: usize = 1000;
/// The longest line text sent, in UTF-16 units (what JavaScript's `slice` counts).
const MAX_TEXT: usize = 200;
/// How long one search may take; the caller then searches by itself.
const MAX_TIME: Duration = Duration::from_secs(10);

/// What to search for, checked.
#[derive(Debug, PartialEq)]
pub struct SearchRequest {
    /// The folder, a full path.
    pub root: PathBuf,
    /// The text to find, at least 2 UTF-16 units.
    pub text: String,
    /// The most hits, 1 to 1000.
    pub limit: usize,
}

impl SearchRequest {
    /// Reads `root`, `text` and `limit` from the query string; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let root = req.query_value("root").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("root must be a full path")?;
        let text = req.query_value("text").filter(|t| t.encode_utf16().count() >= 2).ok_or("text needs at least 2 characters")?;
        let limit = req.query_value("limit").and_then(|l| l.parse().ok()).filter(|l| (1..=MAX_LIMIT).contains(l)).ok_or("limit must be 1 to 1000")?;
        Ok(SearchRequest { root, text, limit })
    }
}

/// One line that holds the text.
#[derive(Debug, PartialEq)]
pub struct SearchHit {
    /// The path inside the folder, with `/`.
    pub path: String,
    /// The line number, from 1.
    pub line: usize,
    /// The line without trailing white space, cut to 200 UTF-16 units.
    pub text: String,
}

/// Why a search gave no answer.
#[derive(Debug, PartialEq)]
pub enum SearchError {
    /// The folder does not exist or cannot be read.
    Unreadable,
    /// It ran past its deadline.
    TooSlow,
}

/// The status and body that answer a search.
pub fn search_reply(request: &SearchRequest) -> (u16, String) {
    match search_folder(request, Instant::now() + MAX_TIME) {
        Ok(hits) => (200, hits_json(&hits)),
        Err(SearchError::Unreadable) => (404, error_body("the folder cannot be read")),
        Err(SearchError::TooSlow) => (503, error_body("the search took too long")),
    }
}

pub(crate) fn hits_json(hits: &[SearchHit]) -> String {
    let items: Vec<String> =
        hits.iter().map(|h| format!("{{\"path\":{},\"line\":{},\"text\":{}}}", json_string(&h.path), h.line, json_string(&h.text))).collect();
    format!("{{\"hits\":[{}]}}", items.join(","))
}

/// A file or folder still to visit: its name, and whether it is a folder.
type Entry = (String, bool);

/// The regular files and folders in `dir`, sorted by name in reverse (they are taken from the end). Links and names that
/// are not Unicode are left out.
fn entries(dir: &Path) -> std::io::Result<Vec<Entry>> {
    let mut list: Vec<Entry> = fs::read_dir(dir)?
        .flatten()
        .filter_map(|e| {
            let kind = e.file_type().ok()?;
            if !kind.is_file() && !kind.is_dir() {
                return None;
            }
            Some((e.file_name().into_string().ok()?, kind.is_dir()))
        })
        .collect();
    list.sort_unstable_by(|a, b| b.cmp(a));
    Ok(list)
}

/// A file's text; `None` when it is too big, binary (holds a zero byte) or cannot be read.
fn read_text(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(MAX_FILE + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_FILE || bytes.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// A line as it is sent: JavaScript's `trimEnd`, then at most `MAX_TEXT` UTF-16 units (never half a character).
fn shown(line: &str) -> String {
    let line = line.trim_end_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
    let mut units = 0;
    line.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= MAX_TEXT
        })
        .collect()
}

/// Searches the folder, in name order (by bytes), until `limit` hits, `MAX_FILES` files or the deadline. The folders
/// still open are kept in a list and not on the stack, so a very deep tree cannot overflow it.
pub fn search_folder(request: &SearchRequest, deadline: Instant) -> Result<Vec<SearchHit>, SearchError> {
    let needle = request.text.to_lowercase();
    let mut hits = Vec::new();
    let mut seen = 0;
    // Each open folder: its path, the prefix of the paths in it, and what is left to visit.
    let mut open = vec![(request.root.clone(), String::new(), entries(&request.root).map_err(|_| SearchError::Unreadable)?)];
    while let Some((dir, prefix, left)) = open.last_mut() {
        if seen >= MAX_FILES {
            break;
        }
        if Instant::now() >= deadline {
            return Err(SearchError::TooSlow);
        }
        let Some((name, is_dir)) = left.pop() else {
            open.pop();
            continue;
        };
        let (full, path) = (dir.join(&name), format!("{prefix}{name}"));
        if is_dir {
            if !SKIP.contains(&name.as_str()) {
                let inside = entries(&full).unwrap_or_default();
                open.push((full, format!("{path}/"), inside));
            }
            continue;
        }
        seen += 1;
        if crate::guard::secret(&full) {
            continue;
        }
        let Some(text) = read_text(&full) else { continue };
        for (i, line) in text.split('\n').enumerate() {
            if line.to_lowercase().contains(&needle) {
                hits.push(SearchHit { path: path.clone(), line: i + 1, text: shown(line) });
                if hits.len() >= request.limit {
                    return Ok(hits);
                }
            }
        }
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::parse_request;

    /// A fresh folder for one test, removed when dropped.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("kesherd-search-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            TempDir(dir)
        }

        fn write(&self, path: &str, bytes: &[u8]) {
            let full = self.0.join(path);
            fs::create_dir_all(full.parent().unwrap()).unwrap();
            fs::write(full, bytes).unwrap();
        }

        fn find(&self, text: &str, limit: usize) -> Vec<SearchHit> {
            let request = SearchRequest { root: self.0.clone(), text: text.into(), limit };
            search_folder(&request, Instant::now() + MAX_TIME).unwrap()
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn places(hits: &[SearchHit]) -> Vec<String> {
        hits.iter().map(|h| format!("{}:{}", h.path, h.line)).collect()
    }

    #[test]
    fn finds_lines_and_skips_what_is_not_source() {
        let t = TempDir::new("finds");
        t.write("src/a.ts", b"const Foo = 1;\nlet x;\nfoo();  \r\n");
        t.write("src/deep/er/b.ts", "\u{5e9}\u{5dc}\u{5d5}\u{5dd} FOO".as_bytes());
        t.write("node_modules/b.js", b"foo");
        t.write("bin.dat", b"foo\0");
        t.write("big.txt", &b"foo ".repeat(300_000));
        let hits = t.find("fOO", 200);
        assert_eq!(places(&hits), ["src/a.ts:1", "src/a.ts:3", "src/deep/er/b.ts:1"]);
        assert_eq!(hits[1].text, "foo();");
        assert_eq!(places(&t.find("foo", 2)), ["src/a.ts:1", "src/a.ts:3"]);
        assert_eq!(places(&t.find("\u{5dc}\u{5d5}\u{5dd}", 200)), ["src/deep/er/b.ts:1"]);
        assert!(t.find(".*", 200).is_empty(), "a text, not a pattern");
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_link() {
        let (t, other) = (TempDir::new("links"), TempDir::new("links-target"));
        other.write("secret.txt", b"foo");
        std::os::unix::fs::symlink(&other.0, t.0.join("folder")).unwrap();
        std::os::unix::fs::symlink(other.0.join("secret.txt"), t.0.join("file.txt")).unwrap();
        assert!(t.find("foo", 200).is_empty());
    }

    #[test]
    fn a_missing_folder_and_a_passed_deadline_are_errors() {
        let t = TempDir::new("errors");
        t.write("a.txt", b"foo");
        let request = |root: PathBuf| SearchRequest { root, text: "foo".into(), limit: 5 };
        assert_eq!(search_reply(&request(t.0.join("nope"))).0, 404);
        assert_eq!(search_folder(&request(t.0.clone()), Instant::now()), Err(SearchError::TooSlow));
        let reply = search_reply(&request(t.0.clone()));
        assert_eq!(reply, (200, r#"{"hits":[{"path":"a.txt","line":1,"text":"foo"}]}"#.to_string()));
    }

    #[test]
    fn long_lines_are_cut_like_javascript() {
        assert_eq!(shown(&"a".repeat(300)).len(), 200);
        assert_eq!(shown(&"\u{1f600}".repeat(150)).chars().count(), 100, "two UTF-16 units each");
        assert_eq!(shown("a\u{a0}\u{feff}\r"), "a");
        assert_eq!(shown("a\u{85}"), "a\u{85}");
    }

    #[test]
    fn checks_the_query() {
        let from = |query: &str| SearchRequest::from_request(&parse_request(format!("GET /v1/folder-search?{query} HTTP/1.1").as_bytes()).unwrap());
        let root = if cfg!(windows) { "C%3A%5Cw" } else { "%2Fw" };
        let ok = from(&format!("root={root}&text=a+b&limit=200")).unwrap();
        assert!(ok.root.is_absolute() && ok.text == "a b" && ok.limit == 200);
        assert!(from("text=ab&limit=5").is_err());
        assert!(from("root=w&text=ab&limit=5").is_err(), "not a full path");
        assert!(from(&format!("root={root}&text=a&limit=5")).is_err(), "too short");
        for limit in ["", "&limit=0", "&limit=1001", "&limit=-1", "&limit=x"] {
            assert!(from(&format!("root={root}&text=ab{limit}")).is_err(), "{limit}");
        }
    }
}
