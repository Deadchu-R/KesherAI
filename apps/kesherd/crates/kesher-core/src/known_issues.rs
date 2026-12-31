//! Build issue matching, cache refresh, and project INI fixes.

use std::fs;
use std::io;
use std::path::Path;
use std::sync::LazyLock;

use kesher_base::{
    js,
    json::{as_javascript, Value},
};

/// The issue records shipped with this release, in their original property order.
pub static BUILTIN_ISSUES: LazyLock<Vec<Value>> = LazyLock::new(|| {
    let Value::Arr(issues) = Value::parse(BUILTIN_JSON).expect("built-in issue JSON") else {
        unreachable!("built-in issues are an array");
    };
    issues
});

const BUILTIN_JSON: &str = r#"[
  {
    "id": "UE-396689",
    "engine": "unreal",
    "from": "5.8.0",
    "until": "5.8.4",
    "platforms": ["android", "ios"],
    "title": "Shared shader library misses shaders on Android Vulkan (the game quits right after the logo) and breaks materials on Metal",
    "source": "https://forums.unrealengine.com/t/5-8-2-bsharematerialshadercode-missing-shader-resource-for-hash-fatal-on-android-vulkan-global-shadermap-all-materials-break-on-ios-metal-worked-in-5-7-4/2763737",
    "check": {"file": "Config/DefaultGame.ini", "section": "[/Script/UnrealEd.ProjectPackagingSettings]", "key": "bShareMaterialShaderCode", "bad": ["True", "true", "1"]},
    "fix": "False"
  },
  {
    "id": "kesher-mobile-ldr-vulkan",
    "engine": "unreal",
    "from": "5.8.0",
    "until": "",
    "platforms": ["android"],
    "title": "Mobile HDR off: Android Vulkan stops at start with 'Null Unordered Access View … FMobileBasePassUniformParameters' (found on a OnePlus 13, Android 16)",
    "source": "https://github.com/Deadchu-R/KesherAI/blob/main/docs/known-issues.json",
    "check": {"file": "Config/DefaultEngine.ini", "section": "[/Script/Engine.RendererSettings]", "key": "r.MobileHDR", "bad": ["False", "false", "0"]},
    "fix": "True"
  }
]"#;

/// What the model is told to do around builds.
pub const BUILD_RESEARCH_NOTE: &str = r#"Before the first build for a platform with an engine version in this chat, use web_search for known problems with that exact version and platform (e.g. "Unreal 5.8.2 Android Vulkan crash", "Unity 6000.2 Android build error") and tell the user anything that applies. When a game crashes or a build fails, search the exact error line (in quotes) before changing anything, and prefer the documented fix."#;

const REMOTE: &str = "https://raw.githubusercontent.com/Deadchu-R/KesherAI/main/docs/known-issues.json";
const DAY_MS: f64 = 86_400_000.0;

/// Returns the first nonzero difference between dotted version components.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let separator = |ch: char| ch == '.' || ch == '-' || ch.is_ascii_alphabetic();
    let mut x = a.split(separator);
    let mut y = b.split(separator);
    loop {
        let (left, right) = (x.next(), y.next());
        if left.is_none() && right.is_none() {
            return 0.0;
        }
        let component = |part: Option<&str>| {
            part.and_then(|part| js::trim(part).parse::<f64>().ok())
                .unwrap_or(0.0)
        };
        let diff = component(left) - component(right);
        if diff != 0.0 && !diff.is_nan() {
            return diff;
        }
    }
}

fn string<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

/// Checks engine, GPU, platform, and the inclusive/exclusive version bounds.
pub fn applies(
    issue: &Value,
    engine: &str,
    version: &str,
    platform: &str,
    gpus: &[&str],
) -> io::Result<bool> {
    if string(issue, "engine") != Some(engine) {
        return Ok(false);
    }
    if let Some(Value::Arr(families)) = issue.get("gpus") {
        if !families.is_empty()
            && !gpus.is_empty()
            && !families.iter().any(|gpu| gpu.as_str().is_some_and(|gpu| gpus.contains(&gpu)))
        {
            return Ok(false);
        }
    }
    let on_platform = match issue.get("platforms") {
        Some(Value::Arr(platforms)) => {
            platforms.is_empty() || platforms.iter().any(|item| item.as_str() == Some(platform))
        }
        Some(Value::Str(platforms)) => platforms.is_empty() || platforms.contains(platform),
        Some(value) if *value != Value::Null && !value.get("length").is_some_and(as_javascript) => {
            true
        }
        _ => return Err(invalid_data("invalid issue platforms")),
    };
    if !on_platform {
        return Ok(false);
    }
    let bound = |key| {
        issue.get(key).filter(|value| as_javascript(value)).map_or(Ok(""), |value| {
            value.as_str().ok_or_else(|| invalid_data("invalid issue version bound"))
        })
    };
    let from = bound("from")?;
    if !from.is_empty() && compare_versions(version, from) < 0.0 {
        return Ok(false);
    }
    let until = bound("until")?;
    Ok(until.is_empty() || compare_versions(version, until) < 0.0)
}

fn ini_lines(text: &str) -> impl Iterator<Item = &str> {
    text.split_inclusive('\n')
        .map(|line| {
            line.strip_suffix('\n')
                .map_or(line, |line| line.strip_suffix('\r').unwrap_or(line))
        })
        .chain(text.ends_with('\n').then_some(""))
}

fn section_header(line: &str) -> bool {
    line.starts_with('[')
        && line.ends_with(']')
        && !line.contains(['\r', '\u{2028}', '\u{2029}'])
}

fn ini_key(line: &str) -> &str {
    js::trim(line.split_once('=').map_or(line, |(key, _)| key))
}

/// Reads the first matching INI key. A bare key returns the trimmed line.
pub fn ini_value<'a>(text: &'a str, section: &str, key: &str) -> Option<&'a str> {
    let mut in_section = false;
    for line in ini_lines(text).map(js::trim) {
        if section_header(line) {
            in_section = line == section;
        } else if in_section && ini_key(line) == key {
            return Some(js::trim(line.split_once('=').map_or(line, |(_, value)| value)));
        }
    }
    None
}

fn set_ini_key(text: &str, section: &str, key: &str, value: &str) -> String {
    let mut lines: Vec<_> = ini_lines(text).collect();
    let assignment = format!("{key}={value}");
    let Some(start) = lines.iter().position(|line| js::trim(line) == section) else {
        return format!("{}\n\n{section}\n{assignment}\n", text.trim_end_matches(js::js_space));
    };
    let at = lines.iter()
        .skip(start + 1)
        .take_while(|line| !section_header(js::trim(line)))
        .position(|line| ini_key(line) == key);
    if let Some(offset) = at {
        lines[start + 1 + offset] = &assignment;
    } else {
        lines.insert(start + 1, &assignment);
    }
    lines.join("\n")
}

fn valid(issue: &Value) -> bool {
    let Some(check) = issue.get("check") else {
        return false;
    };
    let Some(file) = string(check, "file") else {
        return false;
    };
    string(issue, "id").is_some()
        && matches!(string(issue, "engine"), Some("unreal" | "unity"))
        && string(issue, "title").is_some()
        && file.starts_with("Config/")
        && !file.split(['/', '\\']).any(|part| part == "..")
        && string(check, "key").is_some()
        && matches!(check.get("bad"), Some(Value::Arr(_)))
        && match issue.get("gpus") {
            None => true,
            Some(Value::Arr(gpus)) => gpus.iter().all(|gpu| gpu.as_str().is_some()),
            _ => false,
        }
}

fn invalid_data(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_utf8(path: &Path) -> io::Result<String> {
    fs::read(path).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

fn cached_number(value: &Value) -> f64 {
    match value {
        Value::Null | Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        Value::Str(text) if js::trim(text).is_empty() => 0.0,
        Value::Str(text) => js::trim(text).parse().unwrap_or(f64::NAN),
        _ => value.as_f64().unwrap_or(f64::NAN),
    }
}

fn remote_issues(
    cache_file: Option<&Path>,
    now_ms: f64,
    fetch: impl FnOnce(&str, u64) -> io::Result<Option<Value>>,
) -> io::Result<Option<Value>> {
    let mut cached = None;
    if let Some(path) = cache_file.filter(|path| path.exists()) {
        cached = Some(Value::parse(&read_utf8(path)?).ok_or_else(|| invalid_data("invalid issue cache JSON"))?);
    }
    let cached_issues = || cached.as_ref().and_then(|value| value.get("issues")).cloned();
    if cached.as_ref().and_then(|value| value.get("at"))
        .is_some_and(|at| now_ms - cached_number(at) < DAY_MS)
    {
        return Ok(Some(cached_issues().unwrap_or(Value::Null)));
    }
    let Some(response) = fetch(REMOTE, 6000)? else {
        return Ok(cached_issues().or_else(|| {
            cached.as_ref().filter(|value| as_javascript(value)).map(|_| Value::Null)
        }));
    };
    if response == Value::Null {
        return Err(invalid_data("null issue response"));
    }
    let issues = match response.get("issues") {
        Some(Value::Arr(issues)) => issues.clone(),
        _ => Vec::new(),
    };
    let issues = Value::Arr(issues);
    if let Some(path) = cache_file {
        if let Some(parent) = path.parent().filter(|path| !path.as_os_str().is_empty()) {
            fs::create_dir_all(parent)?;
        }
        let record = Value::Obj(vec![
            ("at".into(), Value::number(now_ms)),
            ("issues".into(), issues.clone()),
        ]);
        fs::write(path, record.write())?;
    }
    Ok(Some(issues))
}

/// Merges the release list with a fresh cache, a remote refresh, or the last cached copy.
///
/// The fetch callback receives the URL and timeout in milliseconds. Return `Ok(None)`
/// for a failed request or non-success HTTP status, and `Err` for a response body that
/// could not be read or decoded. `now_ms` is the current Unix time in milliseconds.
pub fn known_issues(
    cache_file: Option<&Path>,
    now_ms: f64,
    fetch: impl FnOnce(&str, u64) -> io::Result<Option<Value>>,
) -> io::Result<Vec<Value>> {
    let mut merged = BUILTIN_ISSUES.clone();
    match remote_issues(cache_file, now_ms, fetch).unwrap_or_default() {
        Some(Value::Arr(issues)) => {
            for issue in issues.into_iter().filter(valid) {
                let id = string(&issue, "id");
                if let Some(at) = merged.iter().position(|entry| string(entry, "id") == id) {
                    merged[at] = issue;
                } else {
                    merged.push(issue);
                }
            }
        }
        Some(Value::Str(_)) | None => {}
        _ => return Err(invalid_data("cached issues are not iterable")),
    }
    Ok(merged)
}

/// Applies matching INI fixes and returns the warnings and edits in issue order.
pub fn preflight(
    project_dir: &Path,
    engine: &str,
    version: &str,
    platform: &str,
    issues: &[Value],
    gpus: &[&str],
) -> io::Result<Vec<String>> {
    let mut matching = Vec::new();
    for issue in issues {
        if applies(issue, engine, version, platform, gpus)? {
            matching.push(issue);
        }
    }
    let mut output = Vec::new();
    for issue in matching {
        let check = issue.get("check").ok_or_else(|| invalid_data("missing issue check"))?;
        let rel = string(check, "file").ok_or_else(|| invalid_data("invalid issue file"))?;
        let path = project_dir.join(rel);
        let text = if path.exists() { read_utf8(&path)? } else { String::new() };
        let (Some(section), Some(key)) = (string(check, "section"), string(check, "key")) else {
            continue;
        };
        let Some(now) = ini_value(&text, section, key) else {
            continue;
        };
        let Some(Value::Arr(bad)) = check.get("bad") else {
            return Err(invalid_data("invalid issue trigger values"));
        };
        if !bad.iter().any(|value| value.as_str() == Some(now)) {
            continue;
        }
        let id = string(issue, "id").unwrap_or("undefined");
        let title = string(issue, "title").unwrap_or("undefined");
        let source = string(issue, "source").unwrap_or("undefined");
        let Some(fix) = issue.get("fix") else {
            output.push(format!("Known issue {id} ({title}): {key}={now} in {rel}. Not changed automatically; see {source}"));
            continue;
        };
        let fix = fix.as_str().map_or_else(|| fix.write(), str::to_owned);
        let mut backup = path.as_os_str().to_os_string();
        backup.push(".kesher-backup");
        let backup = Path::new(&backup);
        if !backup.exists() {
            fs::write(backup, &text)?;
        }
        fs::write(path, set_ini_key(&text, section, key, &fix))?;
        output.push(format!("Avoided known issue {id}: {title}. Set {key}={fix} in {rel} (was {now}; backup kept). Source: {source}"));
    }
    Ok(output)
}
