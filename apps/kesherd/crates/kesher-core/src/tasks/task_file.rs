//! Task files of the inbox branch: reading `tasks/<id>.md`, writing it and `results/<id>.md`, and what a new task gets
//! from its words (category, first executor). As `parseTaskFile`, `taskFileText`, `resultFileText` and `routeTask` of
//! packages/core/src/task-inbox.ts, `classifyCategory` of packages/shared/src/task-category.ts and `detectCodeFolders`
//! of packages/core/src/project-layout.ts: change them together. It writes nothing.

use std::path::Path;
use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};

use super::sensitivity::{safe_for_training, task_size, Task};
use super::state::valid_code_path;
use super::worktree::valid_branch;
use crate::json::Value;

/// What no task may touch.
pub const ALWAYS_FORBIDDEN: [&str; 11] = [".github/**", ".env*", "**/.env*", "pnpm-lock.yaml", "**/package-lock.json", "**/yarn.lock", "scripts/release*", "docs/SECURITY_REVIEW.md", ".kesher/**", "**/*.pem", "**/*.key"];
/// The paths a task may change when the settings name none.
const DEFAULT_ALLOWED: [&str; 5] = ["apps/**", "packages/*/src/**", "plugins/**", "docs/**", "tools/design/scenarios/**"];
/// Where design tasks write.
pub const DESIGN_TASK_PATH: &str = "tools/design/scenarios/";
/// The largest task file.
pub const MAX_TASK_BYTES: usize = 32 * 1024;

macro_rules! re {
    ($source:expr) => {{
        static CELL: OnceLock<RegexMatcher> = OnceLock::new();
        CELL.get_or_init(|| RegexMatcherBuilder::new().case_insensitive(true).build($source).expect("a fixed pattern compiles"))
    }};
}

/// A search that fails counts as no match.
fn found(re: &RegexMatcher, text: &str) -> bool {
    re.is_match(text.as_bytes()).unwrap_or(false)
}

/// Whether a name can be a task's id.
pub fn valid_task_id(id: &str) -> bool {
    (2..=48).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !id.contains("--")
        && !id.ends_with('-')
}

/// The parts of the settings a task file takes its defaults from.
#[derive(Debug, Clone)]
pub struct Defaults {
    /// Minutes a run may take.
    pub max_minutes: f64,
    /// Paths a task may change.
    pub allowed: Vec<String>,
    /// Paths no task may change.
    pub forbidden: Vec<String>,
}

impl Defaults {
    /// From the settings as the app sends them; an unset one has the app's default.
    pub fn from_settings(settings: &Value) -> Defaults {
        let list = |key: &str, default: &[&str]| match settings.get(key) {
            Some(Value::Arr(a)) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
            _ => default.iter().map(|s| (*s).to_string()).collect(),
        };
        let mut allowed = list("allowedPaths", &DEFAULT_ALLOWED);
        // Unset: the project's own code folders, else the standing list.
        if settings.get("allowedPaths").is_none() && settings.get("detectPaths") != Some(&Value::Bool(false)) {
            let found = settings.get("repo").and_then(Value::as_str).map_or_else(Vec::new, |r| code_folders(Path::new(r)));
            if !found.is_empty() {
                allowed = found;
            }
        }
        Defaults {
            max_minutes: settings.get("maxMinutes").and_then(Value::as_f64).unwrap_or(120.0),
            allowed,
            forbidden: list("forbiddenPaths", &ALWAYS_FORBIDDEN),
        }
    }
}

/// The folders that usually hold code, tests or docs, in the order they are listed.
const CODE_FOLDERS: [&str; 16] = ["apps", "packages/*/src", "src", "lib", "app", "source", "test", "tests", "spec", "include", "cmd", "internal", "pkg", "plugins", "docs", "tools/design/scenarios"];

/// The paths a task may change in a project, from the folders it has and its top Python packages (`detectCodeFolders`).
fn code_folders(repo: &Path) -> Vec<String> {
    let folders = |dir: &Path| -> Vec<String> {
        let Ok(entries) = std::fs::read_dir(dir) else { return Vec::new() };
        entries.filter_map(Result::ok).filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).filter_map(|e| e.file_name().into_string().ok()).collect()
    };
    let packages = repo.join("packages");
    let mut found: Vec<String> = CODE_FOLDERS
        .iter()
        .filter(|f| if **f == "packages/*/src" { folders(&packages).iter().any(|p| packages.join(p).join("src").exists()) } else { repo.join(f).exists() })
        .map(|f| (*f).to_string())
        .collect();
    // Only plain names: a folder name goes into a glob and into the agent's prompt.
    let plain = |n: &str| n.len() <= 61 && n.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_') && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    let not = ["scripts", "tools", "vendor", "build", "dist", "node_modules", "venv", "env"];
    let mut python: Vec<String> = folders(repo).into_iter().filter(|n| plain(n) && !not.contains(&n.as_str()) && !found.contains(n) && repo.join(n).join("__init__.py").exists()).collect();
    python.sort();
    python.truncate(10);
    found.extend(python);
    found.into_iter().map(|f| format!("{f}/**")).collect()
}

/// A task as its file says it (`InboxTaskSpec`), members in the order the app writes them.
pub type Spec = Vec<(String, Value)>;

/// A member's text; empty when it is not there.
pub fn text<'a>(spec: &'a [(String, Value)], key: &str) -> &'a str {
    spec.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or_default()
}

fn number(spec: &[(String, Value)], key: &str) -> Option<f64> {
    spec.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_f64())
}

fn texts(spec: &[(String, Value)], key: &str) -> Vec<String> {
    match spec.iter().find(|(k, _)| k == key) {
        Some((_, Value::Arr(a))) => a.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

/// What the sensitivity checks read of a task.
pub fn view(spec: &[(String, Value)]) -> Task {
    let s = |key: &str| text(spec, key).to_string();
    Task {
        kind: s("kind"),
        risk: s("risk"),
        allowed_paths: texts(spec, "allowedPaths"),
        title: s("title"),
        goal: s("goal"),
        read_first: s("readFirst"),
        acceptance: s("acceptance"),
        out_of_scope: s("outOfScope"),
        size: s("size"),
        max_files: number(spec, "maxFiles"),
        sensitivity: None,
    }
}

fn unquote(s: &str) -> &str {
    let b = s.as_bytes();
    if b.len() >= 2 && (b[0] == b'"' || b[0] == b'\'') && b[b.len() - 1] == b[0] { &s[1..s.len() - 1] } else { s }
}

enum Field {
    One(String),
    List(Vec<String>),
}

fn list_of(field: Option<&Field>) -> Vec<String> {
    match field {
        Some(Field::List(items)) => items.clone(),
        Some(Field::One(s)) => {
            let s = s.trim();
            let inner = s.strip_prefix('[').and_then(|x| x.strip_suffix(']')).unwrap_or(s);
            inner.split(',').map(|x| unquote(x.trim()).to_string()).filter(|x| !x.is_empty()).collect()
        }
        None => Vec::new(),
    }
}

fn cut(s: &str, max: usize) -> String {
    let mut units = 0;
    s.chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= max
        })
        .collect()
}

fn clean_glob(glob: &str) -> Option<&str> {
    let s = glob.trim();
    let drive = s.len() >= 2 && s.as_bytes()[1] == b':' && s.as_bytes()[0].is_ascii_alphabetic();
    let bad = s.is_empty() || s.len() > 120 || s.starts_with('/') || s.starts_with('~') || drive || s.contains('\\') || s.split('/').any(|p| p == "..");
    (!bad && s.chars().all(|c| c.is_ascii_alphanumeric() || "_.*?/@{},-".contains(c))).then_some(s)
}

/// The frontmatter (between the `---` lines) and the body.
fn split(file: &str) -> Option<(Vec<&str>, Vec<&str>)> {
    let mut lines = file.strip_prefix('\u{feff}').unwrap_or(file).split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l));
    if lines.next() != Some("---") {
        return None;
    }
    let mut front = Vec::new();
    for line in lines.by_ref() {
        if let Some(rest) = line.strip_prefix("---") {
            let mut body: Vec<&str> = vec![rest];
            body.extend(lines);
            if body[0].is_empty() {
                body.remove(0);
            }
            return Some((front, body));
        }
        front.push(line);
    }
    None
}

/// Reads a task file; the error says what is wrong (the task is then shown as declined).
pub fn parse_task_file(file: &str, file_id: &str, defaults: &Defaults) -> Result<Spec, String> {
    if file.len() > MAX_TASK_BYTES {
        return Err("The task file is bigger than 32 KB.".into());
    }
    if !valid_task_id(file_id) {
        return Err("The task's file name is not a valid id.".into());
    }
    let (front, body) = split(file).ok_or("The task has no frontmatter (--- lines).")?;
    let mut fm: Vec<(String, Field)> = Vec::new();
    let mut list_key: Option<String> = None;
    for raw in front {
        let line = raw.trim_end();
        if line.trim().is_empty() || line.trim().starts_with('#') {
            continue;
        }
        let item = line.trim_start().strip_prefix('-').filter(|r| r.starts_with(char::is_whitespace));
        if let (Some(item), Some(key)) = (item, &list_key) {
            let value = unquote(item.trim()).to_string();
            match fm.iter_mut().find(|(k, _)| k == key) {
                Some((_, Field::List(items))) => items.push(value),
                _ => fm.push((key.clone(), Field::List(vec![value]))),
            }
            continue;
        }
        let kv = line.split_once(':').filter(|(k, _)| (1..=30).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
        let Some((key, value)) = kv else { return Err(format!("A frontmatter line is not \"key: value\": {}", cut(line, 60))) };
        let value = value.trim_start();
        list_key = value.is_empty().then(|| key.to_string());
        fm.retain(|(k, _)| k != key);
        fm.push((key.to_string(), if value.is_empty() { Field::List(Vec::new()) } else { Field::One(unquote(value.trim()).to_string()) }));
    }
    let get = |key: &str| fm.iter().find(|(k, _)| k == key).map(|(_, v)| v);
    let str_of = |key: &str, max: usize| {
        let joined = match get(key) {
            Some(Field::List(items)) => items.join(", "),
            Some(Field::One(s)) => s.clone(),
            None => String::new(),
        };
        cut(joined.trim(), max)
    };
    let or = |value: String, default: &str| if value.is_empty() { default.to_string() } else { value };
    let id = or(str_of("id", 60), file_id);
    if id != file_id {
        return Err(format!("The id ({id}) does not match the file name ({file_id})."));
    }
    let title = str_of("title", 200);
    if title.is_empty() {
        return Err("The task has no title.".into());
    }
    let raw_model = str_of("model", 80);
    let mut executor = or(str_of("executor", 20), "auto");
    if executor == "opencode" && raw_model.starts_with("ghostcli/") {
        executor = "ghostcli".into();
    }
    if !["auto", "antigravity", "local", "opus", "gemini", "opencode", "ghostcli", "gemini-code", "claude", "codex"].contains(&executor.as_str()) {
        return Err("executor must be auto, antigravity, local, opus, gemini, opencode, ghostcli or claude.".into());
    }
    let kind = or(str_of("kind", 10), "code");
    if !["code", "research", "design"].contains(&kind.as_str()) {
        return Err("kind must be code, research or design.".into());
    }
    if executor == "opencode" && kind != "code" {
        return Err("executor opencode is only for code tasks.".into());
    }
    let size = str_of("size", 2).to_uppercase();
    if !["", "S", "M", "L"].contains(&size.as_str()) {
        return Err("size must be S, M or L.".into());
    }
    let risk = or(str_of("risk", 10), "medium");
    if !["low", "medium", "high"].contains(&risk.as_str()) {
        return Err("risk must be low, medium or high.".into());
    }
    let from = or(str_of("from", 20), "claude");
    if !["claude", "roee", "self-work", "hub", "device"].contains(&from.as_str()) {
        return Err("from must be claude, roee, self-work or hub.".into());
    }
    let base = or(str_of("base", 100), "origin/main");
    let sha = (7..=40).contains(&base.len()) && base.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    if !valid_branch(&base) && !sha {
        return Err("base is not a valid branch or commit.".into());
    }
    let mut bad = Vec::new();
    let mut globs = |key: &str| {
        let mut good = Vec::new();
        for g in list_of(get(key)) {
            match clean_glob(&g) {
                Some(clean) => good.push(clean.to_string()),
                None => bad.push(g),
            }
        }
        good.truncate(40);
        good
    };
    let (allowed, forbidden) = (globs("allowed_paths"), globs("forbidden_paths"));
    if !bad.is_empty() {
        return Err(format!("A path is not allowed (absolute, outside the project or odd characters): {}", cut(&bad.join(", "), 120)));
    }
    let number_of = |key: &str, default: f64, max: f64| match str_of(key, 10).parse::<f64>() {
        Ok(n) if n.is_finite() && n > 0.0 => n.round().clamp(1.0, max),
        _ => default,
    };
    let mut replaces: Vec<String> = Vec::new();
    for x in list_of(get("replaces")) {
        let x = x.trim();
        if valid_task_id(x) && x != id && !replaces.iter().any(|r| r == x) && replaces.len() < 20 {
            replaces.push(x.to_string());
        }
    }
    let model = if raw_model == "ghostcli/*" { String::new() } else { raw_model };
    if !model.chars().all(|c| c.is_ascii_alphanumeric() || "_ .:/()-".contains(c)) {
        return Err("model has odd characters.".into());
    }
    let mut sections: Vec<(String, String)> = Vec::new();
    let mut current = "goal".to_string();
    for line in body {
        if let Some(heading) = line.strip_prefix("##").filter(|r| r.starts_with(char::is_whitespace) && !r.trim().is_empty()) {
            current = heading.trim().to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || *c == ' ').collect::<String>().trim().to_string();
            continue;
        }
        match sections.iter_mut().find(|(k, _)| *k == current) {
            Some((_, v)) => {
                v.push_str(line);
                v.push('\n');
            }
            None => sections.push((current.clone(), format!("{line}\n"))),
        }
    }
    let section = |name: &str| sections.iter().find(|(k, _)| k == name).map(|(_, v)| cut(v.trim(), 6000)).filter(|v| !v.is_empty());
    let Some(goal) = section("goal") else { return Err("The task has no Goal.".into()) };
    let research = kind == "research";
    let design = kind == "design";

    let mut spec: Spec = Vec::new();
    let mut put = |key: &str, value: Value| spec.push((key.to_string(), value));
    let strings = |items: Vec<String>| Value::Arr(items.into_iter().map(Value::Str).collect());
    put("id", Value::text(&id));
    put("title", Value::text(&title));
    put("executor", Value::text(&executor));
    if research || design {
        put("kind", Value::text(&kind));
    }
    if !size.is_empty() {
        put("size", Value::text(&size));
    }
    put("risk", Value::text(&risk));
    put("from", Value::text(&from));
    put("base", Value::text(&base));
    let allowed = if research {
        vec![format!("docs/research/{id}.md")]
    } else if !allowed.is_empty() {
        allowed
    } else if design {
        vec![format!("{DESIGN_TASK_PATH}**")]
    } else {
        defaults.allowed.clone()
    };
    put("allowedPaths", strings(allowed));
    let mut all_forbidden: Vec<String> = Vec::new();
    for p in defaults.forbidden.iter().cloned().chain(ALWAYS_FORBIDDEN.iter().map(|s| (*s).to_string())).chain(forbidden) {
        if !all_forbidden.contains(&p) {
            all_forbidden.push(p);
        }
    }
    put("forbiddenPaths", strings(all_forbidden));
    put("check", Value::text(if research { String::new() } else { str_of("check", 300) }));
    put("maxMinutes", Value::number(number_of("max_minutes", defaults.max_minutes, 480.0)));
    put("maxFiles", Value::number(if research { 1.0 } else { number_of("max_files", 15.0, 60.0) }));
    if !model.is_empty() {
        put("model", Value::text(&model));
    }
    if !replaces.is_empty() {
        put("replaces", strings(replaces));
    }
    let yes = |key: &str| matches!(str_of(key, 10).to_ascii_lowercase().as_str(), "true" | "yes");
    if yes("local_ok") && executor != "antigravity" {
        put("localOk", Value::Bool(true));
    }
    if yes("only_this") && executor != "auto" {
        put("onlyThis", Value::Bool(true));
    }
    match str_of("priority", 10).to_ascii_lowercase().as_str() {
        "high" | "urgent" => put("priority", Value::text("high")),
        "low" => put("priority", Value::text("low")),
        _ => {}
    }
    let category = str_of("category", 10).to_ascii_lowercase();
    if is_category(&category) {
        put("category", Value::text(&category));
    }
    put("goal", Value::text(&goal));
    for (key, name) in [("readFirst", "read first"), ("acceptance", "acceptance"), ("outOfScope", "out of scope"), ("report", "report")] {
        if let Some(v) = section(name) {
            put(key, Value::text(&v));
        }
    }
    let source = str_of("source", 200);
    if !source.is_empty() {
        put("source", Value::text(&source));
    }
    if executor == "gemini" && !research {
        let mut task = view(&spec);
        task.size = task_size(&task);
        if let Err(why) = safe_for_training(&task, &["S"]) {
            return Err(format!("executor gemini takes a code task only when it is small, low-risk and not about security: {why}."));
        }
    }
    Ok(spec)
}

/// Writes a task file in the format [`parse_task_file`] reads.
pub fn task_file_text(s: &[(String, Value)]) -> String {
    let one = |v: &str| v.split(['\r', '\n']).filter(|p| !p.is_empty()).collect::<Vec<_>>().join(" ").trim().to_string();
    let list = |items: Vec<String>| format!("[{}]", items.iter().map(|x| one(x)).collect::<Vec<_>>().join(", "));
    let t = |key: &str| text(s, key);
    let n = |key: &str| Value::number(number(s, key).unwrap_or(0.0)).write();
    let flag = |key: &str| s.iter().any(|(k, v)| k == key && *v == Value::Bool(true));
    let mut out = vec!["---".to_string(), format!("id: {}", t("id")), format!("title: {}", one(t("title"))), format!("from: {}", t("from")), format!("executor: {}", t("executor"))];
    if matches!(t("kind"), "research" | "design") {
        out.push(format!("kind: {}", t("kind")));
    }
    if !t("size").is_empty() {
        out.push(format!("size: {}", t("size")));
    }
    out.push(format!("risk: {}", t("risk")));
    out.push(format!("base: {}", t("base")));
    out.push(format!("allowed_paths: {}", list(texts(s, "allowedPaths"))));
    out.push(format!("forbidden_paths: {}", list(texts(s, "forbiddenPaths").into_iter().filter(|p| !ALWAYS_FORBIDDEN.contains(&p.as_str())).collect())));
    out.push(format!("check: {}", one(t("check"))));
    out.push(format!("max_minutes: {}", n("maxMinutes")));
    out.push(format!("max_files: {}", n("maxFiles")));
    if !t("model").is_empty() {
        out.push(format!("model: {}", one(t("model"))));
    }
    if flag("localOk") {
        out.push("local_ok: true".into());
    }
    if flag("onlyThis") {
        out.push("only_this: true".into());
    }
    for key in ["priority", "category"] {
        if !t(key).is_empty() && t(key) != "normal" {
            out.push(format!("{key}: {}", t(key)));
        }
    }
    if !t("source").is_empty() {
        out.push(format!("source: {}", one(t("source"))));
    }
    out.extend(["---".into(), String::new(), "## Goal".into(), t("goal").into()]);
    for (key, heading) in [("readFirst", "Read first"), ("acceptance", "Acceptance"), ("outOfScope", "Out of scope"), ("report", "Report")] {
        if !t(key).is_empty() {
            out.extend([String::new(), format!("## {heading}"), t(key).into()]);
        }
    }
    out.push(String::new());
    out.join("\n")
}

/// The result file KesherAI writes back (`results/<id>.md`), of a task as the queue file holds it.
pub fn result_file_text(task: &Value) -> String {
    let word = |key: &str| task.get(key).and_then(Value::as_str).unwrap_or_default();
    let num = |key: &str| task.get(key).and_then(Value::as_f64);
    let items = |key: &str| match task.get(key) {
        Some(Value::Arr(a)) => a.as_slice(),
        _ => &[],
    };
    let status = if matches!(word("status"), "needs-approval" | "running") { "needs-approval" } else { word("status") };
    let pushed = matches!(task.get("pushed"), Some(Value::Bool(true)));
    let mut out = vec![
        "---".to_string(),
        format!("id: {}", word("id")),
        format!("status: {status}"),
        format!("executor: {}", word("runBy")),
        format!("branch: {}", if pushed { word("branch") } else { "" }),
        format!("base: {}", word("base")),
        format!("head_sha: {}", word("headSha")),
    ];
    if let (Some(start), Some(end)) = (num("startedAt").filter(|n| *n != 0.0), num("endedAt").filter(|n| *n != 0.0)) {
        out.push(format!("minutes: {}", Value::number(((end - start) / 6000.0).round() / 10.0).write()));
    }
    for (key, name) in [("modelUsed", "model"), ("modelFallback", "model_fallback")] {
        if !word(key).is_empty() {
            out.push(format!("{name}: {}", word(key).replace(['\r', '\n'], " ")));
        }
    }
    let summary = task.get("summary").and_then(Value::as_str).unwrap_or(word("note"));
    let summary = cut(summary.trim(), 2000);
    out.extend(["---".into(), String::new(), "## Summary".into(), if summary.is_empty() { "(none)".into() } else { summary }, String::new()]);
    if !word("researchReport").is_empty() {
        out.extend(["## Research report".into(), cut(word("researchReport"), 60_000), String::new()]);
    }
    out.push("## Files".into());
    for f in items("files") {
        let n = |key: &str| Value::number(f.get(key).and_then(Value::as_f64).unwrap_or(0.0)).write();
        out.push(format!("- {} (+{} -{})", f.get("path").and_then(Value::as_str).unwrap_or_default(), n("added"), n("removed")));
    }
    if items("files").is_empty() {
        out.push("(none)".into());
    }
    out.extend([String::new(), "## Checks (run by KesherAI)".into()]);
    for c in items("checks") {
        let s = |key: &str| c.get(key).and_then(Value::as_str).unwrap_or_default();
        let ok = matches!(c.get("ok"), Some(Value::Bool(true)));
        let command = if s("command").is_empty() { String::new() } else { format!(" `{}`", s("command")) };
        out.push(format!("- {} {}{command}: {}", if ok { "ok" } else { "FAIL" }, s("name"), cut(&s("note").replace('\n', " "), 200)));
    }
    if items("checks").is_empty() {
        out.push("(none)".into());
    }
    if !word("note").is_empty() && !word("summary").is_empty() {
        out.extend([String::new(), "## Note".into(), word("note").into()]);
    }
    out.push(String::new());
    out.join("\n")
}

pub(crate) const CATEGORIES: [&str; 20] = ["0a", "0b", "redesign", "0c", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "engines", "models", "editors", "study", "platform", "future"];

/// Whether a word is a category.
pub fn is_category(word: &str) -> bool {
    CATEGORIES.contains(&word)
}

/// The category a title names with its leading number (`0a – …`, `cat 16: …`).
pub fn category_from_title(title: &str) -> Option<&'static str> {
    let low = title.to_lowercase();
    let mut rest = low.trim_start();
    if let Some(after) = rest.strip_prefix("cat") {
        rest = after.strip_prefix('.').unwrap_or(after).trim_start();
    }
    let end = rest.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(rest.len());
    let (word, after) = rest.split_at(end);
    if !after.trim_start().starts_with(['–', '—', ':', '-']) {
        return None;
    }
    let numbered = [("0a2", "0a"), ("11", "engines"), ("12", "models"), ("13", "editors"), ("14", "study"), ("15", "platform"), ("16", "redesign"), ("17", "future")];
    if let Some((_, c)) = numbered.iter().find(|(n, _)| *n == word) {
        return Some(c);
    }
    CATEGORIES[..14].iter().find(|c| **c == word && c.starts_with(|x: char| x.is_ascii_digit())).copied()
}

/// Guesses a category from a task's words: the number its title starts with, else the first rule that matches.
pub fn classify_category(title: &str, source: &str, goal: &str) -> &'static str {
    if let Some(named) = category_from_title(title) {
        return named;
    }
    let goal = cut(goal, 600);
    let text = [title, source, goal.as_str()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n");
    let rules: [(&str, &RegexMatcher); 19] = [
        ("0c", re!(r"wear ?os|(?-u:\b)watch(?-u:\b)|smart ?watch|שעון")),
        ("0b", re!(r"multi-?monitor|monitors?(?-u:\b)|remote control|trackpad|controlled from the phone|שליטה מרחוק|screen control")),
        ("0a", re!(r"autonom|self-?release|auto-?merge|research queue|github sign-?in|deep research|agent overlay|updates? install themselves|אוטונומי")),
        ("editors", re!(r"(?-u:\b)editors?(?-u:\b)|photoshop|affinity|selection tools?|עורך")),
        ("engines", re!(r"(?-u:\b)unity(?-u:\b)|(?-u:\b)unreal(?-u:\b)|(?-u:\b)godot(?-u:\b)|game engine|backlog: game engines|מנוע משחק")),
        ("study", re!(r"(?-u:\b)study(?-u:\b)|flash ?cards?|lecture|backlog: study|לימוד")),
        ("redesign", re!(r"redesign|עיצוב מחדש")),
        ("7", re!(r"travel|flights?(?-u:\b)|(?-u:\b)stays?(?-u:\b)|hotel|נסיעות|טיסות")),
        ("6", re!(r"on-device|phone'?s own model|phone model|מודל בטלפון")),
        ("5", re!(r"dispatcher|dispatch(?-u:\b)|cpu model|small-?model team|watchdog|מתזמן")),
        ("4", re!(r"scene view|live scene|3d part|viewport")),
        ("3", re!(r"in-chat tool|tools? (inside|in) the chat|chat tools?|כלים בצ'אט")),
        ("2", re!(r"like claude|prompt budget|cache hit|grammar retry|כמו claude")),
        ("1", re!(r"check what shipped|re-?run chat checks|real phone over remote")),
        ("8", re!(r"connectors?(?-u:\b)|plugins?(?-u:\b)|(?-u:\b)mcp(?-u:\b)|מחבר")),
        ("10", re!(r"performance|latency|(?-u:\b)speed(?-u:\b)|memory use|faster|ביצועים")),
        ("9", re!(r"(?-u:\b)hub(?-u:\b)|phone app|(?-u:\b)phone(?-u:\b)|(?-u:\b)remote(?-u:\b)|android app|טלפון|רכז")),
        ("models", re!(r"(?-u:\b)models?(?-u:\b)|gguf|llama|quantiz|מודל")),
        ("platform", re!(r"(?-u:\b)security(?-u:\b)|(?-u:\b)tests?(?-u:\b)|e2e|(?-u:\b)macos(?-u:\b)|(?-u:\b)linux(?-u:\b)|(?-u:\b)windows(?-u:\b)|platform|אבטחה")),
    ];
    rules.into_iter().find(|(_, re)| found(re, &text)).map_or("future", |(c, _)| c)
}

/// The executor a task that says `auto` gets by its words and limits.
pub fn route(spec: &[(String, Value)]) -> &str {
    let (executor, kind) = (text(spec, "executor"), text(spec, "kind"));
    if executor == "gemini" && kind != "research" {
        return "opencode";
    }
    if executor != "auto" {
        return executor;
    }
    if kind == "research" {
        return "gemini";
    }
    let words = format!("{}\n{}", text(spec, "title"), text(spec, "goal"));
    let sensitive = re!(r"secur|auth|token|password|secret|share.?link|updater|release|migrat|(?-u:\b)git(?-u:\b)|(?-u:\b)acp(?-u:\b)|אבטח|טוקן|סיסמ");
    if text(spec, "risk") == "high" || found(sensitive, &words) {
        return "opus";
    }
    if text(spec, "check").trim().is_empty() || text(spec, "acceptance").trim().is_empty() {
        return "opus";
    }
    let files = number(spec, "maxFiles").unwrap_or(15.0);
    if files <= 2.0 && text(spec, "risk") == "low" {
        "local"
    } else if files <= 15.0 {
        "opencode"
    } else {
        "opus"
    }
}

/// Whether a "+ Task" is a design task, from its words and the paths it asks for.
pub fn is_design(title: &str, goal: &str) -> bool {
    let words = re!(r"(?-u:\b)mock-?ups?(?-u:\b)|(?-u:\b)design[- ]?(?:board|doc)s?(?-u:\b)|(?-u:\b)scenario board(?-u:\b)|מוקאפ|לוח עיצוב|לוחות עיצוב|עיצוב מסך|עיצוב למסך|מסמך העיצוב");
    found(words, &format!("{title}\n{goal}"))
}

/// `isDesignTask` of "+ Task": the paths it asks for decide first (app code is not a design task), then its words.
pub fn is_design_task(title: &str, goal: &str, paths: &[String]) -> bool {
    let plain = || paths.iter().map(|p| p.strip_prefix("./").unwrap_or(p));
    if plain().any(|p| ["apps/", "packages/", "plugins/"].iter().any(|d| p.starts_with(d))) {
        return false;
    }
    plain().any(|p| p.starts_with("tools/design/")) || is_design(title, goal)
}

/// The one extra path a "+ Task" may add: `integrations/<name>/<folder or file name>/**`.
pub fn is_integration_glob(path: &str) -> bool {
    !path.contains("..") && found(re!(r"^integrations/[a-z]+/[A-Za-z0-9_.-]+/\*\*$"), path)
}

/// Whether a "+ Task" asks for research only.
pub fn is_research(title: &str, goal: &str) -> bool {
    found(re!(r"^research(?-u:\b)|^מחקר"), title.trim()) && found(re!(r"research only|no code|רק מחקר"), goal)
}

/// Whether a task's own path is a plain relative one inside the allowed paths.
pub fn own_path_fits(path: &str, allowed: &[String]) -> bool {
    valid_code_path(path) && crate::automerge_policy::allows(&path.replace('*', "x"), allowed)
}
