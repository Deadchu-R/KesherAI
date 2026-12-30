//! Known engine bugs, checked before a build and fixed in the project when a setting avoids them
//! (packages/core/src/known-issues.ts). Nothing calls this yet; the app keeps its own path when kesherd is off.
//! Disk, the clock and the list on GitHub sit behind [`ProjectFiles`] and [`IssueSource`], so tests use fakes.

use std::path::Path;

use crate::json::Value;

/// Where the list of issues is refreshed from (the caller fetches it; this module never touches the network).
pub const REMOTE: &str = "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/docs/known-issues.json";

/// What the model is told to do around builds (all engines).
pub const BUILD_RESEARCH_NOTE: &str = "Before the first build for a platform with an engine version in this chat, use web_search for known problems with that exact version and platform (e.g. \"Unreal 5.8.2 Android Vulkan crash\", \"Unity 6000.2 Android build error\") and tell the user anything that applies. When a game crashes or a build fails, search the exact error line (in quotes) before changing anything, and prefer the documented fix.";

const DAY_MS: f64 = 86_400_000.0;

/// The .ini setting that triggers an issue, with the values that are bad.
#[derive(Debug, Clone, PartialEq)]
pub struct Check {
    pub file: String,
    pub section: String,
    pub name: String,
    pub bad: Vec<String>,
}

/// One known issue. `from` is inclusive, `until` exclusive (the fixed version); "" = open.
#[derive(Debug, Clone, PartialEq)]
pub struct KnownIssue {
    pub id: String,
    /// `"unreal"` or `"unity"`.
    pub engine: String,
    pub from: String,
    pub until: String,
    /// Empty = all platforms.
    pub platforms: Vec<String>,
    /// GPU families; `None` = all.
    pub gpus: Option<Vec<String>>,
    pub title: String,
    pub source: String,
    pub check: Check,
    /// The value that avoids it, or `None` when only a warning is possible.
    pub fix: Option<String>,
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

/// The issues known when this version was released.
pub fn builtin_issues() -> Vec<KnownIssue> {
    vec![
        KnownIssue {
            id: "UE-396689".into(),
            engine: "unreal".into(),
            from: "5.8.0".into(),
            until: "5.8.4".into(),
            platforms: strings(&["android", "ios"]),
            gpus: None,
            title: "Shared shader library misses shaders on Android Vulkan (the game quits right after the logo) and breaks materials on Metal".into(),
            source: "https://forums.unrealengine.com/t/5-8-2-bsharematerialshadercode-missing-shader-resource-for-hash-fatal-on-android-vulkan-global-shadermap-all-materials-break-on-ios-metal-worked-in-5-7-4/2763737".into(),
            check: Check {
                file: "Config/DefaultGame.ini".into(),
                section: "[/Script/UnrealEd.ProjectPackagingSettings]".into(),
                name: "bShareMaterialShaderCode".into(),
                bad: strings(&["True", "true", "1"]),
            },
            fix: Some("False".into()),
        },
        KnownIssue {
            id: "kesher-mobile-ldr-vulkan".into(),
            engine: "unreal".into(),
            from: "5.8.0".into(),
            until: String::new(),
            platforms: strings(&["android"]),
            gpus: None,
            title: "Mobile HDR off: Android Vulkan stops at start with 'Null Unordered Access View … FMobileBasePassUniformParameters' (found on a OnePlus 13, Android 16)".into(),
            source: "https://github.com/Deadchu-R/KesherAI/blob/main/docs/known-issues.json".into(),
            check: Check {
                file: "Config/DefaultEngine.ini".into(),
                section: "[/Script/Engine.RendererSettings]".into(),
                name: "r.MobileHDR".into(),
                bad: strings(&["False", "false", "0"]),
            },
            fix: Some("True".into()),
        },
    ]
}

fn str_list(v: &[String]) -> Value {
    Value::Arr(v.iter().map(Value::text).collect())
}

impl KnownIssue {
    /// The issue as the TypeScript writes it (`gpus` and `fix` only when set).
    pub fn to_value(&self) -> Value {
        let text = |k: &str, v: &str| (k.to_string(), Value::text(v));
        let mut m = vec![text("id", &self.id), text("engine", &self.engine), text("from", &self.from), text("until", &self.until), ("platforms".to_string(), str_list(&self.platforms))];
        if let Some(g) = &self.gpus {
            m.push(("gpus".to_string(), str_list(g)));
        }
        m.push(text("title", &self.title));
        m.push(text("source", &self.source));
        let check = Value::Obj(vec![text("file", &self.check.file), text("section", &self.check.section), text("key", &self.check.name), ("bad".to_string(), str_list(&self.check.bad))]);
        m.push(("check".to_string(), check));
        if let Some(f) = &self.fix {
            m.push(text("fix", f));
        }
        Value::Obj(m)
    }

    /// A list entry read from outside, kept only when it passes the TypeScript's `valid` check: known engine, a title, a
    /// `Config/` file without `..`, a key, a `bad` list and string-only `gpus`. Other fields default when missing.
    pub fn from_value(v: &Value) -> Option<KnownIssue> {
        let s = |x: &Value, k: &str| x.get(k).and_then(Value::as_str).map(str::to_string);
        let id = s(v, "id")?;
        let engine = s(v, "engine").filter(|e| e == "unreal" || e == "unity")?;
        let title = s(v, "title")?;
        let check = v.get("check")?;
        let file = s(check, "file")?;
        if file.split(['/', '\\']).any(|p| p == "..") || !file.starts_with("Config/") {
            return None;
        }
        let name = s(check, "key")?;
        let Some(Value::Arr(bad)) = check.get("bad") else { return None };
        let list = |x: Option<&Value>| match x {
            Some(Value::Arr(a)) => Some(a.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>()),
            _ => None,
        };
        let gpus = match v.get("gpus") {
            None => None,
            Some(Value::Arr(a)) if a.iter().all(|g| g.as_str().is_some()) => list(v.get("gpus")),
            Some(_) => return None,
        };
        Some(KnownIssue {
            id,
            engine,
            from: s(v, "from").unwrap_or_default(),
            until: s(v, "until").unwrap_or_default(),
            platforms: list(v.get("platforms")).unwrap_or_default(),
            gpus,
            title,
            source: s(v, "source").unwrap_or_default(),
            check: Check { file, section: s(check, "section").unwrap_or_default(), name, bad: bad.iter().filter_map(Value::as_str).map(str::to_string).collect() },
            fix: s(v, "fix"),
        })
    }
}

/// Compares dotted versions ("5.8.2" vs "5.8.10"): negative, zero or positive.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let parts = |t: &str| -> Vec<f64> { t.split(|c: char| c == '.' || c == '-' || c.is_ascii_alphabetic()).map(|n| js_ws_trim(n).parse::<f64>().ok().filter(|x| !x.is_nan()).unwrap_or(0.0)).collect() };
    let (x, y) = (parts(a), parts(b));
    for i in 0..x.len().max(y.len()) {
        let d = x.get(i).copied().unwrap_or(0.0) - y.get(i).copied().unwrap_or(0.0);
        if d != 0.0 {
            return d;
        }
    }
    0.0
}

/// Whether an issue applies to this engine version and platform.
pub fn applies(issue: &KnownIssue, engine: &str, version: &str, platform: &str, gpus: &[String]) -> bool {
    if issue.engine != engine {
        return false;
    }
    if let Some(own) = &issue.gpus {
        if !own.is_empty() && !gpus.is_empty() && !own.iter().any(|g| gpus.contains(g)) {
            return false;
        }
    }
    if !issue.platforms.is_empty() && !issue.platforms.iter().any(|p| p == platform) {
        return false;
    }
    if !issue.from.is_empty() && compare_versions(version, &issue.from) < 0.0 {
        return false;
    }
    if !issue.until.is_empty() && compare_versions(version, &issue.until) >= 0.0 {
        return false;
    }
    true
}

fn is_js_ws(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

fn js_ws_trim(s: &str) -> &str {
    s.trim_matches(is_js_ws)
}

/// `text.split(/\r?\n/)`: a `\r` stays when no `\n` follows it.
fn lines(text: &str) -> Vec<String> {
    let parts: Vec<&str> = text.split('\n').collect();
    let last = parts.len() - 1;
    parts.iter().enumerate().map(|(i, l)| if i < last { l.strip_suffix('\r').unwrap_or(l) } else { l }.to_string()).collect()
}

/// `/^\[.*\]$/` on a trimmed line (`.` does not match line breaks).
fn is_header(l: &str) -> bool {
    l.len() >= 2 && l.starts_with('[') && l.ends_with(']') && !l[1..l.len() - 1].contains(['\n', '\r', '\u{2028}', '\u{2029}'])
}

/// Reads one setting of one .ini section (`None` when missing).
pub fn ini_value(text: &str, section: &str, name: &str) -> Option<String> {
    let mut in_section = false;
    for raw in lines(text) {
        let l = js_ws_trim(&raw);
        if is_header(l) {
            in_section = l == section;
        } else if in_section && js_ws_trim(l.split('=').next().unwrap_or("")) == name {
            let from = l.find('=').map_or(0, |i| i + 1);
            return Some(js_ws_trim(&l[from..]).to_string());
        }
    }
    None
}

/// Sets one setting of one .ini section, adding the setting or the section when missing.
pub fn set_ini_key(text: &str, section: &str, name: &str, value: &str) -> String {
    let mut ls = lines(text);
    let Some(start) = ls.iter().position(|l| js_ws_trim(l) == section) else {
        return format!("{}\n\n{section}\n{name}={value}\n", text.trim_end_matches(is_js_ws));
    };
    let end = ls.iter().skip(start + 1).position(|l| is_header(js_ws_trim(l))).map_or(ls.len(), |i| i + start + 1);
    let line = format!("{name}={value}");
    match (start + 1..end).find(|&i| js_ws_trim(ls[i].split('=').next().unwrap_or("")) == name) {
        Some(at) => ls[at] = line,
        None => ls.insert(start + 1, line),
    }
    ls.join("\n")
}

/// Where the list comes from: a cache file and GitHub. Implemented by the caller.
pub trait IssueSource {
    /// The cache file's text (`None` when there is none).
    fn read_cache(&self) -> Option<String>;
    /// Writes the cache file (creating its folder).
    fn write_cache(&self, text: &str) -> Result<(), String>;
    /// The body of the list on GitHub (`None` when offline or not OK).
    fn fetch(&self) -> Option<String>;
    /// Milliseconds since 1970.
    fn now_ms(&self) -> f64;
}

/// The built-in issues plus the list on GitHub (refreshed at most once a day, kept in the cache; offline, the last copy is used).
pub fn known_issues(source: &dyn IssueSource) -> Vec<KnownIssue> {
    let mut all = builtin_issues();
    let items = |v: Option<&Value>| match v {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    };
    let mut remote: Vec<Value> = Vec::new();
    let cached = source.read_cache().map(|t| Value::parse(&t));
    // A cache file that is not JSON: the built-in list only.
    if !matches!(cached, Some(None)) {
        let cached = cached.flatten();
        let at = cached.as_ref().and_then(|c| c.get("at")).and_then(Value::as_f64).unwrap_or(f64::NAN);
        let old = || items(cached.as_ref().and_then(|c| c.get("issues")));
        if cached.is_some() && source.now_ms() - at < DAY_MS {
            remote = old();
        } else if let Some(body) = source.fetch() {
            if let Some(j) = Value::parse(&body) {
                remote = items(j.get("issues"));
                let stored = Value::Obj(vec![("at".to_string(), Value::number(source.now_ms())), ("issues".to_string(), Value::Arr(remote.clone()))]);
                let _ = source.write_cache(&stored.write());
            }
        } else if cached.is_some() {
            remote = old();
        }
    }
    for i in remote.iter().filter_map(KnownIssue::from_value) {
        match all.iter().position(|k| k.id == i.id) {
            Some(at) => all[at] = i,
            None => all.push(i),
        }
    }
    all
}

/// Reads and writes files under a project folder. Implemented by the caller.
pub trait ProjectFiles {
    /// The text of `rel` under `dir` (`None` when it does not exist).
    fn read(&self, dir: &str, rel: &str) -> Result<Option<String>, String>;
    /// Writes `rel` under `dir`.
    fn write(&self, dir: &str, rel: &str, text: &str) -> Result<(), String>;
}

/// [`ProjectFiles`] on the real disk.
pub struct DiskFiles;

impl ProjectFiles for DiskFiles {
    fn read(&self, dir: &str, rel: &str) -> Result<Option<String>, String> {
        let file = Path::new(dir).join(rel);
        if !file.exists() {
            return Ok(None);
        }
        std::fs::read_to_string(file).map(Some).map_err(|e| e.to_string())
    }

    fn write(&self, dir: &str, rel: &str, text: &str) -> Result<(), String> {
        std::fs::write(Path::new(dir).join(rel), text).map_err(|e| e.to_string())
    }
}

/// Checks a project against the known issues for this build and fixes what a setting fixes (a backup of each changed
/// file is kept next to it).
///
/// Returns one line per issue found: fixed, or a warning.
pub fn preflight(files: &dyn ProjectFiles, project_dir: &str, engine: &str, version: &str, platform: &str, issues: &[KnownIssue], gpus: &[String]) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for issue in issues.iter().filter(|i| applies(i, engine, version, platform, gpus)) {
        let c = &issue.check;
        let text = files.read(project_dir, &c.file)?.unwrap_or_default();
        let Some(now) = ini_value(&text, &c.section, &c.name).filter(|n| c.bad.contains(n)) else { continue };
        let Some(fix) = &issue.fix else {
            out.push(format!("Known issue {} ({}): {}={} in {}. Not changed automatically; see {}", issue.id, issue.title, c.name, now, c.file, issue.source));
            continue;
        };
        let backup = format!("{}.kesher-backup", c.file);
        if files.read(project_dir, &backup)?.is_none() {
            files.write(project_dir, &backup, &text)?;
        }
        files.write(project_dir, &c.file, &set_ini_key(&text, &c.section, &c.name, fix))?;
        out.push(format!("Avoided known issue {}: {}. Set {}={} in {} (was {}; backup kept). Source: {}", issue.id, issue.title, c.name, fix, c.file, now, issue.source));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    struct Mem(RefCell<BTreeMap<String, String>>);

    impl ProjectFiles for Mem {
        fn read(&self, _: &str, rel: &str) -> Result<Option<String>, String> {
            Ok(self.0.borrow().get(rel).cloned())
        }
        fn write(&self, _: &str, rel: &str, text: &str) -> Result<(), String> {
            self.0.borrow_mut().insert(rel.into(), text.into());
            Ok(())
        }
    }

    struct Fake {
        cache: Option<String>,
        body: Option<String>,
        now: f64,
        written: RefCell<Option<String>>,
    }

    impl IssueSource for Fake {
        fn read_cache(&self) -> Option<String> {
            self.cache.clone()
        }
        fn write_cache(&self, text: &str) -> Result<(), String> {
            *self.written.borrow_mut() = Some(text.into());
            Ok(())
        }
        fn fetch(&self) -> Option<String> {
            self.body.clone()
        }
        fn now_ms(&self) -> f64 {
            self.now
        }
    }

    const REMOTE_ISSUE: &str = r#"{"id":"r1","engine":"unity","title":"t","check":{"file":"Config/A.ini","section":"[S]","key":"k","bad":["1"]}}"#;

    #[test]
    fn versions_compare_numerically() {
        assert!(compare_versions("5.8.2", "5.8.10") < 0.0);
        assert_eq!(compare_versions("5.8", "5.8.0"), 0.0);
    }

    #[test]
    fn stale_cache_is_refreshed_and_offline_keeps_the_old_copy() {
        let cache = format!(r#"{{"at":0,"issues":[{REMOTE_ISSUE}]}}"#);
        let body = r#"{"issues":[]}"#;
        let fresh = Fake { cache: Some(cache.clone()), body: Some(body.into()), now: DAY_MS + 1.0, written: RefCell::new(None) };
        assert_eq!(known_issues(&fresh).len(), 2);
        assert!(fresh.written.borrow().as_ref().is_some_and(|w| w.contains(r#""issues":[]"#)));
        let offline = Fake { cache: Some(cache), body: None, now: DAY_MS + 1.0, written: RefCell::new(None) };
        assert_eq!(known_issues(&offline).len(), 3);
    }

    #[test]
    fn preflight_fixes_once_and_keeps_a_backup() {
        let ini = "[/Script/Engine.RendererSettings]\nr.MobileHDR=False\n";
        let files = Mem(RefCell::new(BTreeMap::from([("Config/DefaultEngine.ini".to_string(), ini.to_string())])));
        let out = preflight(&files, "p", "unreal", "5.8.1", "android", &builtin_issues(), &[]).unwrap();
        assert_eq!(out.len(), 1);
        assert_eq!(files.0.borrow()["Config/DefaultEngine.ini.kesher-backup"], ini);
        assert!(files.0.borrow()["Config/DefaultEngine.ini"].contains("r.MobileHDR=True"));
    }
}
