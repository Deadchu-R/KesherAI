//! The library store, ported from `packages/core/src/libraries.ts` (library only, nothing calls it yet): the catalog of
//! documentation libraries, which files of an archive are kept, and installing, listing and removing a library. The disk,
//! the download, unpacking, the knowledge bases, the engine finder and the clock are behind small traits.

use std::collections::HashMap;
use std::path::MAIN_SEPARATOR;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use grep_matcher::Matcher;
use kesher_base::js;

use crate::json::Value;
use crate::personas::indented;

const MAX_ARCHIVE: u64 = 400 * 1024 * 1024;
/// The `user-agent` of a download.
pub const USER_AGENT: &str = "KesherAI";
/// How long a download may take.
pub const TIMEOUT_MS: u64 = 30 * 60_000;

/// Where a library comes from.
#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    /// A GitHub repository at a branch or tag; `paths` are the folders kept.
    Github { repo: String, git_ref: String, paths: Vec<String> },
    /// A zip archive on the web; `paths` are the folders kept ("" = all).
    Zip { url: String, paths: Vec<String> },
    /// Folders already on this computer, found by [`Surroundings::unreal_headers`].
    Local,
}

/// A library in the store.
#[derive(Debug, Clone, PartialEq)]
pub struct CatalogEntry {
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub version: String,
    /// About how big the download is, in MB (0 = nothing to download).
    pub size_mb: u32,
    pub source: Source,
}

fn strings(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl CatalogEntry {
    fn members(&self) -> Vec<(&'static str, Value)> {
        vec![
            ("id", Value::text(&self.id)),
            ("name", Value::text(&self.name)),
            ("description", Value::text(&self.description)),
            ("category", Value::text(&self.category)),
            ("version", Value::text(&self.version)),
            ("sizeMb", Value::number(f64::from(self.size_mb))),
        ]
    }

    /// The entry as `JSON.stringify` writes it (a local source keeps only its kind).
    pub fn to_json(&self) -> Value {
        let source = match &self.source {
            Source::Github { repo, git_ref, paths } => {
                object(vec![("kind", Value::text("github")), ("repo", Value::text(repo)), ("ref", Value::text(git_ref)), ("paths", strings(paths))])
            }
            Source::Zip { url, paths } => object(vec![("kind", Value::text("zip")), ("url", Value::text(url)), ("paths", strings(paths))]),
            Source::Local => object(vec![("kind", Value::text("local"))]),
        };
        let mut members = self.members();
        members.push(("source", source));
        object(members)
    }
}

fn owned(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

fn github(repo: &str, git_ref: &str, paths: &[&str]) -> Source {
    Source::Github { repo: repo.into(), git_ref: git_ref.into(), paths: owned(paths) }
}

fn entry(id: &str, name: &str, description: &str, category: &str, version: &str, size_mb: u32, source: Source) -> CatalogEntry {
    CatalogEntry { id: id.into(), name: name.into(), description: description.into(), category: category.into(), version: version.into(), size_mb, source }
}

/// The built-in catalog. Sources are fixed versions, so a library is the same on every computer.
pub fn catalog() -> Vec<CatalogEntry> {
    vec![
        entry("unreal-api-local", "Unreal Engine C++ API (installed engine)", "The engine's own headers with their documentation comments (Engine, Core, GameFramework…), read from the Unreal you have installed. No download.", "engine", "installed", 0, Source::Local),
        entry("unity-cs-reference", "Unity C# reference source", "Unity's C# engine and editor source as published by Unity (UnityCsReference), for how the API really behaves.", "engine", "6000.3", 80, github("Unity-Technologies/UnityCsReference", "refs/heads/6000.3", &["Runtime", "Modules", "Editor/Mono"])),
        entry("godot-docs", "Godot documentation", "The full Godot manual and class reference (stable).", "engine", "stable", 140, github("godotengine/godot-docs", "refs/heads/stable", &["about", "getting_started", "tutorials", "classes"])),
        entry("python-docs", "Python 3.13 documentation", "The Python language and standard library documentation, as text.", "language", "3.13", 10, Source::Zip { url: "https://docs.python.org/3.13/archives/python-3.13-docs-text.zip".into(), paths: owned(&[""]) }),
        // The languages in common use (Roee, 2026-11-13). Each is the official or the most complete open documentation kept as text.
        entry("csharp-docs", "C# and .NET documentation", "Microsoft's C# guide and language reference, with the .NET fundamentals and standard library guides.", "language", "main", 350, github("dotnet/docs", "refs/heads/main", &["docs/csharp", "docs/standard", "docs/fundamentals"])),
        entry("cpp-docs", "C++ documentation", "Microsoft's C++ language reference and the C++ standard library reference.", "language", "main", 120, github("MicrosoftDocs/cpp-docs", "refs/heads/main", &["docs/cpp", "docs/standard-library"])),
        entry("c-docs", "C documentation", "Microsoft's C language reference and the C runtime library reference.", "language", "main", 120, github("MicrosoftDocs/cpp-docs", "refs/heads/main", &["docs/c-language", "docs/c-runtime-library"])),
        entry("java-source", "Java standard library (OpenJDK source)", "The java.* classes of OpenJDK with their documentation comments: lang, util, io, nio, net, time, math, text.", "language", "master", 250, github("openjdk/jdk", "refs/heads/master", &["src/java.base/share/classes/java"])),
        entry("javascript-mdn", "JavaScript (MDN)", "MDN's JavaScript guide and reference.", "language", "main", 150, github("mdn/content", "refs/heads/main", &["files/en-us/web/javascript"])),
        entry("html-css-mdn", "HTML and CSS (MDN)", "MDN's HTML and CSS guides and references.", "language", "main", 150, github("mdn/content", "refs/heads/main", &["files/en-us/web/html", "files/en-us/web/css"])),
        entry("nodejs-api", "Node.js API", "The Node.js API documentation.", "language", "main", 130, github("nodejs/node", "refs/heads/main", &["doc/api"])),
        entry("go-docs", "Go documentation", "go.dev: the language specification, Effective Go, the tutorials and the release notes.", "language", "master", 60, github("golang/website", "refs/heads/master", &["_content/doc", "_content/ref"])),
        entry("rust-book", "Rust: the book", "The Rust Programming Language book.", "language", "main", 10, github("rust-lang/book", "refs/heads/main", &["src"])),
        entry("rust-reference", "Rust reference", "The Rust language reference.", "language", "master", 5, github("rust-lang/reference", "refs/heads/master", &["src"])),
        entry("kotlin-docs", "Kotlin documentation", "The Kotlin language documentation.", "language", "master", 150, github("JetBrains/kotlin-web-site", "refs/heads/master", &["docs/topics"])),
        entry("swift-book", "Swift: the language book", "The Swift Programming Language (language guide and reference).", "language", "main", 10, github("swiftlang/swift-book", "refs/heads/main", &["TSPL.docc"])),
        entry("php-docs", "PHP manual", "The PHP manual's language reference and function reference (as its XML source).", "language", "master", 60, github("php/doc-en", "refs/heads/master", &["language", "reference"])),
        entry("ruby-docs", "Ruby documentation", "Ruby's own guides: syntax, the standard classes' guides, and the release notes.", "language", "master", 40, github("ruby/ruby", "refs/heads/master", &["doc"])),
        entry("dart-docs", "Dart documentation", "dart.dev: the language tour, the libraries and the tools.", "language", "main", 60, github("dart-lang/site-www", "refs/heads/main", &["src/content"])),
        entry("sql-postgres", "SQL (PostgreSQL manual)", "The PostgreSQL manual, with the SQL language and every command (as its SGML source).", "language", "master", 45, github("postgres/postgres", "refs/heads/master", &["doc/src/sgml"])),
        entry("react-docs", "React documentation", "react.dev: learn and API reference.", "web", "main", 40, github("reactjs/react.dev", "refs/heads/main", &["src/content"])),
        entry("typescript-handbook", "TypeScript handbook", "The TypeScript handbook and reference.", "language", "v2", 30, github("microsoft/TypeScript-Website", "refs/heads/v2", &["packages/documentation/copy/en"])),
    ]
}

/// GitHub's archive address for a repository at a ref ("refs/heads/x" or "refs/tags/v1").
pub fn github_zip_url(repo: &str, git_ref: &str) -> Result<String, String> {
    let is = |source: &str, s: &str| js::pattern(source, false).is_match(s.as_bytes()).unwrap_or(false);
    // `\w` is ASCII in JavaScript without the u flag, so the class is written out.
    if !is(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", repo) {
        return Err("A GitHub repository looks like owner/name.".into());
    }
    if !is(r"^refs/(heads|tags)/[A-Za-z0-9_./-]+$", git_ref) || git_ref.contains("..") {
        return Err("A ref looks like refs/heads/main or refs/tags/v1.0.".into());
    }
    Ok(format!("https://codeload.github.com/{repo}/zip/{git_ref}"))
}

/// Files kept from an archive: documentation and source text, no programs.
fn keep(name: &str) -> bool {
    let kept = r"(?i-u:\.(md|mdx|markdown|rst|rdoc|adoc|sgml|txt|html?|cs|h|hpp|cpp|c|java|py|gd|ts|js|json|ya?ml|ini|xml))$";
    js::pattern(kept, false).is_match(name.as_bytes()).unwrap_or(false)
}

fn under(rel: &str, wanted: &[&str]) -> bool {
    wanted.iter().any(|w| w.is_empty() || rel == *w || rel.strip_prefix(w).is_some_and(|rest| rest.starts_with('/')))
}

fn below_top(name: &str) -> &str {
    name.find('/').map_or(name, |at| &name[at + 1..])
}

/// Node's `path.normalize` of a relative or rooted path with `/` between its parts.
fn normalize(path: &str) -> String {
    let rooted = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|last| *last != "..") => {
                parts.pop();
            }
            ".." if rooted => {}
            _ => parts.push(part),
        }
    }
    let joined = parts.join("/");
    match (rooted, joined.is_empty()) {
        (true, _) => format!("/{joined}"),
        (false, true) => ".".into(),
        (false, false) => joined,
    }
}

/// The files of an archive to keep: under one of `paths` (relative to the archive's single top folder for GitHub
/// archives), text documentation only, and never outside the target folder. Gives each relative path, with the system's
/// separator, and its content.
pub fn pick_files(files: &[(String, Vec<u8>)], paths: &[String], strip_top: bool) -> Vec<(String, Vec<u8>)> {
    let slashed: Vec<String> = paths.iter().map(|p| p.replace('\\', "/")).collect();
    let wanted: Vec<&str> = slashed.iter().map(|p| p.trim_matches('/')).collect();
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    let mut at: HashMap<String, usize> = HashMap::new();
    for (name, data) in files {
        if name.ends_with('/') || !keep(name) {
            continue;
        }
        let all = name.replace('\\', "/");
        let rel = if strip_top { below_top(&all) } else { &all };
        if !under(rel, &wanted) {
            continue;
        }
        let clean = normalize(rel);
        let drive = clean.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) && clean.as_bytes().get(1) == Some(&b':');
        if clean.starts_with("..") || clean.starts_with('/') || drive || clean.split('/').any(|part| part == "..") {
            continue;
        }
        let clean = clean.replace('/', std::path::MAIN_SEPARATOR_STR);
        match at.get(&clean) {
            Some(&i) => out[i].1 = data.clone(),
            None => {
                at.insert(clean.clone(), out.len());
                out.push((clean, data.clone()));
            }
        }
    }
    out
}

/// What an entry of a folder is (a link is neither).
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Folder,
    File,
    Other,
}

/// The disk.
pub trait LibraryFiles: Sync {
    /// The file's text; `None` when it cannot be read.
    fn read(&self, path: &str) -> Option<String>;
    /// Makes the folder and those above it.
    fn make_dirs(&self, path: &str) -> Result<(), String>;
    /// The safe save of a text (a temporary file swapped in).
    fn write_safe(&self, path: &str, text: &str) -> Result<(), String>;
    /// Writes a file.
    fn write(&self, path: &str, data: &[u8]) -> Result<(), String>;
    /// Removes a folder with all in it, following no link; a missing one is no error.
    fn remove_all(&self, path: &str) -> Result<(), String>;
    /// Whether something is at the path.
    fn exists(&self, path: &str) -> bool;
    /// The folder's entries (name and kind); empty when it cannot be read.
    fn entries(&self, dir: &str) -> Vec<(String, Kind)>;
    /// The file's size; `None` when it cannot be asked.
    fn size(&self, path: &str) -> Option<u64>;
}

/// The answer to a download, its body not yet read.
pub struct Response<'a> {
    pub status: u16,
    /// The `content-length` header.
    pub content_length: Option<String>,
    pub body: Box<dyn FnOnce() -> Result<Vec<u8>, String> + 'a>,
}

/// The download and the unpacking.
pub trait Archives: Sync {
    fn fetch(&self, url: &str, user_agent: &str, timeout_ms: u64) -> Result<Response<'_>, String>;
    /// The entries of a zip whose names are `wanted`; the others are not unpacked.
    fn unzip(&self, zip: &[u8], wanted: &dyn Fn(&str) -> bool) -> Result<Vec<(String, Vec<u8>)>, String>;
}

/// A knowledge base to save.
#[derive(Debug, Clone, PartialEq)]
pub struct Base {
    /// The base to replace, when the library was installed before.
    pub id: Option<Value>,
    pub name: String,
    pub description: String,
    pub folders: Vec<String>,
}

/// Where each library becomes a searchable base.
pub trait Bases: Sync {
    /// Saves the base (it has no web addresses) and gives its id.
    fn save(&self, base: &Base) -> Result<String, String>;
    fn remove(&self, id: &str) -> Result<(), String>;
}

/// The engine finder and the clock.
pub trait Surroundings: Sync {
    /// An installed Unreal Engine's Source folders.
    fn unreal_headers(&self) -> Option<Vec<String>>;
    /// `new Date().toISOString()`.
    fn now_iso(&self) -> String;
}

/// What to install.
#[derive(Debug, Clone, PartialEq)]
pub enum Request {
    /// A library of the catalog.
    Id(String),
    /// A GitHub repository at a ref and folder.
    Custom { name: String, repo: String, git_ref: String, path: Option<String> },
}

fn custom_entry(name: &str, repo: &str, git_ref: &str, path: Option<&str>) -> CatalogEntry {
    let mut slug = String::new();
    let mut gap = false;
    for c in repo.chars() {
        if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
            slug.push(c.to_ascii_lowercase());
            gap = false;
        } else if !gap {
            slug.push('-');
            gap = true;
        }
    }
    let name = js::head(js::trim(name), 80);
    let version = git_ref.strip_prefix("refs/heads/").or_else(|| git_ref.strip_prefix("refs/tags/")).unwrap_or(git_ref);
    entry(
        js::head(&format!("custom-{slug}"), 80),
        if name.is_empty() { repo } else { name },
        &format!("{repo} ({git_ref})"),
        "custom",
        version,
        0,
        github(repo, git_ref, &[path.unwrap_or("")]),
    )
}

fn join(dir: &str, name: &str) -> String {
    format!("{dir}{MAIN_SEPARATOR}{name}")
}

fn parent(path: &str) -> &str {
    path.rfind(['/', MAIN_SEPARATOR]).map_or(".", |at| &path[..at])
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The records of `installed.json`, or what JavaScript says of a file that holds something else.
fn records(list: Value) -> Result<Vec<Value>, String> {
    match list {
        Value::Arr(items) if !items.contains(&Value::Null) => Ok(items),
        Value::Arr(_) => Err("Cannot read properties of null (reading 'id')".into()),
        Value::Null => Err("Cannot read properties of null (reading 'find')".into()),
        _ => Err("list.find is not a function".into()),
    }
}

fn has_id(record: &Value, id: &str) -> bool {
    record.get("id").and_then(Value::as_str) == Some(id)
}

/// The record of an installed library.
type Outcome = Result<Value, String>;

#[derive(Default)]
struct State {
    installing: HashMap<String, Arc<OnceLock<Outcome>>>,
    /// The last failed install of each library, shown on the page until it is tried again.
    errors: HashMap<String, String>,
}

/// The library store: install, list and remove.
pub struct Libraries<'a> {
    dir: String,
    files: &'a dyn LibraryFiles,
    archives: &'a dyn Archives,
    bases: &'a dyn Bases,
    surroundings: &'a dyn Surroundings,
    state: Mutex<State>,
}

impl<'a> Libraries<'a> {
    /// `dir` is `~/.kesher/libraries`, normalized.
    pub fn new(dir: &str, files: &'a dyn LibraryFiles, archives: &'a dyn Archives, bases: &'a dyn Bases, surroundings: &'a dyn Surroundings) -> Self {
        let dir = dir.trim_end_matches(['/', MAIN_SEPARATOR]).to_string();
        Libraries { dir, files, archives, bases, surroundings, state: Mutex::default() }
    }

    fn installed(&self) -> Value {
        self.files.read(&join(&self.dir, "installed.json")).and_then(|t| Value::parse(&t)).unwrap_or(Value::Arr(Vec::new()))
    }

    fn save_installed(&self, list: Vec<Value>) -> Result<(), String> {
        self.files.make_dirs(&self.dir)?;
        let mut text = String::new();
        indented(&Value::Arr(list), 0, &mut text);
        self.files.write_safe(&join(&self.dir, "installed.json"), &text)
    }

    /// The catalog with what is installed, and what is installing now.
    pub fn list(&self) -> Result<Value, String> {
        let installed = records(self.installed()).map_err(|e| e.replace("list.find", "inst.find"))?;
        let known = catalog();
        let state = lock(&self.state);
        let rows = known.iter().map(|e| {
            let mut members = e.members();
            members.push(("local", Value::Bool(e.source == Source::Local)));
            members.push(("installed", installed.iter().find(|i| has_id(i, &e.id)).cloned().unwrap_or(Value::Null)));
            members.push(("installing", Value::Bool(state.installing.contains_key(&e.id))));
            members.push(("error", state.errors.get(&e.id).map_or(Value::Null, Value::text)));
            object(members)
        });
        let rows = Value::Arr(rows.collect());
        let custom = installed.iter().filter(|i| !known.iter().any(|c| has_id(i, &c.id))).cloned().collect();
        Ok(object(vec![("catalog", rows), ("custom", Value::Arr(custom))]))
    }

    /// Installs a library of the catalog or a custom one: downloads once, unpacks the documentation, and adds it as a
    /// knowledge base. A second call while it runs waits for the first and gets its answer.
    pub fn install(&self, request: &Request) -> Result<Value, String> {
        let entry = match request {
            Request::Id(id) => catalog().into_iter().find(|c| c.id == *id).ok_or("No such library in the store.")?,
            Request::Custom { name, repo, git_ref, path } => custom_entry(name, repo, git_ref, path.as_deref()),
        };
        let job = {
            let mut state = lock(&self.state);
            match state.installing.get(&entry.id) {
                Some(job) => job.clone(),
                None => {
                    state.errors.remove(&entry.id);
                    state.installing.entry(entry.id.clone()).or_default().clone()
                }
            }
        };
        job.get_or_init(|| {
            let outcome = self.do_install(&entry);
            let mut state = lock(&self.state);
            if let Err(message) = &outcome {
                state.errors.insert(entry.id.clone(), message.clone());
            }
            state.installing.remove(&entry.id);
            outcome
        })
        .clone()
    }

    /// Downloads a library into its folder; gives the number of files and bytes written.
    fn download(&self, e: &CatalogEntry, folder: &str) -> Result<(u64, u64), String> {
        let (url, paths, top) = match &e.source {
            Source::Github { repo, git_ref, paths } => (github_zip_url(repo, git_ref)?, paths, true),
            Source::Zip { url, paths } => (url.clone(), paths, false),
            Source::Local => return Ok((0, 0)),
        };
        if !url.starts_with("https://") {
            return Err("Libraries are downloaded over https only.".into());
        }
        let res = self.archives.fetch(&url, USER_AGENT, TIMEOUT_MS)?;
        if !(200..300).contains(&res.status) {
            return Err(format!("The download failed: the server answered {}.", res.status));
        }
        let size: f64 = res.content_length.as_deref().map_or(0.0, |s| js::trim(s).parse().unwrap_or(0.0));
        if size > MAX_ARCHIVE as f64 {
            let mb = Value::number((size / 1_048_576.0 + 0.5).floor()).write();
            return Err(format!("The archive is {mb} MB, more than the {} MB limit.", MAX_ARCHIVE / 1_048_576));
        }
        let buf = (res.body)()?;
        if buf.len() as u64 > MAX_ARCHIVE {
            return Err("The archive is too big.".into());
        }
        // Only the wanted folders are unpacked: a big repository holds far more text than is kept.
        let wanted: Vec<&str> = paths.iter().map(|w| w.trim_matches('/')).collect();
        let in_wanted = |name: &str| keep(name) && under(if top { below_top(name) } else { name }, &wanted);
        let picked = pick_files(&self.archives.unzip(&buf, &in_wanted)?, paths, top);
        if picked.is_empty() {
            return Err("The archive had no documentation in the expected folders.".into());
        }
        self.files.remove_all(folder)?;
        let (mut files, mut bytes) = (0, 0);
        for (rel, data) in &picked {
            let target = join(folder, rel);
            self.files.make_dirs(parent(&target))?;
            self.files.write(&target, data)?;
            files += 1;
            bytes += data.len() as u64;
        }
        Ok((files, bytes))
    }

    /// Counts the documentation files under a folder (for a library read in place).
    fn count(&self, dir: &str, depth: u32, files: &mut u64, bytes: &mut u64) {
        for (name, kind) in self.files.entries(dir) {
            let path = join(dir, &name);
            if kind == Kind::Folder && depth < 12 {
                self.count(&path, depth + 1, files, bytes);
            } else if kind == Kind::File && keep(&name) {
                *files += 1;
                *bytes += self.files.size(&path).unwrap_or(0);
            }
        }
    }

    fn do_install(&self, e: &CatalogEntry) -> Outcome {
        let (folders, files, bytes) = if e.source == Source::Local {
            let found = self.surroundings.unreal_headers().filter(|f| !f.is_empty());
            let found = found.ok_or("No installed Unreal Engine was found on this computer.")?;
            let (mut files, mut bytes) = (0, 0);
            for folder in &found {
                self.count(folder, 0, &mut files, &mut bytes);
            }
            (found, files, bytes)
        } else {
            let folder = join(&self.dir, &e.id);
            let (files, bytes) = self.download(e, &folder)?;
            (vec![folder], files, bytes)
        };
        let mut list = records(self.installed())?;
        let old = list.iter().find(|i| has_id(i, &e.id));
        let base = self.bases.save(&Base {
            id: old.and_then(|o| o.get("baseId").cloned()),
            name: format!("Library: {}", e.name),
            description: format!("{} Version {}, on this computer (works offline).", e.description, e.version),
            folders: folders.clone(),
        })?;
        let lib = object(vec![
            ("id", Value::text(&e.id)),
            ("name", Value::text(&e.name)),
            ("version", Value::text(&e.version)),
            ("folders", strings(&folders)),
            ("files", Value::number(files as f64)),
            ("bytes", Value::number(bytes as f64)),
            ("baseId", Value::text(base)),
            ("installedAt", Value::text(self.surroundings.now_iso())),
        ]);
        list.retain(|i| !has_id(i, &e.id));
        list.push(lib.clone());
        self.save_installed(list)?;
        Ok(lib)
    }

    /// Removes a library: its knowledge base, and its files when KesherAI downloaded them (never an engine's own folder).
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let mut list = records(self.installed())?;
        let Some(lib) = list.iter().find(|i| has_id(i, id)) else { return Ok(()) };
        self.bases.remove(lib.get("baseId").and_then(Value::as_str).unwrap_or_default())?;
        if let Some(Value::Arr(folders)) = lib.get("folders") {
            let inside = join(&self.dir, "");
            for f in folders.iter().filter_map(Value::as_str) {
                // Stricter than the TypeScript: a `..` in a hand-edited record never takes the delete out of the folder.
                let climbs = f.split(['/', MAIN_SEPARATOR]).any(|part| part == "..");
                if f.starts_with(&inside) && !climbs && self.files.exists(f) {
                    self.files.remove_all(f)?;
                }
            }
        }
        list.retain(|i| !has_id(i, id));
        self.save_installed(list)
    }
}
