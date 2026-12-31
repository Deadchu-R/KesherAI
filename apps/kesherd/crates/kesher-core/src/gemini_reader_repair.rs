//! `GeminiReader`'s one-time repairs (`resetReaderData`, `dropStaleDuplicates`) and the research folder's layout.
//! Library only: nothing calls it yet.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;

use crate::gemini_reader_2::strip;
use crate::gemini_reader_4::hash_text;
use crate::gemini_reader_state::{field, set, GeminiReader, Obj, ReaderStore};

const STALE_FIX: &str = "stale-duplicates-1";
const RESET_FIX: &str = "reader-reset-2";
const READ_LOG: &str = "(read by KesherAI's research reader)";

/// What the repairs need beyond the reader's store.
pub trait RepairStore: ReaderStore {
    /// The names in a folder; empty when it cannot be read.
    fn list(&self, dir: &Path) -> Vec<String>;
    /// Removes a file; a failure is ignored.
    fn remove(&mut self, path: &Path);
    /// Takes the files' inbox items back; how many went.
    fn unrecord(&mut self, _files: &[String]) -> u64 {
        0
    }
}

/// Where the research files are (`layout`).
pub struct Layout {
    pub research: PathBuf,
    pub log: PathBuf,
    pub work_list: PathBuf,
    pub plan: PathBuf,
    repo: bool,
}

impl Layout {
    pub fn new(dir: &Path, repo: bool) -> Self {
        let (research, base) = if repo { (dir.join("docs").join("research"), dir.join("docs")) } else { (dir.to_path_buf(), dir.to_path_buf()) };
        Layout { research, log: base.join("RESEARCH_LOG.md"), work_list: base.join("WORK_LIST.md"), plan: base.join("PLAN_SUGGESTIONS.md"), repo }
    }

    /// A report's name as the files refer to it.
    pub fn rel(&self, name: &str) -> String {
        if self.repo {
            format!("docs/research/{name}")
        } else {
            name.to_owned()
        }
    }
}

/// `/^gemini-[\w.-]+\.md$/`: a plain name, so it never leaves the folder.
fn own_name(n: &str) -> bool {
    n.strip_prefix("gemini-").and_then(|r| r.strip_suffix(".md")).is_some_and(|m| !m.is_empty() && m.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b)))
}

/// The folder's own report names, in name order.
fn own_files<S: RepairStore>(store: &S, dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = store.list(dir).into_iter().filter(|n| own_name(n)).collect();
    names.sort();
    names
}

/// The body after "# title" and a "Source: Gemini …" line that starts as given.
fn body<'a>(text: &'a str, source: &str) -> Option<&'a str> {
    let rest = text.strip_prefix("# ")?;
    rest[rest.find('\n')?..].strip_prefix("\n\n")?.strip_prefix(source)
}

/// `log.split(/(?=\n## )/)`.
fn entries(log: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut from = 0;
    for (i, _) in log.match_indices("\n## ") {
        if i > 0 {
            out.push(&log[from..i]);
            from = i;
        }
    }
    out.push(&log[from..]);
    out
}

fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

/// `/Full text: (\S+)\n/g`.
fn full_texts(part: &str) -> impl Iterator<Item = &str> {
    part.split("Full text: ").skip(1).filter_map(|r| r.find(space).filter(|&i| i > 0 && r[i..].starts_with('\n')).map(|i| &r[..i]))
}

/// The file a WORK_LIST line of the reader names: `/; Gemini research [^,]*, ([^,)]+)\)$/`.
fn task_file(line: &str) -> Option<&str> {
    let (head, tail) = line.strip_suffix(')')?.rsplit_once(',')?;
    let file = tail.strip_prefix(' ').filter(|f| !f.is_empty() && !f.contains(')'))?;
    head.rsplit(',').next()?.contains("; Gemini research ").then_some(file)
}

/// `localeCompare(…, "en", { numeric: true })` for the report names (ASCII letters, digits, `_ . -`).
fn name_order(name: &str) -> (Vec<u64>, Vec<bool>) {
    let mut primary = Vec::new();
    let mut chars = name.chars().peekable();
    while let Some(c) = chars.next() {
        if c.is_ascii_digit() {
            let mut digits = String::from(c);
            while let Some(d) = chars.next_if(char::is_ascii_digit) {
                digits.push(d);
            }
            let value = digits.trim_start_matches('0');
            primary.push(100);
            primary.push(value.len() as u64);
            primary.extend(value.bytes().map(u64::from));
        } else {
            primary.push(match c {
                '_' => 2,
                '-' => 3,
                '.' => 4,
                _ => 200 + u64::from(c.to_ascii_lowercase()),
            });
        }
    }
    (primary, name.chars().map(|c| c.is_ascii_uppercase()).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list(o: &Obj, key: &str) -> Vec<Value> {
    match field(o, key) {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

fn plural(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "s"
    }
}

/// Appends the fixes, each once.
fn add_fixes(o: &mut Obj, more: &[&str]) {
    let mut fixes = list(o, "fixes");
    for f in more {
        fixes.push(Value::text(*f));
    }
    let mut seen: Vec<Value> = Vec::new();
    for f in fixes {
        if !seen.contains(&f) {
            seen.push(f);
        }
    }
    set(o, "fixes", Value::Arr(seen));
}

impl<S: RepairStore> GeminiReader<S> {
    /// Removes everything saved from chats before reads were scoped to the chat's own conversation; once.
    pub fn reset_reader_data(&mut self) -> Result<(), String> {
        if list(&self.saved, "fixes").contains(&Value::text(RESET_FIX)) {
            return Ok(());
        }
        let (dir, repo) = self.target();
        let lay = Layout::new(&dir, repo);
        let mut dropped: Vec<String> = Vec::new();
        let mut kept: HashSet<String> = HashSet::new();
        for n in own_files(&self.store, &lay.research) {
            let path = lay.research.join(&n);
            let file = self.store.read(&path).unwrap_or_default();
            if body(&file, "Source: Gemini scheduled action, read by KesherAI").is_none() {
                kept.insert(lay.rel(&n));
                continue;
            }
            self.store.remove(&path);
            dropped.push(lay.rel(&n));
        }
        let add = |dropped: &mut Vec<String>, f: &str| {
            if !dropped.iter().any(|d| d == f) {
                dropped.push(f.to_owned());
            }
        };
        if let Some(log) = self.store.read(&lay.log) {
            let parts = entries(&log);
            for part in parts.iter().filter(|p| p.contains(READ_LOG)) {
                for f in full_texts(part) {
                    add(&mut dropped, f);
                }
            }
            let left: String = parts.into_iter().filter(|p| !p.contains(READ_LOG)).collect();
            if left != log {
                self.store.write(&lay.log, &left)?;
            }
        }
        if let Some(work) = self.store.read(&lay.work_list) {
            let left = work.split('\n').filter(|l| task_file(l).is_none_or(|f| kept.contains(f))).collect::<Vec<_>>().join("\n");
            if left != work {
                self.store.write(&lay.work_list, &left)?;
            }
        }
        let (stay, go): (Vec<Value>, Vec<Value>) = list(&self.saved, "results").into_iter().partition(|r| kept.contains(text(r, "file")));
        for r in &go {
            add(&mut dropped, text(r, "file"));
        }
        set(&mut self.saved, "results", Value::Arr(stay));
        let mut requests = self.members("requests");
        for (_, r) in &mut requests {
            let Value::Obj(r) = r else { continue };
            let gone = field(r, "file").and_then(Value::as_str).is_some_and(|f| !f.is_empty() && dropped.iter().any(|d| d == f));
            if gone && field(r, "status").and_then(Value::as_str) == Some("done") {
                set(r, "status", Value::text("asked"));
                r.retain(|(k, _)| k != "file");
            }
        }
        set(&mut self.saved, "requests", Value::Obj(requests));
        let had = dropped.len() + self.members("chats").len() + self.members("probed").len();
        set(&mut self.saved, "chats", Value::Obj(Vec::new()));
        set(&mut self.saved, "probed", Value::Obj(Vec::new()));
        set(&mut self.saved, "reportHashes", Value::Arr(Vec::new()));
        let n = if dropped.is_empty() { 0 } else { self.store.unrecord(&dropped) };
        if had > 0 {
            self.store.log(&format!("reader reset: {} saved result{} removed ({n} inbox items); every chat is read again", dropped.len(), plural(dropped.len())));
        }
        add_fixes(&mut self.saved, &[RESET_FIX, STALE_FIX]);
        self.save()
    }

    /// Removes the reader's own reports that only repeat an earlier one (what the stale-page bug saved); once.
    pub fn drop_stale_duplicates(&mut self) -> Result<(), String> {
        if list(&self.saved, "fixes").contains(&Value::text(STALE_FIX)) {
            return Ok(());
        }
        let mut chats = self.members("chats");
        let mut order: Vec<usize> = (0..chats.len()).collect();
        let read_at = |v: &Value| v.get("readAt").and_then(Value::as_f64).unwrap_or(0.0);
        order.sort_by(|&a, &b| read_at(&chats[a].1).total_cmp(&read_at(&chats[b].1)));
        let mut hashes: HashSet<String> = HashSet::new();
        for i in order {
            let hash = text(&chats[i].1, "hash").to_owned();
            if !hash.is_empty() && !hashes.insert(hash) {
                if let Value::Obj(m) = &mut chats[i].1 {
                    set(m, "hash", Value::text(""));
                }
            }
        }
        set(&mut self.saved, "chats", Value::Obj(chats));
        let probed = self.members("probed");
        let shared = |p: &Value| !text(p, "as").is_empty() && probed.iter().filter(|(_, q)| text(q, "as") == text(p, "as")).count() > 1;
        let left: Obj = probed.iter().filter(|(_, p)| !shared(p)).cloned().collect();
        set(&mut self.saved, "probed", Value::Obj(left));

        let (dir, repo) = self.target();
        let lay = Layout::new(&dir, repo);
        let names = own_files(&self.store, &lay.research);
        // Oldest first: the files no longer among the last results, then the results' files in their order.
        let recent: Vec<String> = list(&self.saved, "results").iter().map(|r| text(r, "file").rsplit('/').next().unwrap_or_default().to_owned()).collect();
        let mut older: Vec<&String> = names.iter().filter(|n| !recent.contains(n)).collect();
        older.sort_by_key(|n| name_order(n));
        let mut seen: HashSet<&String> = HashSet::new();
        let oldest_first: Vec<&String> = older.into_iter().chain(recent.iter()).filter(|n| seen.insert(n) && names.contains(n)).collect();
        let mut kept: Vec<HashSet<String>> = Vec::new();
        let mut dropped: Vec<String> = Vec::new();
        for n in oldest_first {
            let path = lay.research.join(n);
            let file = self.store.read(&path).unwrap_or_default();
            // Only the reader's own files: "# title", then its "Source: Gemini …" line.
            let Some(report) = body(&file, "Source: Gemini ").and_then(|r| r[r.find('\n')?..].strip_prefix("\n\n")) else { continue };
            let lines: HashSet<String> = report.split('\n').map(strip).filter(|l| l.encode_utf16().count() >= 20).map(|l| hash_text(&strip(&l))[..12].to_owned()).collect();
            let repeats = !lines.is_empty() && kept.iter().any(|k| lines.iter().filter(|h| k.contains(*h)).count() as f64 >= lines.len() as f64 * 0.9);
            if !repeats {
                kept.push(lines);
                continue;
            }
            self.store.remove(&path);
            dropped.push(lay.rel(n));
        }
        if !dropped.is_empty() {
            if let Some(log) = self.store.read(&lay.log) {
                let left: String = entries(&log).into_iter().filter(|p| !dropped.iter().any(|f| p.contains(&format!("Full text: {f}\n")))).collect();
                self.store.write(&lay.log, &left)?;
            }
            if let Some(work) = self.store.read(&lay.work_list) {
                let left: Vec<&str> = work.split('\n').filter(|l| !(l.contains("Gemini research") && dropped.iter().any(|f| l.ends_with(&format!(", {f})"))))).collect();
                self.store.write(&lay.work_list, &left.join("\n"))?;
            }
            let stay: Vec<Value> = list(&self.saved, "results").into_iter().filter(|r| !dropped.iter().any(|f| f == text(r, "file"))).collect();
            set(&mut self.saved, "results", Value::Arr(stay));
            let n = self.store.unrecord(&dropped);
            self.store.log(&format!("stale clean-up: {} duplicate result{} removed ({n} inbox items)", dropped.len(), plural(dropped.len())));
        }
        let mut fixes = list(&self.saved, "fixes");
        fixes.push(Value::text(STALE_FIX));
        set(&mut self.saved, "fixes", Value::Arr(fixes));
        self.save()
    }
}
