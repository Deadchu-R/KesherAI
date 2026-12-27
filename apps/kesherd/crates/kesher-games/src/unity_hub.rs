//! What unity-hub.ts reads and makes without Unity (K139): the editors Unity Hub installed and their templates, the
//! argument lists that make and open a project, compiler lines and `Packages/manifest.json`: change them together
//! (`tests/games_unity_fast.rs` replays what the TypeScript writes). Nothing is started here.

use std::fs;
use std::path::{Path, PathBuf};

use grep_matcher::{Captures, Matcher};
use grep_regex::RegexMatcher;

use super::unreal_checks::pretty;
use kesher_core::json::Value;

macro_rules! pattern {
    ($p:literal) => {{
        static RE: std::sync::OnceLock<Option<grep_regex::RegexMatcher>> = std::sync::OnceLock::new();
        RE.get_or_init(|| grep_regex::RegexMatcherBuilder::new().build($p).ok()).as_ref()
    }};
}
pub(super) use pattern;

/// The groups of the first match (a group that took no part is empty).
pub(super) fn groups<'a>(re: Option<&RegexMatcher>, text: &'a str) -> Option<Vec<&'a str>> {
    let re = re?;
    let mut caps = re.new_captures().ok()?;
    re.captures(text.as_bytes(), &mut caps).ok()?.then_some(())?;
    Some((0..caps.len()).map(|i| caps.get(i).map_or("", |m| &text[m.start()..m.end()])).collect())
}

/// One project template.
#[derive(Debug, Clone, PartialEq)]
pub struct Template {
    /// Its package id.
    pub id: String,
    /// Its version from the file name, or empty.
    pub version: String,
    /// The `.tgz` file.
    pub file: String,
    /// `urp`, `2d`, `3d` or `other`.
    pub kind: &'static str,
}

/// One installed editor.
#[derive(Debug, Clone, PartialEq)]
pub struct Editor {
    /// Such as `6000.6.8f1`.
    pub version: String,
    /// The editor program.
    pub exe: String,
    /// Its templates and the user's own Hub templates.
    pub templates: Vec<Template>,
}

/// Where to look: `platform` is Node's name (`win32`, `darwin`, `linux`).
#[derive(Debug, Clone)]
pub struct Places<'a> {
    pub platform: &'a str,
    pub home: PathBuf,
    /// `APPDATA`.
    pub app_data: Option<String>,
    /// `XDG_CONFIG_HOME`.
    pub config_home: Option<String>,
    /// `ProgramFiles`.
    pub program_files: Option<String>,
}

fn show(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn or(v: &Option<String>, d: PathBuf) -> PathBuf {
    v.as_deref().filter(|s| !s.is_empty()).map_or(d, PathBuf::from)
}

fn json_file(path: &Path) -> Option<Value> {
    Value::parse(&String::from_utf8_lossy(&fs::read(path).ok()?))
}

/// Unity Hub's own settings folder.
pub fn hub_config_dir(places: &Places<'_>) -> PathBuf {
    let home = &places.home;
    match places.platform {
        "win32" => or(&places.app_data, home.join("AppData").join("Roaming")).join("UnityHub"),
        "darwin" => home.join("Library").join("Application Support").join("UnityHub"),
        _ => or(&places.config_home, home.join(".config")).join("UnityHub"),
    }
}

/// The folders Unity Hub installs editors into: the default one and the "secondary install path".
pub fn editor_roots(places: &Places<'_>) -> Vec<PathBuf> {
    let mut roots = vec![match places.platform {
        "win32" => or(&places.program_files, PathBuf::from("C:\\Program Files")).join("Unity").join("Hub").join("Editor"),
        "darwin" => PathBuf::from("/Applications/Unity/Hub/Editor"),
        _ => places.home.join("Unity").join("Hub").join("Editor"),
    }];
    if let Some(Value::Str(second)) = json_file(&hub_config_dir(places).join("secondaryInstallPath.json")) {
        let second = PathBuf::from(second.trim());
        if !second.as_os_str().is_empty() && !roots.contains(&second) {
            roots.push(second);
        }
    }
    roots
}

fn editor_exe(folder: &Path, platform: &str) -> PathBuf {
    match platform {
        "win32" => folder.join("Editor").join("Unity.exe"),
        "darwin" => folder.join("Unity.app").join("Contents").join("MacOS").join("Unity"),
        _ => folder.join("Editor").join("Unity"),
    }
}

fn templates_dir(exe: &Path, platform: &str) -> PathBuf {
    let parent = exe.parent().unwrap_or(exe);
    let base = if platform == "darwin" { parent.parent().unwrap_or(parent).join("Resources") } else { parent.join("Data").join("Resources") };
    base.join("PackageManager").join("ProjectTemplates")
}

/// Editors the user added to Hub by hand: `(version, program)`.
pub fn manual_editors(places: &Places<'_>) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for name in ["editors-v2.json", "editors.json"] {
        let Some(data) = json_file(&hub_config_dir(places).join(name)) else { continue };
        let rows: Vec<&Value> = match (data.get("data"), &data) {
            (Some(Value::Arr(rows)), _) | (_, Value::Arr(rows)) => rows.iter().collect(),
            (_, Value::Obj(fields)) => fields.iter().map(|f| &f.1).collect(),
            _ => Vec::new(),
        };
        for row in rows {
            let places_of: Vec<&Value> = match row.get("location") {
                Some(Value::Arr(all)) => all.iter().collect(),
                Some(one) => vec![one],
                None => Vec::new(),
            };
            for exe in places_of.into_iter().filter_map(Value::as_str).filter(|e| !e.is_empty()) {
                let separator = |c: char| c == '/' || (places.platform == "win32" && c == '\\');
                let version = row.get("version").and_then(Value::as_str).or_else(|| exe.split(separator).find(|part| groups(pattern!(r"^[0-9]{4}\.[0-9]+\.[0-9]+[abfp][0-9]+"), part).is_some()));
                if let Some(v) = version.filter(|v| (3..=30).contains(&v.len()) && v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')) {
                    out.push((v.to_string(), exe.to_string()));
                }
            }
        }
    }
    out
}

fn template_kind(id: &str) -> &'static str {
    let is = |re: Option<&RegexMatcher>| groups(re, id).is_some();
    if is(pattern!(r"\.(2d-urp|universal-2d|urp-2d)")) || is(pattern!(r"\.2d($|[-.])")) {
        "2d"
    } else if is(pattern!(r"\.(urp|universal)")) {
        "urp"
    } else if is(pattern!(r"\.3d($|[-.])")) {
        "3d"
    } else {
        "other"
    }
}

/// The `com.unity.template.*.tgz` files of a folder, by name.
pub fn templates_in(dir: &Path) -> Vec<Template> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut names: Vec<String> = entries.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    names.sort();
    names
        .iter()
        .filter_map(|f| {
            let m = groups(pattern!(r"(?i)^(com\.unity\.template\.[a-z0-9.-]+?)(?:-([0-9]+\.[0-9]+\.[0-9]+[A-Za-z0-9_.-]*))?\.tgz$"), f)?;
            Some(Template { id: m[1].to_string(), version: m[2].to_string(), file: show(&dir.join(f)), kind: template_kind(m[1]) })
        })
        .collect()
}

/// Compares versions such as `6000.6.8f1` and `2022.3.10f1`.
pub fn compare_versions(a: &str, b: &str) -> std::cmp::Ordering {
    let parts = |v: &str| v.split(['.', 'a', 'b', 'f', 'p']).map(|x| x.chars().take_while(char::is_ascii_digit).collect::<String>().parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
    let (mut a, mut b) = (parts(a), parts(b));
    let len = a.len().max(b.len());
    a.resize(len, 0);
    b.resize(len, 0);
    a.cmp(&b)
}

/// Every editor Hub installed (or the user located), newest first, with its templates.
pub fn find_editors(places: &Places<'_>) -> Vec<Editor> {
    let mut found: Vec<(String, PathBuf)> = Vec::new();
    for root in editor_roots(places) {
        let Ok(entries) = fs::read_dir(&root) else { continue };
        let mut names: Vec<String> = entries.flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
        names.sort();
        for v in names {
            let exe = editor_exe(&root.join(&v), places.platform);
            if groups(pattern!(r"^[0-9]{4}\.[0-9]+\.[0-9]+"), &v).is_some() && exe.exists() && !found.iter().any(|f| f.0 == v) {
                found.push((v, exe));
            }
        }
    }
    for (v, exe) in manual_editors(places) {
        if !found.iter().any(|f| f.0 == v) && Path::new(&exe).exists() {
            found.push((v, PathBuf::from(exe)));
        }
    }
    let own = templates_in(&hub_config_dir(places).join("Templates"));
    let mut editors: Vec<Editor> = found
        .into_iter()
        .map(|(version, exe)| {
            let mut templates = templates_in(&templates_dir(&exe, places.platform));
            templates.extend(own.iter().cloned());
            Editor { version, exe: show(&exe), templates }
        })
        .collect();
    editors.sort_by(|a, b| compare_versions(&b.version, &a.version));
    editors
}

/// The template for `want`: a full id, `urp`, `2d` or `3d`; the empty one of the kind first, newest first.
pub fn pick_template<'a>(templates: &'a [Template], want: &str) -> Option<&'a Template> {
    let newest = |keep: &dyn Fn(&Template) -> bool| {
        let version = |t: &Template| if t.version.is_empty() { "0".to_string() } else { t.version.clone() };
        // The first of equal versions, as a stable sort gives.
        templates.iter().filter(|t| keep(t)).reduce(|best, t| if compare_versions(&version(t), &version(best)).is_gt() { t } else { best })
    };
    if want.starts_with("com.unity.template.") {
        return newest(&|t| t.id == want);
    }
    let kind = if want == "2d" || want == "3d" { want } else { "urp" };
    let preferred = |id: &str| match kind {
        "urp" => id.contains("urp-blank"),
        "2d" => id.contains("2d-urp") || id.contains("universal-2d"),
        _ => id.ends_with(".3d"),
    };
    newest(&|t| t.kind == kind && preferred(&t.id)).or_else(|| newest(&|t| t.kind == kind))
}

/// A path as one process argument: no trailing slash or backslash, a drive root kept.
pub fn arg_path(path: &str) -> String {
    let trimmed = path.trim_end_matches(['\\', '/']);
    let drive = trimmed.len() == 2 && trimmed.ends_with(':') && trimmed.starts_with(|c: char| c.is_ascii_alphabetic());
    if drive {
        format!("{trimmed}\\")
    } else if trimmed.is_empty() {
        path.to_string()
    } else {
        trimmed.to_string()
    }
}

fn log_path(folder: &str, name: &str) -> String {
    let windows = folder.contains('\\') || (folder.as_bytes().get(1) == Some(&b':') && folder.starts_with(|c: char| c.is_ascii_alphabetic()));
    let (folder, sep) = if windows { (folder.replace('/', "\\"), '\\') } else { (folder.to_string(), '/') };
    format!("{}{sep}Logs{sep}{name}", folder.trim_end_matches(sep))
}

/// The arguments that make a project from a template in one batch run.
pub fn create_project_args(dir: &str, template: &str) -> Vec<String> {
    let d = arg_path(dir);
    let log = log_path(&d, "init.log");
    ["-batchmode", "-nographics", "-quit", "-createProject", &d, "-cloneFromTemplate", &arg_path(template), "-logFile", &log].map(String::from).to_vec()
}

/// The arguments of the warm batch editor that connects back on `port`.
pub fn warm_editor_args(project: &str, port: u16, token: &str) -> Vec<String> {
    let d = arg_path(project);
    let log = log_path(&d, "kesher-warm.log");
    ["-batchmode", "-projectPath", &d, "-logFile", &log, &format!("--kesher-port={port}"), &format!("--kesher-token={token}")].map(String::from).to_vec()
}

/// The compiler's errors and warnings in a log, each once, errors first: objects of `file`, `line`, `column`,
/// `severity`, `code` and `message`.
pub fn compiler_messages(log: &str, max: usize) -> Vec<Value> {
    let mut seen: Vec<(String, String, String, String)> = Vec::new();
    let (mut errors, mut warnings) = (Vec::new(), Vec::new());
    for raw in log.split('\n') {
        let line = raw.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
        let Some(m) = groups(pattern!(r"^(.+?)\(([0-9]+),([0-9]+)\):\s+(error|warning)\s+(CS[0-9]+):\s+(.+)$"), line) else { continue };
        let key = (m[1].to_string(), m[2].to_string(), m[3].to_string(), m[5].to_string());
        if seen.contains(&key) {
            continue;
        }
        seen.push(key);
        let number = |s: &str| Value::number(s.parse().unwrap_or(0.0));
        let fields = [("file", Value::text(m[1].replace('\\', "/"))), ("line", number(m[2])), ("column", number(m[3])), ("severity", Value::text(m[4])), ("code", Value::text(m[5])), ("message", Value::text(kesher_core::engines::js::head(m[6], 400)))];
        let list = if m[4] == "error" { &mut errors } else { &mut warnings };
        list.push(Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
    }
    errors.append(&mut warnings);
    errors.truncate(max);
    errors
}

/// The Unity version a project was last opened with.
pub fn project_editor_version(project: &Path) -> Option<String> {
    let text = fs::read(project.join("ProjectSettings").join("ProjectVersion.txt")).ok()?;
    let text = String::from_utf8_lossy(&text);
    groups(pattern!(r"m_EditorVersion:\s*(\S+)"), &text).map(|m| m[1].to_string())
}

/// A package id with an optional version: `(id, version or empty)`.
pub fn parse_package_ref(reference: &str) -> Option<(String, String)> {
    let m = groups(pattern!(r"^([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+){1,6})(?:@([A-Za-z0-9_.+-]{1,40}))?$"), reference.trim())?;
    Some((m[1].to_string(), m[2].to_string()))
}

/// `Packages/manifest.json` with a package added; one already there keeps its version unless one is given.
pub fn add_to_manifest(manifest: &str, id: &str, version: &str) -> Result<String, String> {
    let bad = "Packages/manifest.json is not a manifest.";
    let Some(Value::Obj(mut data)) = Value::parse(manifest) else { return Err(bad.to_string()) };
    let at = data.iter().position(|f| f.0 == "dependencies").unwrap_or_else(|| {
        data.push(("dependencies".to_string(), Value::Obj(Vec::new())));
        data.len() - 1
    });
    if data[at].1 == Value::Null {
        data[at].1 = Value::Obj(Vec::new());
    }
    let Value::Obj(deps) = &mut data[at].1 else { return Err(bad.to_string()) };
    let there = deps.iter().position(|f| f.0 == id);
    match (version.is_empty(), there) {
        (false, Some(i)) => deps[i].1 = Value::text(version),
        (false, None) => deps.push((id.to_string(), Value::text(version))),
        (true, Some(_)) => {}
        (true, None) => return Err(format!("Give a version for {id} (e.g. {id}@1.0.0), or add it while Unity is open.")),
    }
    let mut out = String::new();
    pretty(&Value::Obj(data), 0, &mut out);
    // Two spaces, as Unity writes it: a tab is only ever indentation (strings escape theirs).
    Ok(out.replace('\t', "  ") + "\n")
}
