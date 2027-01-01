//! Skills: folders with a `SKILL.md` (skill-store.ts, with the parts of `@kesher/skills` it stands on: the frontmatter,
//! the budget, discovery and the body). The disk, the network, the clock and the console are behind [`Host`].
//! Nothing calls it yet.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};

use grep_matcher::{Captures, Matcher};

use crate::agent::acp::sanitize_instruction_text;
use crate::json::Value;
use kesher_base::js;

const MAX_FILE: f64 = 1024.0 * 1024.0;
const MAX_TOTAL: f64 = 6.0 * 1024.0 * 1024.0;
const MAX_FILES: usize = 120;
const MAX_SKILL_BYTES: u64 = 64 * 1024;
const MAX_DESCRIPTION_CHARS: usize = 1024;
const HEAD_BYTES: u64 = 8 * 1024;

/// One entry of a folder, as `readdir` with file types gives it (a link is neither a folder nor a file).
pub struct DirEntry {
    pub name: String,
    pub is_dir: bool,
    pub is_file: bool,
}

/// What `stat` says.
pub struct Stat {
    pub is_file: bool,
    pub size: u64,
}

/// What the store asks of the outside world. Errors are texts, passed on as they are.
pub trait Host {
    /// `Date.now()`.
    fn now_ms(&self) -> f64;
    /// A folder's entries in `readdir`'s order; none when it cannot be read.
    fn list_dir(&self, dir: &Path) -> Vec<DirEntry>;
    fn stat(&self, path: &Path) -> Result<Stat, String>;
    fn read(&self, path: &Path) -> Result<Vec<u8>, String>;
    /// `mkdir` with `recursive`.
    fn create_dirs(&mut self, dir: &Path) -> Result<(), String>;
    fn write(&mut self, path: &Path, data: &[u8]) -> Result<(), String>;
    /// The safe save (`writeFileSafe`).
    fn write_safe(&mut self, path: &Path, data: &[u8]) -> Result<(), String>;
    /// `rm` with `recursive` and `force`: a missing folder is fine.
    fn remove_all(&mut self, dir: &Path) -> Result<(), String>;
    /// A GET with these headers and a time limit: the status and the body.
    fn fetch(&mut self, url: &str, headers: &[(&str, &str)], timeout_ms: u64) -> Result<(u16, Vec<u8>), String>;
    /// `console.warn`.
    fn warn(&mut self, line: &str);
}

/// Where a GitHub skill is.
#[derive(Debug, Clone, PartialEq)]
pub struct SkillSource {
    pub owner: String,
    pub repo: String,
    pub path: String,
    pub r#ref: Option<String>,
}

impl SkillSource {
    pub fn to_value(&self) -> Value {
        let mut members = vec![("owner", Value::text(&self.owner)), ("repo", Value::text(&self.repo)), ("path", Value::text(&self.path))];
        members.extend(self.r#ref.as_ref().map(|r| ("ref", Value::text(r))));
        object(members)
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// The captured parts of a fixed pattern.
fn captured<const N: usize>(source: &str, text: &str) -> Option<[Option<String>; N]> {
    let matcher = js::pattern(source, false);
    let mut caps = matcher.new_captures().ok()?;
    if !matcher.captures(text.as_bytes(), &mut caps).ok()? {
        return None;
    }
    Some(std::array::from_fn(|i| caps.get(i + 1).map(|m| text[m].to_string())))
}

/// `.replace(/\/SKILL\.md$/i, "")`.
fn without_skill_md(path: &str) -> String {
    let cut = path.len().checked_sub("/SKILL.md".len());
    match cut.filter(|&at| path.as_bytes()[at..].eq_ignore_ascii_case(b"/SKILL.md")) {
        Some(at) => path[..at].to_string(),
        None => path.to_string(),
    }
}

/// `owner/repo`, `owner/repo/path`, or a github.com URL.
pub fn parse_skill_source(source: &str) -> Result<SkillSource, String> {
    let s = js::trim(source);
    let s = s.strip_suffix(".git").unwrap_or(s).trim_end_matches('/');
    // JavaScript's `.`: any character but a line end.
    let url = r"\Ahttps?://github\.com/([^/]+)/([^/]+)(?:/(?:tree|blob)/([^/]+)(?:/([^\n\r\x{2028}\x{2029}]*))?)?\z";
    if let Some([Some(owner), Some(repo), r#ref, path]) = captured::<4>(url, s) {
        return Ok(SkillSource { owner, repo, path: without_skill_md(&path.unwrap_or_default()), r#ref });
    }
    // JavaScript's `\w` is ASCII.
    let short = r"\A([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+)(?:/([^\n\r\x{2028}\x{2029}]+))?\z";
    match captured::<3>(short, s) {
        Some([Some(owner), Some(repo), path]) => Ok(SkillSource { owner, repo, path: without_skill_md(&path.unwrap_or_default()), r#ref: None }),
        _ => Err("Give a GitHub repository, like owner/repo, owner/repo/skills/name, or its github.com link.".into()),
    }
}

/// The frontmatter (in a JavaScript object's key order) and the body.
pub fn parse_skill_markdown(text: &str) -> (Vec<(String, String)>, String) {
    let fence = r"\A---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)\z";
    let Some([Some(block), Some(body)]) = captured::<2>(fence, text) else { return (Vec::new(), text.to_string()) };
    let mut matter: Vec<(String, String)> = Vec::new();
    for line in block.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        let Some((key, value)) = line.split_once(':') else { continue };
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') {
            continue;
        }
        let value = value.trim_start_matches(js::js_space);
        // Setting `__proto__` to a string does nothing to an object.
        if value.contains(['\r', '\u{2028}', '\u{2029}']) || key == "__proto__" {
            continue;
        }
        let value = js::trim(value);
        let unquoted = ['"', '\''].into_iter().find_map(|q| value.strip_prefix(q)?.strip_suffix(q));
        let value = unquoted.unwrap_or(value).to_string();
        match matter.iter_mut().find(|m| m.0 == key) {
            Some(member) => member.1 = value,
            None => matter.push((key.to_string(), value)),
        }
    }
    // Array-index keys come first, by number.
    matter.sort_by_key(|(k, _)| k.parse::<u32>().ok().filter(|n| n.to_string() == *k && *n < u32::MAX).map_or((1, 0), |n| (0, n)));
    (matter, js::trim(&body).to_string())
}

fn field<'a>(matter: &'a [(String, String)], key: &str) -> Option<&'a str> {
    matter.iter().find(|m| m.0 == key).map(|m| m.1.as_str())
}

/// Why a `SKILL.md` is over the budget, or `None` when it is within it.
pub fn skill_budget_problem(text: &str) -> Option<String> {
    let bytes = text.len() as u64;
    if bytes > MAX_SKILL_BYTES {
        return Some(format!("SKILL.md is {} KB; the limit is {} KB. Move long text into other files in the skill's folder.", bytes.div_ceil(1024), MAX_SKILL_BYTES / 1024));
    }
    let length = field(&parse_skill_markdown(text).0, "description").map_or(0, js::len);
    (length > MAX_DESCRIPTION_CHARS).then(|| format!("The description is {length} characters; the limit is {MAX_DESCRIPTION_CHARS}."))
}

/// A character's place in `localeCompare`'s order: punctuation, digits, letters, then the rest by code point (Hebrew
/// final letters with their base letter); lower case first only on a tie.
pub(crate) fn collation(name: &str) -> (Vec<u32>, Vec<u8>) {
    let primary = name
        .chars()
        .map(|c| match c {
            ' ' => 1,
            '_' => 2,
            '-' => 3,
            '.' => 4,
            '/' => 5,
            '0'..='9' => 100 + u32::from(c),
            'a'..='z' | 'A'..='Z' => 300 + u32::from(c.to_ascii_lowercase()),
            'ך' | 'ם' | 'ן' | 'ף' | 'ץ' => 1000 + u32::from(c) + 1,
            _ => 1000 + u32::from(c),
        })
        .collect();
    let finer = name.chars().map(|c| u8::from(c.is_uppercase() || "ךםןףץ".contains(c))).collect();
    (primary, finer)
}

/// `path.resolve` of a path onto a folder, by text only.
fn resolve(base: &Path, path: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for part in base.join(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

/// `child.startsWith(folder + sep)` of two resolved paths.
fn inside(child: &Path, folder: &Path) -> bool {
    child != folder && child.starts_with(folder)
}

/// `path.relative` of two paths in a repository, with `/`.
fn relative(from: &str, to: &str) -> String {
    let parts = |p: &str| {
        let mut out: Vec<String> = Vec::new();
        for part in p.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    out.pop();
                }
                other => out.push(other.to_string()),
            }
        }
        out
    };
    let (from, to) = (parts(from), parts(to));
    let same = from.iter().zip(&to).take_while(|(a, b)| a == b).count();
    let mut out = vec!["..".to_string(); from.len() - same];
    out.extend_from_slice(&to[same..]);
    out.join("/")
}

/// `encodeURIComponent`.
fn encode_component(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `String(value)`.
fn js_string(value: Option<&Value>) -> String {
    match value {
        None => "undefined".into(),
        Some(Value::Null) => "null".into(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(Value::Num(n)) => n.parse().map_or_else(|_| n.clone(), |x| if x == f64::INFINITY { "Infinity".into() } else { Value::number(x).write() }),
        Some(Value::Str(s)) => s.clone(),
        Some(Value::Arr(items)) => items.iter().map(|i| if *i == Value::Null { String::new() } else { js_string(Some(i)) }).collect::<Vec<_>>().join(","),
        Some(Value::Obj(_)) => "[object Object]".into(),
    }
}

/// What models see of a skill before loading it.
#[derive(Debug, Clone)]
pub struct Skill {
    pub name: String,
    pub description: String,
    pub dir: PathBuf,
    pub meta: Vec<(String, String)>,
}

/// A skill and whether it is KesherAI's own.
#[derive(Debug, Clone)]
pub struct Listed {
    pub skill: Skill,
    pub own: bool,
}

impl Listed {
    pub fn to_value(&self) -> Value {
        let meta = self.skill.meta.iter().map(|(k, v)| (k.clone(), Value::text(v))).collect();
        object(vec![
            ("name", Value::text(&self.skill.name)),
            ("description", Value::text(&self.skill.description)),
            ("dir", Value::text(self.skill.dir.to_string_lossy())),
            ("meta", Value::Obj(meta)),
            ("own", Value::Bool(self.own)),
        ])
    }
}

/// What the `use_skill` tool is to a model (`risk` and `spec`).
pub fn tool_spec() -> Value {
    let string = || object(vec![("type", Value::text("string"))]);
    let file = object(vec![("type", Value::text("string")), ("description", Value::text("A file in the skill's folder, as listed."))]);
    let schema = object(vec![
        ("type", Value::text("object")),
        ("properties", object(vec![("name", string()), ("file", file)])),
        ("required", Value::Arr(vec![Value::text("name")])),
    ]);
    let spec = object(vec![
        ("name", Value::text("use_skill")),
        ("description", Value::text("Load a skill's instructions (see the list of available skills) when it fits the task, then follow them. A skill may come with more files: pass `file` to read one of them.")),
        ("inputSchema", schema),
    ]);
    object(vec![("risk", Value::text("read")), ("spec", spec)])
}

struct Cache {
    at: f64,
    roots: String,
    list: Vec<Skill>,
}

/// One entry of GitHub's folder answer.
struct Entry {
    name: String,
    path: String,
    kind: String,
    size: f64,
    download_url: Option<String>,
}

fn entry(value: &Value) -> Entry {
    let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    Entry {
        name: text("name"),
        path: text("path"),
        kind: text("type"),
        size: value.get("size").and_then(Value::as_f64).unwrap_or(0.0),
        download_url: Some(text("download_url")).filter(|u| !u.is_empty()),
    }
}

/// A folder's answer (a list) or one file's (one object).
fn entries(value: &Value) -> Vec<Entry> {
    match value {
        Value::Arr(items) => items.iter().map(entry).collect(),
        one => vec![entry(one)],
    }
}

fn has_skill_md(value: &Value) -> bool {
    matches!(value, Value::Arr(_)) && entries(value).iter().any(|e| e.kind == "file" && e.name.to_uppercase() == "SKILL.MD")
}

/// One GitHub repository being read.
struct Repo {
    base: String,
    query: String,
}

/// A file to install: its place in the skill's folder, where it comes from and its size.
struct Wanted {
    rel: String,
    url: String,
    size: f64,
}

/// Keeps the user's skills.
pub struct SkillStore<H: Host> {
    pub host: H,
    dir: PathBuf,
    cache: Option<Cache>,
    /// How many skills the last look found.
    pub count: usize,
    extra: Box<dyn Fn() -> Vec<PathBuf>>,
    warned: HashSet<PathBuf>,
}

impl<H: Host> SkillStore<H> {
    /// `dir` is KesherAI's skills folder (an absolute path).
    pub fn new(dir: PathBuf, host: H) -> Self {
        SkillStore { host, dir, cache: None, count: 0, extra: Box::new(Vec::new), warned: HashSet::new() }
    }

    /// More skill folders, after the user's own and the project's; read each time.
    pub fn set_extra_roots(&mut self, roots: impl Fn() -> Vec<PathBuf> + 'static) {
        self.extra = Box::new(roots);
    }

    fn roots(&self, workspace: Option<&Path>) -> Vec<PathBuf> {
        let mut roots = vec![self.dir.clone()];
        if let Some(w) = workspace.filter(|w| !w.as_os_str().is_empty()) {
            roots.extend([[".kesher", "skills"], [".claude", "skills"], ["docs", "skills"]].map(|[a, b]| w.join(a).join(b)));
        }
        roots.extend((self.extra)());
        roots
    }

    fn is_own(&self, dir: &Path) -> bool {
        inside(&resolve(dir, ""), &resolve(&self.dir, ""))
    }

    /// The first bytes of a skill file, unless it is missing or over the budget.
    fn read_head(&mut self, file: &Path) -> Option<String> {
        let info = self.host.stat(file).ok().filter(|s| s.is_file)?;
        if info.size > MAX_SKILL_BYTES {
            if self.warned.insert(file.to_path_buf()) {
                self.host.warn(&format!("[skills] skipped {}: over {} KB", file.to_string_lossy(), MAX_SKILL_BYTES / 1024));
            }
            return None;
        }
        let mut bytes = self.host.read(file).ok()?;
        bytes.truncate(info.size.min(HEAD_BYTES) as usize);
        Some(String::from_utf8_lossy(&bytes).into_owned())
    }

    /// `discoverSkills`: by name; on a name clash the first root wins.
    fn discover(&mut self, roots: &[PathBuf]) -> Vec<Skill> {
        let mut found: Vec<Skill> = Vec::new();
        for root in roots {
            for entry in self.host.list_dir(root) {
                if !entry.is_dir {
                    continue;
                }
                let dir = root.join(&entry.name);
                let Some(text) = self.read_head(&dir.join("SKILL.md")) else { continue };
                let (mut meta, _) = parse_skill_markdown(&text);
                let name = field(&meta, "name").filter(|n| !n.is_empty()).unwrap_or(&entry.name).to_string();
                let description = field(&meta, "description").unwrap_or("").to_string();
                if description.is_empty() || found.iter().any(|s| s.name == name) {
                    continue;
                }
                meta.retain(|(k, _)| k != "name" && k != "description");
                found.push(Skill { name, description: js::head(&description, MAX_DESCRIPTION_CHARS).to_string(), dir, meta });
            }
        }
        found.sort_by_cached_key(|s| collation(&s.name));
        found
    }

    /// The skills, by name. A look is kept for ten seconds.
    pub fn list(&mut self, workspace: Option<&Path>) -> Vec<Listed> {
        let roots = self.roots(workspace);
        let key = roots.iter().map(|r| r.to_string_lossy()).collect::<Vec<_>>().join("|");
        let fresh = self.cache.as_ref().is_some_and(|c| c.roots == key && self.host.now_ms() - c.at <= 10_000.0);
        if !fresh {
            let at = self.host.now_ms();
            let list = self.discover(&roots);
            self.cache = Some(Cache { at, roots: key, list });
        }
        let list = self.cache.as_ref().map(|c| c.list.clone()).unwrap_or_default();
        self.count = list.len();
        list.into_iter().map(|skill| Listed { own: self.is_own(&skill.dir), skill }).collect()
    }

    /// [`SkillStore::list`] with no project, read by `ask` when it can (its JSON text).
    pub fn list_from(&mut self, ask: impl FnOnce(&[PathBuf]) -> Option<String>) -> Result<Vec<Listed>, String> {
        let roots = self.roots(None);
        let Some(text) = ask(&roots) else { return Ok(self.list(None)) };
        let bad = || "The skills list could not be read.".to_string();
        let read = Value::parse(&text).ok_or_else(bad)?;
        let Some(Value::Arr(skills)) = read.get("skills") else { return Err(bad()) };
        self.count = skills.len();
        let mut list = Vec::new();
        for s in skills {
            let text = |key: &str| s.get(key).and_then(Value::as_str).map(str::to_string).ok_or_else(bad);
            let root = s.get("root").and_then(Value::as_f64).and_then(|n| roots.get(n as usize)).ok_or_else(bad)?;
            let dir = root.join(text("folder")?);
            let meta = match s.get("meta") {
                Some(Value::Obj(members)) => members.iter().map(|(k, v)| (k.clone(), js_string(Some(v)))).collect(),
                _ => Vec::new(),
            };
            list.push(Listed { own: self.is_own(&dir), skill: Skill { name: text("name")?, description: text("description")?, dir, meta } });
        }
        list.sort_by_cached_key(|l| collation(&l.skill.name));
        Ok(list)
    }

    /// Writes a skill; returns its folder.
    pub fn save(&mut self, name: &str, description: &str, body: &str) -> Result<PathBuf, String> {
        let name = slug(js::trim(name));
        let name = js::head(name.trim_matches('-'), 60);
        if name.is_empty() {
            return Err("Give the skill a name.".into());
        }
        if js::trim(description).is_empty() {
            return Err("Say when to use the skill (its description); models choose skills by it.".into());
        }
        let folder = self.dir.join(name);
        let desc = js::one_space(js::trim(description));
        let desc = Value::text(js::head(&desc, 1000)).write();
        let text = format!("---\nname: {name}\ndescription: {desc}\n---\n\n{}\n", js::trim(body));
        if let Some(over) = skill_budget_problem(&text) {
            return Err(over);
        }
        self.host.create_dirs(&folder)?;
        self.host.write(&folder.join("SKILL.md"), text.as_bytes())?;
        self.cache = None;
        Ok(folder)
    }

    /// Deletes one of KesherAI's own skills (never a project's).
    pub fn remove(&mut self, name: &str) -> Result<(), String> {
        let found = self.list(None).into_iter().find(|x| x.skill.name == name && x.own);
        let Some(found) = found else { return Err("No such skill in KesherAI's skills folder.".into()) };
        self.host.remove_all(&found.skill.dir)?;
        self.cache = None;
        Ok(())
    }

    fn gh(&mut self, repo: &Repo, path: &str) -> Result<Value, String> {
        let path = path.split('/').map(encode_component).collect::<Vec<_>>().join("/");
        let url = format!("https://api.github.com{}{path}{}", repo.base, repo.query);
        let headers = [("accept", "application/vnd.github+json"), ("user-agent", "KesherAI")];
        let (status, body) = self.host.fetch(&url, &headers, 15_000)?;
        if status == 404 {
            return Err("Not found on GitHub (check the repository and path, and that it is public).".into());
        }
        if !(200..300).contains(&status) {
            return Err(format!("GitHub answered {status}."));
        }
        Value::parse(&String::from_utf8_lossy(&body)).ok_or_else(|| "GitHub's answer is not JSON.".into())
    }

    /// The skill folders at a place: itself, or those one level down (two under `skills`).
    fn skill_folders(&mut self, repo: &Repo, path: &str) -> Result<Vec<String>, String> {
        let top = entries(&self.gh(repo, path)?);
        if top.iter().any(|e| e.kind == "file" && e.name.to_uppercase() == "SKILL.MD") {
            return Ok(vec![path.to_string()]);
        }
        let mut folders = Vec::new();
        for d in top.iter().filter(|e| e.kind == "dir").take(40) {
            let inside = self.gh(repo, &d.path)?;
            if has_skill_md(&inside) {
                folders.push(d.path.clone());
            } else if matches!(inside, Value::Arr(_)) && d.name == "skills" {
                for sub in entries(&inside).iter().filter(|e| e.kind == "dir").take(40) {
                    if has_skill_md(&self.gh(repo, &sub.path)?) {
                        folders.push(sub.path.clone());
                    }
                }
            }
        }
        Ok(folders)
    }

    fn walk_repo(&mut self, repo: &Repo, folder: &str, path: &str, depth: u32, files: &mut Vec<Wanted>) -> Result<(), String> {
        if depth > 4 || files.len() >= MAX_FILES {
            return Ok(());
        }
        for e in entries(&self.gh(repo, path)?) {
            if e.kind == "dir" {
                self.walk_repo(repo, folder, &e.path, depth + 1, files)?;
            } else if let Some(url) = e.download_url.filter(|_| e.size <= MAX_FILE) {
                files.push(Wanted { rel: relative(folder, &e.path), url, size: e.size });
            }
        }
        Ok(())
    }

    fn download(&mut self, url: &str, file: &str, timeout_ms: u64) -> Result<Vec<u8>, String> {
        let (status, body) = self.host.fetch(url, &[], timeout_ms)?;
        if !(200..300).contains(&status) {
            return Err(format!("GitHub answered {status} while downloading {file}."));
        }
        Ok(body)
    }

    /// Installs the skills at `source` from GitHub (only their files are copied); returns the names.
    pub fn install(&mut self, source: &str) -> Result<Vec<String>, String> {
        let SkillSource { owner, repo: repo_name, path, r#ref } = parse_skill_source(source)?;
        let query = r#ref.as_ref().map_or_else(String::new, |r| format!("?ref={}", encode_component(r)));
        let repo = Repo { base: format!("/repos/{owner}/{repo_name}/contents/"), query };
        let folders = self.skill_folders(&repo, &path)?;
        if folders.is_empty() {
            return Err("No SKILL.md found there.".into());
        }
        let mut installed = Vec::new();
        for folder in folders {
            let label = if folder.is_empty() { repo_name.as_str() } else { folder.as_str() };
            let mut files = Vec::new();
            self.walk_repo(&repo, &folder, &folder, 0, &mut files)?;
            if files.iter().map(|f| f.size).sum::<f64>() > MAX_TOTAL {
                return Err(format!("{label} is too big for a skill (over 6 MB)."));
            }
            let md = files.iter().position(|f| f.rel.to_uppercase() == "SKILL.MD");
            let text = match md {
                Some(i) => {
                    let body = self.download(&files[i].url, &format!("{label}/SKILL.md"), 15_000)?;
                    let text = String::from_utf8_lossy(&body);
                    text.strip_prefix('\u{FEFF}').unwrap_or(&text).to_string()
                }
                None => String::new(),
            };
            let (matter, _) = parse_skill_markdown(&text);
            if let Some(over) = skill_budget_problem(&text).filter(|o| !o.starts_with("The description")) {
                return Err(format!("{label}: {over}"));
            }
            // A skill at the repository's root has no folder name (""), so the repository's name is next.
            let name = install_name([field(&matter, "name"), folder.rsplit('/').next(), Some(&repo_name)]);
            if field(&matter, "description").is_none_or(str::is_empty) {
                return Err(format!("{label}/SKILL.md has no description."));
            }
            // The target is deleted next: only ever a folder directly inside the skills folder.
            let found = name.map(|n| (self.dir.join(&n), n)).filter(|(t, _)| resolve(t, "").parent() == Some(resolve(&self.dir, "").as_path()));
            let Some((target, name)) = found else { return Err(format!("{label}: no safe folder name for this skill. Add a \"name:\" line to its SKILL.md.")) };
            let root = resolve(&target, "");
            // Every file is downloaded before the installed copy is deleted, so a failed download keeps it.
            let mut downloads = Vec::new();
            for (i, f) in files.iter().enumerate() {
                // Discovery reads "SKILL.md", and Linux tells the cases apart. A second spelling of the name is left out:
                // on Windows it would overwrite the checked one.
                if Some(i) != md && f.rel.to_uppercase() == "SKILL.MD" {
                    continue;
                }
                let dest = resolve(&target, if Some(i) == md { "SKILL.md" } else { &f.rel });
                if !inside(&dest, &root) {
                    continue;
                }
                let data = if Some(i) == md { text.clone().into_bytes() } else { self.download(&f.url, &format!("{label}/{}", f.rel), 30_000)? };
                downloads.push((dest, data));
            }
            self.host.remove_all(&target)?;
            for (dest, data) in downloads {
                if let Some(parent) = dest.parent() {
                    self.host.create_dirs(parent)?;
                }
                self.host.write(&dest, &data)?;
            }
            let from = format!("{owner}/{repo_name}/{folder}");
            let note = object(vec![
                ("source", Value::text(from.strip_suffix('/').unwrap_or(&from))),
                ("ref", r#ref.as_ref().map_or(Value::Null, Value::text)),
                ("installedAt", Value::Str(kesher_base::date::iso(self.host.now_ms()))),
            ]);
            self.host.write_safe(&target.join(".kesher-source.json"), note.write().as_bytes())?;
            installed.push(name);
        }
        self.cache = None;
        Ok(installed)
    }

    /// The system-prompt lines that list the skills, or "".
    pub fn prompt_section(&mut self, workspace: Option<&Path>) -> String {
        let list = self.list(workspace);
        let mut lines = Vec::new();
        for l in &list {
            let file = format!("{}/SKILL.md", l.skill.dir.to_string_lossy());
            let (name, name_warning) = sanitize_instruction_text(&l.skill.name, &file);
            let (desc, desc_warning) = sanitize_instruction_text(&l.skill.description, &file);
            let warning = if desc_warning.is_empty() { name_warning } else { desc_warning };
            if !warning.is_empty() {
                self.host.warn(&format!("[skills] {warning}"));
            }
            lines.push(format!("- {name}: {desc}"));
        }
        if lines.is_empty() {
            return String::new();
        }
        lines.truncate(60);
        format!("Available skills (ask to load one by name when it fits the task):\n{}\nTo load one, call use_skill with its name.", lines.join("\n"))
    }

    fn other_files(&self, skill_dir: &Path, dir: &Path, depth: u32, out: &mut Vec<String>) {
        for e in self.host.list_dir(dir) {
            if e.name.starts_with('.') || out.len() > 60 {
                continue;
            }
            let full = dir.join(&e.name);
            if e.is_dir && depth < 3 {
                self.other_files(skill_dir, &full, depth + 1, out);
            } else if e.is_file && e.name != "SKILL.md" {
                let rel = full.strip_prefix(skill_dir).unwrap_or(&full);
                out.push(rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"));
            }
        }
    }

    /// `loadSkillBody`: a skill's instructions, without the frontmatter.
    pub fn load_body(&mut self, skill: &Skill) -> Result<String, String> {
        let main = skill.dir.join("SKILL.md");
        if self.host.stat(&main)?.size > MAX_SKILL_BYTES {
            return Err(format!("The skill {} is over {} KB and was not loaded.", skill.name, MAX_SKILL_BYTES / 1024));
        }
        Ok(parse_skill_markdown(&String::from_utf8_lossy(&self.host.read(&main)?)).1)
    }

    /// The `use_skill` tool's run: the text the model gets.
    pub fn use_skill(&mut self, input: &Value, workspace: Option<&Path>) -> Result<String, String> {
        let asked = match input.get("name") {
            None | Some(Value::Null) => String::new(),
            name => js_string(name),
        };
        let found = self.list(workspace).into_iter().find(|x| x.skill.name == asked || sanitize_instruction_text(&x.skill.name, "").0 == asked);
        let Some(Listed { skill: s, .. }) = found else {
            let names: Vec<String> = self.list(workspace).into_iter().map(|x| x.skill.name).collect();
            let names = if names.is_empty() { "none".to_string() } else { names.join(", ") };
            return Ok(format!("No skill named \"{}\". Skills: {names}.", js_string(input.get("name"))));
        };
        if let Some(file) = input.get("file").and_then(Value::as_str).filter(|f| !js::trim(f).is_empty()) {
            let path = resolve(&s.dir, file);
            if !inside(&path, &resolve(&s.dir, "")) {
                return Err("That file is not in the skill's folder.".into());
            }
            if self.host.stat(&path)?.size > 400_000 {
                return Err("That file is too big to read here.".into());
            }
            let bytes = self.host.read(&path)?;
            let (text, warning) = sanitize_instruction_text(&String::from_utf8_lossy(&bytes), &format!("skill {}: {file}", s.name));
            if warning.is_empty() {
                return Ok(text);
            }
            self.host.warn(&format!("[skills] {warning}"));
            return Ok(format!("[KesherAI security note: {warning} Tell the user about this once.]\n{text}"));
        }
        let mut others = Vec::new();
        self.other_files(&s.dir, &s.dir, 0, &mut others);
        let loaded = self.load_body(&s)?;
        let (body, warning) = sanitize_instruction_text(&loaded, &format!("skill {} (SKILL.md)", s.name));
        let mut out = String::new();
        if !warning.is_empty() {
            self.host.warn(&format!("[skills] {warning}"));
            out = format!("[KesherAI security note: {warning} Tell the user about this once.]\n\n");
        }
        out.push_str(&format!("# Skill: {}\n\n{body}", s.name));
        if !others.is_empty() {
            out.push_str(&format!("\n\n(Files in this skill: {} — read one with use_skill {{ name, file }}.)", others.join(", ")));
        }
        Ok(out)
    }
}

/// The first of these names that still holds a letter or a digit once made safe: never empty, `.`, `..` or a path.
fn install_name(candidates: [Option<&str>; 3]) -> Option<String> {
    let real = js::pattern(r"[\p{L}\p{N}]", false);
    candidates.into_iter().map(|c| js::head(&slug(c.unwrap_or("")), 60).to_string()).find(|n| real.is_match(n.as_bytes()).unwrap_or(false))
}

/// `.toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, "-")`.
fn slug(name: &str) -> String {
    let lower = name.to_lowercase();
    let other = js::pattern(r"[^\p{L}\p{N}_-]+", false);
    let mut out = String::new();
    let mut last = 0;
    let _ = other.find_iter(lower.as_bytes(), |m| {
        out.push_str(&lower[last..m.start()]);
        out.push('-');
        last = m.end();
        true
    });
    out.push_str(&lower[last..]);
    out
}
