//! Code intelligence (code-intel.ts): the symbols of source files, `code_map`, `find_symbol`, `find_assets`, the
//! checker of a project and its error lines. Not here: the TypeScript's cache between calls and running the checker.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::scan::{is_word, Cur};
use crate::agent_files::{display_path, name_order};
use crate::protocol::{error_body, json_string, Request};

const IGNORED: &str = ".git node_modules dist build out .next .venv venv __pycache__ .cache target Library Temp Binaries Intermediate DerivedDataCache Saved Logs obj Obj Build Builds UserSettings Packages .vs";

fn ignored(name: &str) -> bool {
    IGNORED.split(' ').any(|n| n == name)
}

fn extension(name: &str) -> String {
    Path::new(name).extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default()
}

fn language(ext: &str) -> Option<&'static str> {
    Some(match ext {
        ".cs" => "cs",
        ".ts" | ".tsx" | ".js" | ".jsx" | ".mjs" => "ts",
        ".c" | ".cc" | ".cpp" | ".h" | ".hpp" => "cpp",
        ".py" => "py",
        ".go" => "go",
        ".rs" => "rs",
        ".java" | ".kt" => "java",
        ".gd" => "gd",
        ".verse" => "verse",
        _ => return None,
    })
}

type Found<'a> = Option<(&'a str, &'a str)>;

/// One of `keywords`, `\s+` and a name.
fn declared<'a>(mut c: Cur<'a>, keywords: &[&'static str]) -> Found<'a> {
    let kind = keywords.iter().find(|k| c.keyword(k))?;
    Some((kind, c.word()?))
}

/// `(modifiers|\s)*` then a declaration.
fn modified<'a>(mut c: Cur<'a>, modifiers: &[&str], keywords: &[&'static str]) -> Found<'a> {
    loop {
        c.space();
        if let Some(found) = declared(c, keywords) {
            return Some(found);
        }
        if !modifiers.iter().any(|m| c.lit(m)) {
            return None;
        }
    }
}

/// The head before the first `(` when it is all type characters.
fn head_of<'a>(rest: &'a str, extra: &str) -> Option<&'a str> {
    let (head, _) = rest.split_once('(')?;
    head.chars().all(|c| is_word(c) || super::js::js_space(c) || extra.contains(c)).then(|| head.trim_end_matches(super::js::js_space))
}

/// `access\s+…type\s+name\s*(`.
fn method<'a>(mut c: Cur<'a>, access: &[&str]) -> Option<&'a str> {
    c.space();
    access.iter().find(|a| c.keyword(a))?;
    let head = head_of(c.rest, "<>[],")?;
    let start = head.rfind(|c: char| !is_word(c)).map_or(0, |i| i + 1);
    let (before, name) = head.split_at(start);
    (before.ends_with(super::js::js_space) && !trimmed(before).is_empty() && !name.is_empty()).then_some(name)
}

fn trimmed(text: &str) -> &str {
    text.trim_matches(super::js::js_space)
}

fn ts_method(mut c: Cur<'_>) -> Option<&str> {
    loop {
        c.space();
        let mut next = c;
        if !["public", "private", "protected", "static", "async"].iter().any(|m| next.lit(m)) {
            break;
        }
        let mut after = next;
        after.space();
        if !after.rest.starts_with(is_word) {
            break;
        }
        c = next;
    }
    let name = c.word()?;
    c.space();
    if !c.lit("(") {
        return None;
    }
    c.until(')')?;
    c.space();
    (c.lit(":") || c.lit("{")).then_some(name)
}

fn cpp_function(mut c: Cur<'_>) -> Option<&str> {
    c.space();
    loop {
        if ["virtual", "static", "inline"].iter().any(|m| c.keyword(m)) {
            continue;
        }
        let mut at = c;
        if at.lit("UFUNCTION(") && at.until(')').is_some() {
            at.space();
            c = at;
            continue;
        }
        break;
    }
    let head = head_of(c.rest, ":<>*&")?;
    let start = head.rfind(super::js::js_space).map(|i| i + head[i..].chars().next().map_or(1, char::len_utf8))?;
    let (before, mut name) = head.split_at(start);
    name = name.strip_prefix(['*', '&']).unwrap_or(name);
    let plain = |w: &str| !w.is_empty() && w.chars().all(is_word);
    let named = name.split_once("::").map_or_else(|| plain(name), |(a, b)| plain(a) && plain(b));
    if !named || trimmed(before).is_empty() {
        return None;
    }
    // After `(`: `[^;]*\)\s*(const)?\s*(override)?\s*{?\s*$`.
    let (_, args) = c.rest.split_once('(')?;
    let mut tail = args.trim_end_matches(super::js::js_space);
    for word in ["{", "override", "const"] {
        tail = tail.strip_suffix(word).unwrap_or(tail).trim_end_matches(super::js::js_space);
    }
    (tail.ends_with(')') && !tail.contains(';')).then_some(name)
}

/// `(?:<\w+>)*`.
fn specifiers(c: &mut Cur) {
    loop {
        let mut at = *c;
        if at.lit("<") && at.word().is_some() && at.lit(">") {
            *c = at;
        } else {
            return;
        }
    }
}

fn verse<'a>(mut c: Cur<'a>) -> Option<(&'static str, &'a str)> {
    c.space();
    let name = c.word()?;
    specifiers(&mut c);
    c.space();
    let mut kind = c;
    if kind.lit(":=") {
        kind.space();
        let word = kind.word()?;
        return ["class", "struct", "interface", "enum", "module"].iter().find(|k| **k == word).map(|k| (*k, name));
    }
    if !c.lit("(") || c.until(')').is_none() {
        return None;
    }
    c.space();
    specifiers(&mut c);
    c.space();
    if !c.lit(":") {
        return None;
    }
    c.space();
    let type_end = c.rest.find(|ch: char| !(is_word(ch) || "[]?".contains(ch))).unwrap_or(c.rest.len());
    c.rest = &c.rest[type_end..];
    c.space();
    (type_end > 0 && c.lit("=")).then_some(("", name))
}

/// The kind and name a line declares (kind empty for a function found by its shape).
fn declaration<'a>(line: &'a str, lang: &str) -> Option<(&'static str, &'a str)> {
    let c = Cur::new(line);
    let mut start = c;
    start.space();
    let as_kind = |found: (&'a str, &'a str), list: &[&'static str]| list.iter().find(|k| **k == found.0).map(|k| (*k, found.1));
    let kinds = |list: &[&'static str], mods: &[&str]| modified(c, mods, list).and_then(|f| as_kind(f, list));
    let plain = |list: &[&'static str]| declared(start, list).and_then(|f| as_kind(f, list));
    match lang {
        "cs" => kinds(&["class", "struct", "interface", "enum", "record"], &["public", "private", "protected", "internal", "static", "sealed", "abstract", "partial"])
            .or_else(|| method(c, &["public", "private", "protected", "internal"]).map(|n| ("", n))),
        "java" => kinds(&["class", "interface", "enum", "record"], &["public", "private", "protected", "static", "final", "abstract"])
            .or_else(|| method(c, &["public", "private", "protected"]).map(|n| ("", n))),
        "ts" => {
            let mut at = start;
            let exported = at.keyword("export").then(|| {
                at.keyword("default");
                at.keyword("abstract");
                let list = ["class", "interface", "type", "enum", "function", "const"];
                declared(at, &list).and_then(|f| as_kind(f, &list))
            });
            let mut function = start;
            function.keyword("async");
            exported
                .flatten()
                .or_else(|| declared(function, &["function"]).map(|f| ("", f.1)))
                .or_else(|| ts_method(c).map(|n| ("", n)))
        }
        "cpp" => {
            let mut at = start;
            let keyword = ["class", "struct", "enum", "namespace"].iter().find(|k| at.keyword(k));
            keyword
                .and_then(|k| {
                    let kind: &'static str = if *k == "enum" && at.keyword("class") { "enum class" } else { k };
                    let mut api = at;
                    if api.word().is_some_and(|w| w.len() > 4 && w.ends_with("_API") && w.chars().all(|c| c.is_ascii_uppercase() || c == '_')) && api.space() {
                        at = api;
                    }
                    Some((kind, at.word()?))
                })
                .or_else(|| cpp_function(c).map(|n| ("", n)))
        }
        "py" => plain(&["class", "def", "async def"]),
        "go" => {
            let mut at = start;
            let kind = ["func", "type"].iter().find(|k| at.keyword(k))?;
            let mut receiver = at;
            if receiver.lit("(") && receiver.until(')').is_some() {
                receiver.space();
                at = receiver;
            }
            Some((kind, at.word()?))
        }
        "rs" => {
            let mut at = start;
            at.keyword("pub");
            let list = ["fn", "struct", "enum", "trait", "impl", "mod"];
            declared(at, &list).and_then(|f| as_kind(f, &list))
        }
        "gd" => plain(&["class_name", "func", "signal"]),
        _ => verse(c),
    }
}

/// The declared names of a file and their lines, at most `max`.
pub fn symbols_with_lines(text: &str, ext: &str, max: usize) -> Vec<(String, usize)> {
    const NOT_NAMES: &str = "if for while switch catch return new else using lock foreach sizeof typeof nameof base this super function";
    let mut out: Vec<(String, usize)> = Vec::new();
    let Some(lang) = language(&ext.to_lowercase()) else { return out };
    for (i, line) in text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).enumerate() {
        if out.len() >= max {
            break;
        }
        let start = line.trim_start_matches(super::js::js_space);
        if super::js::len(line) > 300 || ["//", "#", "*", "/*"].iter().any(|p| start.starts_with(p)) {
            continue;
        }
        let Some((kind, name)) = declaration(line, lang) else { continue };
        if NOT_NAMES.split(' ').any(|n| n == name) {
            continue;
        }
        let symbol = if kind.is_empty() || ["def", "func", "fn", "function"].contains(&kind) { format!("{name}()") } else { format!("{kind} {name}") };
        if !out.iter().any(|s| s.0 == symbol) {
            out.push((symbol, i + 1));
        }
    }
    out
}

pub(crate) fn bare(symbol: &str) -> &str {
    let s = symbol.strip_suffix("()").unwrap_or(symbol);
    let last = s.split_whitespace().last().unwrap_or(s);
    last.rsplit("::").next().unwrap_or(last)
}

/// The order of names as `localeCompare` gives it for plain ones: letters before their case.
pub(crate) fn compare(a: &str, b: &str) -> std::cmp::Ordering {
    let key = |s: &str| (s.chars().map(|c| (c.is_alphanumeric(), c.to_lowercase().next())).collect::<Vec<_>>(), s.chars().map(char::is_uppercase).collect::<Vec<_>>());
    key(a).cmp(&key(b))
}

fn entries(dir: &Path) -> Vec<(String, PathBuf, bool)> {
    let read = |e: fs::DirEntry| {
        let kind = e.file_type().ok()?;
        (kind.is_dir() || kind.is_file()).then(|| (e.file_name().to_string_lossy().into_owned(), e.path(), kind.is_dir()))
    };
    let mut out: Vec<_> = fs::read_dir(dir).into_iter().flatten().filter_map(|e| read(e.ok()?)).filter(|e| !e.0.starts_with('.')).collect();
    out.sort_by(|a, b| compare(&a.0, &b.0));
    out
}

fn sources(dir: &Path, depth: usize, out: &mut Vec<PathBuf>) {
    if depth > 12 {
        return;
    }
    let mut found = entries(dir);
    // The walk's order decides which files are kept past the cap and which file owns a name: `localeCompare`'s.
    found.sort_by(|a, b| name_order(&a.0, &b.0));
    for (name, path, folder) in found {
        if out.len() >= MAX_WALKED {
            return;
        }
        if folder {
            if !ignored(&name) {
                sources(&path, depth + 1, out);
            }
        } else if language(&extension(&name)).is_some() {
            out.push(path);
        }
    }
}

/// One indexed file.
#[derive(Debug, Clone)]
pub struct Indexed {
    /// As shown.
    pub path: String,
    /// Its declarations and lines.
    pub symbols: Vec<(String, usize)>,
    /// The names it uses.
    pub words: HashSet<String>,
}

fn used_words(text: &str) -> HashSet<String> {
    let mut out = HashSet::new();
    // A long file of one or two lines is minified or data.
    if text.len() > 20_000 && text.matches('\n').take(2).count() < 2 {
        return out;
    }
    for run in text.split(|c: char| !is_word(c)) {
        let word = run.trim_start_matches(|c: char| c.is_ascii_digit());
        if word.len() >= 4 && out.len() < 4000 {
            out.insert(word.to_string());
        }
    }
    out
}

fn generated(name: &str) -> bool {
    let mut parts = name.rsplit('.');
    let ext = parts.next().unwrap_or_default();
    let mark = parts.next().unwrap_or_default().to_lowercase();
    !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphabetic()) && ["min", "bundle", "generated", "g"].contains(&mark.as_str()) && parts.next().is_some()
}

/// The most files one index holds.
const MAX_INDEXED: usize = 5000;
/// The most source files walked (the generated and huge ones among them are left out of the index).
const MAX_WALKED: usize = 50_000;

/// The source files under `under` with their symbols. `under` must already be resolved inside `root`.
pub fn index_project(root: &Path, under: &Path) -> Vec<Indexed> {
    let mut files = Vec::new();
    sources(under, 0, &mut files);
    files.into_iter().filter_map(|f| indexed(root, &f)).take(MAX_INDEXED).collect()
}

/// A file that holds keys, or a link that leads out of the project, is not read.
fn readable(root: &Path, f: &Path) -> bool {
    !crate::guard::secret(f)
        && (!f.symlink_metadata().is_ok_and(|m| m.is_symlink())
            || fs::canonicalize(f).ok().zip(fs::canonicalize(root).ok()).is_some_and(|(real, root)| real.starts_with(root) && !crate::guard::secret(&real)))
}

fn indexed(root: &Path, f: &Path) -> Option<Indexed> {
    if !readable(root, f) || generated(&f.to_string_lossy()) || !f.metadata().is_ok_and(|m| m.len() <= 400_000) {
        return None;
    }
    let text = String::from_utf8_lossy(&fs::read(f).unwrap_or_default()).into_owned();
    Some(Indexed { path: display_path(root, f), symbols: symbols_with_lines(&text, &extension(&f.to_string_lossy()), 40), words: used_words(&text) })
}

fn ranks(files: &[Indexed]) -> HashMap<&str, usize> {
    let mut owner: HashMap<&str, &str> = HashMap::new();
    for f in files {
        for (s, _) in &f.symbols {
            owner.insert(bare(s), &f.path);
        }
    }
    let mut score: HashMap<&str, usize> = HashMap::new();
    for f in files {
        for w in &f.words {
            if let Some(o) = owner.get(w.as_str()).filter(|o| **o != f.path) {
                *score.entry(o).or_insert(0) += 1;
            }
        }
    }
    score
}

fn query_words(query: &str) -> Vec<String> {
    query.to_lowercase().split(|c: char| !is_word(c)).filter(|w| w.len() > 1).map(str::to_string).collect()
}

/// The `code_map` answer.
pub fn code_map(root: &Path, under: &Path, budget: usize, query: &str) -> String {
    map_of(&index_project(root, under), budget, query)
}

fn map_of(files: &[Indexed], budget: usize, query: &str) -> String {
    if files.is_empty() {
        return "No source files found.".to_string();
    }
    let score = ranks(files);
    let words = query_words(query);
    let matched = |f: &Indexed| words.iter().filter(|w| f.path.to_lowercase().contains(w.as_str()) || f.symbols.iter().any(|s| s.0.to_lowercase().contains(w.as_str()))).count();
    let used = |f: &Indexed| score.get(f.path.as_str()).copied().unwrap_or(0);
    let mut order: Vec<&Indexed> = files.iter().collect();
    order.sort_by(|a, b| matched(b).cmp(&matched(a)).then(used(b).cmp(&used(a))).then_with(|| name_order(&a.path, &b.path)));
    let (mut lines, mut size, mut skipped) = (Vec::new(), 0, 0);
    for f in order {
        let by = if used(f) > 0 { format!(" [used by {}]", used(f)) } else { String::new() };
        let names: Vec<&str> = f.symbols.iter().map(|s| s.0.as_str()).collect();
        let list = if names.is_empty() { String::new() } else { format!(": {}", names.join(", ")) };
        let line = format!("{}{by}{list}", f.path);
        let count = super::js::len(&line);
        if size + count > budget {
            skipped += 1;
            continue;
        }
        size += count + 1;
        lines.push(line);
    }
    let more = if skipped > 0 { format!("\n… {skipped} more files (give a query or a subfolder to see them)") } else { String::new() };
    format!("{}{more}", lines.join("\n"))
}

/// The `find_symbol` answer.
pub fn find_symbol(root: &Path, name: &str) -> String {
    symbol_of(&index_project(root, root), name)
}

fn symbol_of(files: &[Indexed], name: &str) -> String {
    let want = trimmed(name.strip_suffix("()").unwrap_or(name));
    if want.is_empty() {
        return "Give a name.".to_string();
    }
    let defs: Vec<String> = files.iter().flat_map(|f| f.symbols.iter().filter(|s| bare(&s.0) == want).map(move |s| format!("{}:{}  {}", f.path, s.1, s.0))).collect();
    let users: Vec<&str> = files.iter().filter(|f| f.words.contains(want) && !defs.iter().any(|d| d.starts_with(&format!("{}:", f.path)))).map(|f| f.path.as_str()).collect();
    if defs.is_empty() && users.is_empty() {
        return format!("No \"{want}\" in the project's source files.");
    }
    let defined = if defs.is_empty() { format!("\"{want}\" is not defined in the project's sources (an engine or library name?).") } else { format!("Defined in:\n{}", defs.join("\n")) };
    let used = if users.is_empty() {
        "Not used in other files.".to_string()
    } else {
        let more = if users.len() > 40 { "\n…" } else { "" };
        format!("Used in {} file(s):\n{}{more}", users.len(), users[..users.len().min(40)].join("\n"))
    };
    format!("{defined}\n\n{used}")
}

const ASSET_KINDS: [(&str, &str); 14] = [(".prefab", "prefab"), (".unity", "scene"), (".asset", "asset"), (".mat", "material"), (".shadergraph", "shader graph"), (".shader", "shader"), (".anim", "animation"), (".controller", "animator"), (".uxml", "UI"), (".uss", "UI style"), (".inputactions", "input"), (".umap", "level"), (".tscn", "scene"), (".tres", "resource")];
const UE_PREFIXES: &str = "BP_=Blueprint WBP_|W_=widget ABP_=anim_Blueprint MI_=material_instance M_=material T_=texture SM_=static_mesh SK_=skeletal_mesh NS_|FX_=Niagara A_|AM_=animation S_|SC_|SW_=sound DT_=data_table E_=enum F_|ST_=struct IA_|IMC_=input L_|LV_=level";

fn asset_kind(name: &str) -> Option<String> {
    let ext = extension(name);
    if ext != ".uasset" {
        return ASSET_KINDS.iter().find(|k| k.0 == ext).map(|k| k.1.to_string());
    }
    let pairs = UE_PREFIXES.split(' ').filter_map(|p| p.split_once('='));
    let kind = pairs.into_iter().find(|p| p.0.split('|').any(|start| name.starts_with(start))).map_or("asset", |p| p.1);
    Some(kind.replace('_', " "))
}

/// The game assets of the project: path and kind, in the order the TypeScript walks them.
pub fn list_assets(root: &Path) -> Vec<(String, String)> {
    assets_in(root, entries)
}

/// A folder's entries as Node's `readdir` gives them to `listAssets`: by bytes (on Windows, as the file system lists
/// them), and a link is a file, listed by its name and never followed.
fn node_entries(dir: &Path) -> Vec<(String, PathBuf, bool)> {
    let read = |e: fs::DirEntry| Some((e.file_name().to_string_lossy().into_owned(), e.path(), e.file_type().ok()?.is_dir()));
    let mut out: Vec<_> = fs::read_dir(dir).into_iter().flatten().filter_map(|e| read(e.ok()?)).filter(|e| !e.0.starts_with('.')).collect();
    if !cfg!(windows) {
        out.sort_by(|a, b| a.0.cmp(&b.0));
    }
    out
}

type Entries = fn(&Path) -> Vec<(String, PathBuf, bool)>;

fn assets_in(root: &Path, list: Entries) -> Vec<(String, String)> {
    let start: Vec<PathBuf> = ["Assets", "Content"].iter().map(|d| root.join(d)).filter(|d| d.is_dir()).collect();
    let mut stack = if start.is_empty() { vec![root.to_path_buf()] } else { start };
    let (mut found, mut seen) = (Vec::new(), 0);
    while let Some(dir) = stack.pop().filter(|_| seen < 60_000) {
        for (name, path, folder) in list(&dir) {
            if folder {
                if !ignored(&name) && name != "__ExternalActors__" && name != "__ExternalObjects__" {
                    stack.push(path);
                    seen += 1;
                }
            } else if let Some(kind) = asset_kind(&name) {
                found.push((display_path(root, &path), kind));
                seen += 1;
            }
        }
    }
    found
}

/// The `find_assets` answer.
pub fn find_assets(root: &Path, query: &str) -> String {
    assets_answer(&list_assets(root), query)
}

fn assets_answer(found: &[(String, String)], query: &str) -> String {
    if found.is_empty() {
        return "No Unity, Unreal or Godot assets found here.".to_string();
    }
    let words = query_words(query);
    if words.is_empty() {
        let mut by: Vec<(&str, usize)> = Vec::new();
        for (_, kind) in found {
            match by.iter_mut().find(|k| k.0 == kind) {
                Some(k) => k.1 += 1,
                None => by.push((kind, 1)),
            }
        }
        by.sort_by_key(|k| std::cmp::Reverse(k.1));
        let counts: Vec<String> = by.iter().map(|(k, n)| format!("{n} {k}")).collect();
        return format!("{} assets: {}. Give a query (a name or a kind, e.g. \"player prefab\", \"BP_Door\", \"material\") to list them.", found.len(), counts.join(", "));
    }
    let hits: Vec<String> = found.iter().filter(|a| words.iter().all(|w| a.0.to_lowercase().contains(w) || a.1.contains(w))).map(|a| format!("{}  ({})", a.0, a.1)).collect();
    if hits.is_empty() {
        return format!("No asset matches \"{query}\" (of {}).", found.len());
    }
    let more = if hits.len() > 80 { format!("\n… {} more (narrow the query)", hits.len() - 80) } else { String::new() };
    format!("{}{more}", hits[..hits.len().min(80)].join("\n"))
}

/// The project's own checker, by the names at its top: its name and command (`CLANGCHECK`: clang on changed files).
pub fn checker_for(root: &Path, files: &[&str]) -> Option<(&'static str, String)> {
    let has = |f: &str| files.contains(&f);
    let ends = |end: &str| files.iter().find(|f| f.to_lowercase().ends_with(end));
    if has("tsconfig.json") {
        let tsgo = root.join("node_modules").join(".bin").join(if cfg!(windows) { "tsgo.cmd" } else { "tsgo" }).exists();
        return Some(("TypeScript", format!("npx --no-install {} --noEmit -p . --pretty false", if tsgo { "tsgo" } else { "tsc" })));
    }
    if let Some(project) = ends(".sln").or_else(|| ends(".csproj")) {
        return Some((".NET / Unity C#", format!("dotnet build \"{project}\" --nologo -clp:NoSummary -v q")));
    }
    let fixed = |name, command: &str| Some((name, command.to_string()));
    if has("compile_commands.json") || root.join("build").join("compile_commands.json").exists() {
        fixed("C/C++ (clang)", "CLANGCHECK")
    } else if has("Cargo.toml") {
        fixed("Rust", "cargo check --quiet --message-format short")
    } else if has("go.mod") {
        fixed("Go", "go vet ./...")
    } else if has("pyproject.toml") || has("setup.py") || files.iter().any(|f| f.ends_with(".py")) {
        fixed("Python", "uv run ruff check .")
    } else {
        None
    }
}

fn says(text: &str, word: &str, whole_start: bool) -> bool {
    let lower = text.to_ascii_lowercase();
    lower.match_indices(word).any(|(i, _)| (!whole_start || !lower[..i].ends_with(is_word)) && !lower[i + word.len()..].starts_with(is_word))
}

/// `name.ext(12` or `name.ext:12`.
fn has_place(line: &str) -> bool {
    line.match_indices('.').any(|(i, _)| {
        let named = line[..i].ends_with(|c: char| is_word(c) || "/\\.-".contains(c));
        let after = &line[i + 1..];
        named && "cs ts tsx js cpp cc c h hpp rs go py".split(' ').any(|ext| {
            after.get(..ext.len()).is_some_and(|a| a.eq_ignore_ascii_case(ext)) && after[ext.len()..].strip_prefix(['(', ':']).is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()))
        })
    })
}

/// The error and warning lines of a checker's output (at most 80), and how many are errors.
pub fn problems_from(output: &str) -> (Vec<String>, usize) {
    let mut unique: Vec<String> = Vec::new();
    for line in output.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)) {
        if (says(line, "error", false) || says(line, "warning", false)) && has_place(line) {
            let line = trimmed(line).to_string();
            if !unique.contains(&line) {
                unique.push(line);
            }
        }
    }
    let errors = unique.iter().filter(|l| says(l, "error", true)).count();
    unique.truncate(80);
    (unique, errors)
}

// ---------------------------------------------------------------------------------------------------------------------
// `/v1/code-intel`

/// How long one answer may take; the caller then reads the project itself.
const MAX_TIME: Duration = Duration::from_secs(10);

/// Which tool to answer, checked.
#[derive(Debug, PartialEq)]
pub struct CodeIntelRequest {
    /// `code_map`, `find_symbol` or `find_assets`.
    pub tool: String,
    /// The project, a full path.
    pub root: PathBuf,
    /// `code_map`: the folder to map, a full path (default: the project). The caller has checked it.
    pub under: Option<PathBuf>,
    /// `code_map`: the task's words. `find_symbol`: the name. `find_assets`: what to look for.
    pub query: String,
}

impl CodeIntelRequest {
    /// Reads `tool`, `root`, `under` and `query`; the error is the fixed text of a 400.
    pub fn from_request(req: &Request) -> Result<Self, &'static str> {
        let tool = req.query_value("tool").filter(|t| ["code_map", "find_symbol", "find_assets"].contains(&t.as_str())).ok_or("tool must be code_map, find_symbol or find_assets")?;
        let root = req.query_value("root").map(PathBuf::from).filter(|p| p.is_absolute()).ok_or("root must be a full path")?;
        let under = req.query_value("under").filter(|u| !u.is_empty()).map(PathBuf::from);
        if under.as_ref().is_some_and(|u| !u.is_absolute()) {
            return Err("under must be a full path");
        }
        Ok(CodeIntelRequest { tool, root, under, query: req.query_value("query").unwrap_or_default() })
    }
}

/// The index of `under`, or `None` when it cannot be the TypeScript's: a path that is not ASCII (the order of such
/// names is `localeCompare`'s), more files than are walked, or past the deadline.
fn index_same(root: &Path, under: &Path, deadline: Instant) -> Option<Vec<Indexed>> {
    let mut files = Vec::new();
    sources(under, 0, &mut files);
    if files.len() >= MAX_WALKED {
        return None;
    }
    let mut out = Vec::new();
    for f in files {
        if out.len() >= MAX_INDEXED {
            break;
        }
        if Instant::now() >= deadline || !display_path(root, &f).is_ascii() {
            return None;
        }
        out.extend(indexed(root, &f));
    }
    Some(out)
}

/// The status and body that answer a code intelligence request.
pub fn code_intel_reply(request: &CodeIntelRequest) -> (u16, String) {
    if fs::read_dir(&request.root).is_err() {
        return (404, error_body("the folder cannot be read"));
    }
    if request.tool == "find_assets" {
        return output_reply(&assets_answer(&assets_in(&request.root, node_entries), &request.query));
    }
    let map = request.tool == "code_map";
    let under = request.under.as_deref().filter(|_| map).unwrap_or(&request.root);
    let Some(files) = index_same(&request.root, under, Instant::now() + MAX_TIME) else {
        return (503, error_body("left to the app"));
    };
    let output = if map { map_of(&files, 8000, &request.query) } else { symbol_of(&files, &request.query) };
    output_reply(&output)
}

fn output_reply(output: &str) -> (u16, String) {
    (200, format!("{{\"output\":{}}}", json_string(output)))
}
