//! The code editors on this computer (`ide.ts` and `routes/ide.ts`; MC4.2): VS Code, Cursor, Antigravity, Rider and
//! Visual Studio: which there are, one's theme and font for the code panels, and opening a file at a line. The editors'
//! settings and themes are only read. Change it with the TypeScript. `tests/terminals.rs` replays the recording.
//! Stricter than it: a theme file or its parent may not leave its own extension, and files read have a size limit.
//! Electron's reading inside an `app.asar` archive is not here: such a fork gets the bundled default theme.
//! Library only, no endpoint.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use crate::json::Value;
use crate::machine::{Machine, Platform, Programs};

/// VS Code's default themes, one `"file": "text",` line each, taken from the TypeScript's copy.
const DEFAULT_THEMES: &str = include_str!("../../../../../packages/core/src/vscode-themes.ts");
/// The largest settings, package or theme file read.
const MAX_FILE: u64 = 4 * 1024 * 1024;
/// How long the list and a look are kept.
const KEPT_MS: u64 = 60_000;
/// How deep a theme's parents are followed.
const PARENTS: u8 = 4;
const COLORS: [&str; 9] = [
    "editor.background",
    "editor.foreground",
    "editorLineNumber.foreground",
    "editorLineNumber.activeForeground",
    "editor.selectionBackground",
    "editor.lineHighlightBackground",
    "editorCursor.foreground",
    "editorIndentGuide.background",
    "editorWhitespace.foreground",
];
const NOT_HERE: &str = "That editor is not on this computer.";

/// One editor found here.
#[derive(Debug, Clone)]
pub struct Ide {
    /// `vscode`, `cursor`, `antigravity`, `rider` or `visualstudio`.
    pub id: &'static str,
    /// Its name.
    pub name: &'static str,
    /// Its program.
    pub exe: PathBuf,
    /// VS Code-like: its user settings folder; Rider: its config folder.
    pub config: Option<PathBuf>,
}

type Reply = (u16, Value);

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn refused(status: u16, error: &str) -> Reply {
    (status, object(vec![("error", Value::text(error))]))
}

fn read_text(file: &Path) -> Option<String> {
    let meta = fs::metadata(file).ok().filter(|m| m.is_file() && m.len() <= MAX_FILE)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    fs::File::open(file).ok()?.take(MAX_FILE).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// A folder's entries' names, sorted; none when it cannot be read.
fn names(folder: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(folder).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).collect();
    out.sort();
    out
}

/// `.` and `..` folded without looking at the disk.
fn fold(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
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

/// Whether `file` is inside `root`, by its name and, through any links, by where it really is.
fn inside(root: &Path, file: &Path) -> bool {
    fold(file).starts_with(fold(root)) && matches!((file.canonicalize(), root.canonicalize()), (Ok(f), Ok(r)) if f.starts_with(&r))
}

struct VsCode {
    id: &'static str,
    name: &'static str,
    exes: Vec<PathBuf>,
    user: PathBuf,
    extensions: PathBuf,
}

fn vscode_like(machine: &Machine<'_>) -> Vec<VsCode> {
    let home = &machine.home;
    let appdata = match machine.platform {
        Platform::Windows => PathBuf::from(machine.var("APPDATA")),
        Platform::Mac => home.join("Library").join("Application Support"),
        Platform::Linux => home.join(".config"),
    };
    let local = PathBuf::from(machine.var("LOCALAPPDATA"));
    let one = |id, name, windows: &[PathBuf], other: &[&str], folder: &str, dot: &str| VsCode {
        id,
        name,
        exes: if machine.windows() { windows.to_vec() } else { other.iter().map(PathBuf::from).collect() },
        user: appdata.join(folder).join("User"),
        extensions: home.join(dot).join("extensions"),
    };
    let programs = local.join("Programs");
    vec![
        one("vscode", "VS Code", &[programs.join("Microsoft VS Code").join("Code.exe"), PathBuf::from("C:\\Program Files\\Microsoft VS Code\\Code.exe")], &["/usr/bin/code", "/usr/share/code/code", "/snap/bin/code", "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code"], "Code", ".vscode"),
        one("cursor", "Cursor", &[programs.join("cursor").join("Cursor.exe")], &["/usr/bin/cursor", "/opt/Cursor/cursor", "/Applications/Cursor.app/Contents/Resources/app/bin/cursor"], "Cursor", ".cursor"),
        one("antigravity", "Antigravity", &[programs.join("antigravity").join("Antigravity.exe")], &["/usr/bin/antigravity", "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity"], "Antigravity", ".antigravity"),
    ]
}

/// The first Rider, with the newest `RiderYYYY.N` settings folder.
fn rider(machine: &Machine<'_>) -> Option<Ide> {
    let home = &machine.home;
    let roots = if machine.windows() {
        vec![PathBuf::from(machine.var("LOCALAPPDATA")).join("Programs"), PathBuf::from("C:\\Program Files\\JetBrains")]
    } else {
        vec![home.join(".local").join("share").join("JetBrains").join("Toolbox").join("apps"), PathBuf::from("/opt")]
    };
    let program = if machine.windows() { "rider64.exe" } else { "rider.sh" };
    let exe = roots
        .iter()
        .flat_map(|root| names(root).into_iter().filter(|d| d.to_lowercase().contains("rider")).map(move |d| root.join(d).join("bin").join(program)))
        .find(|exe| (machine.exists)(exe))?;
    let configs = if machine.windows() { PathBuf::from(machine.var("APPDATA")).join("JetBrains") } else { home.join(".config").join("JetBrains") };
    let versioned = |d: &str| {
        let b = d.strip_prefix("Rider").map(str::as_bytes);
        b.is_some_and(|b| b.len() >= 6 && b[..4].iter().all(u8::is_ascii_digit) && b[4] == b'.' && b[5].is_ascii_digit())
    };
    let config = names(&configs).into_iter().rfind(|d| versioned(d)).map(|d| configs.join(d));
    Some(Ide { id: "rider", name: "Rider", exe, config })
}

fn visual_studio(machine: &Machine<'_>, programs: &mut dyn Programs) -> Option<Ide> {
    let vswhere = "C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe";
    if !machine.windows() || !(machine.exists)(Path::new(vswhere)) {
        return None;
    }
    let (code, out) = programs.run(vswhere, &["-latest".to_string(), "-property".to_string(), "productPath".to_string()], Duration::from_secs(10));
    let exe = PathBuf::from(kesher_base::js::trim(&out));
    (code == 0 && !exe.as_os_str().is_empty() && (machine.exists)(&exe)).then_some(Ide { id: "visualstudio", name: "Visual Studio", exe, config: None })
}

/// The editors on this computer.
pub fn find(machine: &Machine<'_>, programs: &mut dyn Programs) -> Vec<Ide> {
    let mut out: Vec<Ide> = vscode_like(machine)
        .into_iter()
        .filter_map(|v| v.exes.into_iter().find(|e| (machine.exists)(e)).map(|exe| Ide { id: v.id, name: v.name, exe, config: Some(v.user) }))
        .collect();
    out.extend(rider(machine));
    out.extend(visual_studio(machine, programs));
    out
}

/// JSON with comments and trailing commas (VS Code's settings and themes).
pub fn parse_jsonc(text: &str) -> Option<Value> {
    let b = text.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'"' {
            let mut j = i + 1;
            while j < b.len() && b[j] != b'"' {
                j += if b[j] == b'\\' { 2 } else { 1 };
            }
            out.extend_from_slice(&b[i..(j + 1).min(b.len())]);
            i = j + 1;
        } else if b[i..].starts_with(b"//") {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            out.push(b'\n');
            i += 1;
        } else if b[i..].starts_with(b"/*") {
            match text[i + 2..].find("*/") {
                Some(end) => i += 2 + end + 2,
                None => break,
            }
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    // A comma before a closing bracket goes (wherever it is, as the TypeScript's replace does).
    let out = String::from_utf8_lossy(&out).into_owned();
    let mut clean = String::with_capacity(out.len());
    for (at, c) in out.char_indices() {
        if c == ',' && out[at + 1..].trim_start().starts_with(['}', ']']) {
            continue;
        }
        clean.push(c);
    }
    Value::parse(&clean)
}

/// `#rgb` to `#rrggbbaa`.
fn hex_color(color: &str) -> bool {
    color.strip_prefix('#').is_some_and(|h| (3..=8).contains(&h.len()) && h.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// A TextMate scope as the token Monaco's grammars use.
fn monaco_token(scope: &str) -> Option<&'static str> {
    let s = kesher_base::js::trim(scope);
    let starts = |list: &[&str]| list.iter().any(|p| s.starts_with(p));
    let storage_type = s.strip_prefix("storage.type").is_some_and(|rest| !rest.strip_prefix('.').is_some_and(|r| ["class", "struct", "interface", "enum"].iter().any(|k| r.starts_with(k))));
    Some(if starts(&["comment"]) {
        "comment"
    } else if starts(&["string"]) {
        "string"
    } else if starts(&["constant.numeric"]) {
        "number"
    } else if starts(&["keyword", "storage.modifier"]) || storage_type {
        "keyword"
    } else if starts(&["entity.name.type", "entity.name.class", "support.type", "support.class", "storage.type.class", "storage.type.struct"]) {
        "type"
    } else if starts(&["entity.name.function", "support.function"]) {
        "identifier.function"
    } else if starts(&["variable", "support.variable"]) {
        "identifier"
    } else if starts(&["constant.language", "constant.character"]) {
        "keyword"
    } else if starts(&["keyword.operator", "punctuation"]) {
        "delimiter"
    } else if starts(&["entity.name.tag", "meta.attribute"]) {
        "annotation"
    } else {
        return None;
    })
}

fn rule(token: &str, foreground: Option<&str>, style: Option<&str>) -> Value {
    let mut out = vec![("token", Value::text(token))];
    out.extend(foreground.map(|f| ("foreground", Value::text(f))));
    out.extend(style.map(|s| ("fontStyle", Value::text(s))));
    object(out)
}

struct Theme {
    base: &'static str,
    rules: Vec<Value>,
    colors: Vec<(String, Value)>,
}

impl Theme {
    fn value(self) -> Value {
        object(vec![("base", Value::text(self.base)), ("inherit", Value::Bool(true)), ("rules", Value::Arr(self.rules)), ("colors", Value::Obj(self.colors))])
    }
}

/// Where a theme's files are: an extension on disk, or the bundled defaults.
trait ThemeFiles {
    fn read(&self, file: &Path) -> Option<String>;
}

struct Extension(PathBuf);

impl ThemeFiles for Extension {
    fn read(&self, file: &Path) -> Option<String> {
        inside(&self.0, file).then(|| read_text(file)).flatten()
    }
}

struct Bundled;

impl ThemeFiles for Bundled {
    fn read(&self, file: &Path) -> Option<String> {
        let start = format!(" \"{}\": ", file.file_name()?.to_str()?);
        let literal = DEFAULT_THEMES.lines().find_map(|l| l.strip_prefix(&start))?;
        Value::parse(literal.trim_end().trim_end_matches(','))?.as_str().map(str::to_string)
    }
}

/// A VS Code theme file as a Monaco theme (follows `include` to its parent theme).
fn theme(files: &dyn ThemeFiles, file: &Path, depth: u8) -> Option<Theme> {
    let j = parse_jsonc(&files.read(file)?)?;
    let parent = match j.get("include").and_then(Value::as_str).filter(|i| !i.is_empty()) {
        Some(include) if depth < PARENTS => theme(files, &fold(&file.parent()?.join(include)), depth + 1),
        _ => None,
    };
    let (parent_base, mut rules, mut colors) = parent.map_or((None, Vec::new(), Vec::new()), |p| (Some(p.base), p.rules, p.colors));
    if let Some(Value::Arr(token_colors)) = j.get("tokenColors") {
        for t in token_colors {
            let scopes: Vec<&str> = match t.get("scope") {
                Some(Value::Arr(list)) => list.iter().filter_map(Value::as_str).collect(),
                Some(Value::Str(s)) => s.split(',').collect(),
                _ => Vec::new(),
            };
            let setting = |key: &str| t.get("settings").and_then(|s| s.get(key)).and_then(Value::as_str);
            let color = setting("foreground").filter(|c| hex_color(c)).map(|c| &c[1..]);
            let style = setting("fontStyle").filter(|s| (1..=40).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_lowercase() || b == b' '));
            if color.is_none() && style.is_none() {
                continue;
            }
            rules.extend(scopes.into_iter().filter_map(monaco_token).map(|token| rule(token, color, style)));
        }
    }
    for key in COLORS {
        if let Some(v) = j.get("colors").and_then(|c| c.get(key)).and_then(Value::as_str).filter(|v| hex_color(v)) {
            match colors.iter_mut().find(|c| c.0 == key) {
                Some(c) => c.1 = Value::text(v),
                None => colors.push((key.to_string(), Value::text(v))),
            }
        }
    }
    let kind = j.get("type").and_then(Value::as_str).unwrap_or(match parent_base {
        Some("vs") => "light",
        Some("hc-black") => "hc",
        Some("hc-light") => "hcLight",
        _ => "dark",
    });
    let base = match kind {
        "light" => "vs",
        "hc" => "hc-black",
        "hcLight" => "hc-light",
        _ => "vs-dark",
    };
    Some(Theme { base, rules, colors })
}

/// The folders of an editor's own extensions.
fn built_in_extensions(exe: &Path) -> Vec<PathBuf> {
    let Some(base) = exe.parent() else { return Vec::new() };
    let mut out = vec![base.join("resources/app/extensions")];
    if let Some(up) = base.parent() {
        out.extend([up.join("resources/app/extensions"), up.join("app/extensions")]);
    }
    out.extend(names(base).into_iter().map(|d| base.join(d).join("resources/app/extensions")));
    out.into_iter().filter(|d| d.is_dir()).collect()
}

/// A theme by its label among the extensions: its file, its extension's folder and what it says it is.
fn find_theme(name: &str, folders: &[PathBuf]) -> Option<(PathBuf, PathBuf, Option<String>)> {
    let slug: String = name.to_lowercase().split(char::is_whitespace).filter(|w| !w.is_empty()).collect::<Vec<_>>().join("_").replace(['(', ')'], "");
    for folder in folders {
        for ext in names(folder) {
            let dir = folder.join(ext);
            let Some(package) = read_text(&dir.join("package.json")).filter(|p| p.contains("\"themes\"")) else { continue };
            let Some(package) = Value::parse(&package) else { continue };
            let Some(Value::Arr(themes)) = package.get("contributes").and_then(|c| c.get("themes")) else { continue };
            let text = |t: &Value, key: &str| t.get(key).and_then(Value::as_str).map(str::to_string);
            let found = themes.iter().find(|t| {
                text(t, "label").as_deref() == Some(name) || text(t, "id").as_deref() == Some(name) || text(t, "path").is_some_and(|p| !p.is_empty() && p.to_lowercase().contains(&slug))
            });
            if let Some((t, path)) = found.and_then(|t| Some((t, text(t, "path").filter(|p| !p.is_empty())?))) {
                return Some((fold(&dir.join(path.trim_start_matches(['/', '\\']))), dir, text(t, "uiTheme")));
            }
        }
    }
    None
}

/// The bundled file of one of VS Code's default themes, by the name settings.json gives it.
fn default_theme(name: &str) -> Option<PathBuf> {
    let start = format!(" \"{}\": \"", kesher_base::js::trim(name));
    let labels = DEFAULT_THEMES.split("VSCODE_DEFAULT_THEME_LABELS").nth(1)?;
    let file = labels.lines().find_map(|l| l.strip_prefix(&start))?;
    Some(Path::new("themes").join(file.split('"').next()?))
}

/// The text between `start` and the next quote, the first time it is there and not empty.
fn quoted<'a>(text: &'a str, start: &str) -> Option<&'a str> {
    text.match_indices(start).find_map(|(at, _)| {
        let rest = &text[at + start.len()..];
        rest.find('"').filter(|&end| end > 0).map(|end| &rest[..end])
    })
}

/// The six digits after `marker`, the first time after `<option name="key">` that six digits and a quote follow it.
fn scheme_color<'a>(icls: &'a str, key: &str, marker: &str) -> Option<&'a str> {
    let at = icls.find(&format!("<option name=\"{key}\">"))?;
    let rest = &icls[at..];
    rest.match_indices(marker).find_map(|(m, _)| {
        let value = rest.get(m + marker.len()..m + marker.len() + 7)?;
        (value.ends_with('"') && value[..6].bytes().all(|b| b.is_ascii_hexdigit())).then(|| &value[..6])
    })
}

/// Sets a member, keeping its place when it is there.
fn set(members: &mut Vec<(&'static str, Value)>, key: &'static str, value: Value) {
    match members.iter_mut().find(|m| m.0 == key) {
        Some(m) => m.1 = value,
        None => members.push((key, value)),
    }
}

/// Rider's look: its colour scheme (`.icls`) and font.
fn rider_style(config: &Path) -> Value {
    let mut style = vec![("ide", Value::text("rider"))];
    let options = config.join("options");
    let scheme_xml = read_text(&options.join("colors.scheme.xml")).unwrap_or_default();
    let name = quoted(&scheme_xml, "global_color_scheme name=\"");
    // A name from the settings file goes into a path: its last part only.
    let scheme = name.map(|n| n.strip_prefix("_@user_").unwrap_or(n)).and_then(|n| n.rsplit(['/', '\\']).find(|p| !p.is_empty())).unwrap_or("");
    if !scheme.is_empty() {
        style.push(("themeName", Value::text(scheme)));
    }
    let font_xml = read_text(&options.join("editor-font.xml")).unwrap_or_default();
    if let Some(family) = quoted(&font_xml, "name=\"FONT_FAMILY\" value=\"") {
        style.push(("fontFamily", Value::text(family)));
    }
    if let Some(size) = quoted(&font_xml, "name=\"FONT_SIZE\" value=\"").filter(|s| s.bytes().all(|b| b.is_ascii_digit())).and_then(|s| s.parse().ok()) {
        style.push(("fontSize", Value::number(size)));
    }
    let icls = Some(scheme).filter(|s| !s.is_empty() && *s != "..").and_then(|s| read_text(&config.join("colors").join(format!("{s}.icls")))).unwrap_or_default();
    let dark = !name.unwrap_or("").to_lowercase().contains("light") && !icls.contains("parent_scheme=\"Default\"");
    let builtin: &[(&str, &str, Option<&str>)] = if dark {
        &[("keyword", "6C95EB", None), ("string", "C9A26D", None), ("number", "ED94C0", None), ("comment", "85C46C", Some("italic")), ("type", "C191FF", None), ("identifier.function", "39CC9B", None)]
    } else {
        &[("keyword", "0000E6", None), ("string", "A55A00", None), ("number", "0000FF", None), ("comment", "008000", Some("italic")), ("type", "6F3DBD", None)]
    };
    let mut rules: Vec<Value> = builtin.iter().map(|(token, color, style)| rule(token, Some(color), *style)).collect();
    for (key, token) in [("DEFAULT_KEYWORD", "keyword"), ("DEFAULT_STRING", "string"), ("DEFAULT_NUMBER", "number"), ("DEFAULT_LINE_COMMENT", "comment"), ("DEFAULT_CLASS_NAME", "type"), ("DEFAULT_FUNCTION_DECLARATION", "identifier.function")] {
        if let Some(color) = scheme_color(&icls, key, "FOREGROUND\" value=\"") {
            rules.push(rule(token, Some(color), None));
        }
    }
    let background = scheme_color(&icls, "TEXT", "BACKGROUND\" value=\"").unwrap_or(if dark { "262626" } else { "FFFFFF" });
    let colors = vec![
        ("editor.background".to_string(), Value::text(format!("#{background}"))),
        ("editor.foreground".to_string(), Value::text(if dark { "#BDBDBD" } else { "#000000" })),
    ];
    style.push(("theme", Theme { base: if dark { "vs-dark" } else { "vs" }, rules, colors }.value()));
    object(style)
}

fn visual_studio_style() -> Value {
    let rules = [("keyword", "569CD6"), ("string", "D69D85"), ("comment", "57A64A"), ("type", "4EC9B0"), ("number", "B5CEA8")];
    let theme = Theme { base: "vs-dark", rules: rules.map(|(t, c)| rule(t, Some(c), None)).to_vec(), colors: vec![("editor.background".to_string(), Value::text("#1E1E1E"))] };
    object(vec![
        ("ide", Value::text("visualstudio")),
        ("themeName", Value::text("Visual Studio Dark")),
        ("fontFamily", Value::text("Cascadia Mono, Consolas")),
        ("fontSize", Value::number(13.0)),
        ("theme", theme.value()),
    ])
}

/// An editor's look for KesherAI's code panels.
pub fn style(ide: &Ide, machine: &Machine<'_>) -> Value {
    if ide.id == "rider" {
        return ide.config.as_deref().map_or_else(|| object(vec![("ide", Value::text("rider"))]), rider_style);
    }
    if ide.id == "visualstudio" {
        return visual_studio_style();
    }
    let settings = ide.config.as_ref().and_then(|c| read_text(&c.join("settings.json"))).and_then(|t| parse_jsonc(&t)).unwrap_or(Value::Obj(Vec::new()));
    let name = settings.get("workbench.colorTheme").and_then(Value::as_str).unwrap_or("Default Dark Modern").to_string();
    let mut out = vec![("ide", Value::text(ide.id)), ("themeName", Value::text(&name))];
    for (from, to, kind) in [
        ("editor.fontFamily", "fontFamily", 's'),
        ("editor.fontSize", "fontSize", 'n'),
        ("editor.fontLigatures", "ligatures", 'b'),
        ("editor.lineHeight", "lineHeight", 'n'),
        ("editor.tabSize", "tabSize", 'n'),
        ("editor.minimap.enabled", "minimap", 'b'),
    ] {
        match (kind, settings.get(from)) {
            ('s', Some(v @ Value::Str(_))) | ('b', Some(v @ Value::Bool(_))) => out.push((to, v.clone())),
            ('n', Some(Value::Num(n))) => out.extend(n.parse().ok().map(|n| (to, Value::number(n)))),
            _ => {}
        }
    }
    // The editor's defaults when the person set none.
    if !out.iter().any(|m| m.0 == "fontFamily") {
        out.push(("fontFamily", Value::text(match machine.platform {
            Platform::Windows => "Consolas, 'Courier New', monospace",
            Platform::Mac => "Menlo, Monaco, 'Courier New', monospace",
            Platform::Linux => "'Droid Sans Mono', 'monospace', monospace",
        })));
    }
    if !out.iter().any(|m| m.0 == "fontSize") {
        out.push(("fontSize", Value::number(if machine.platform == Platform::Mac { 12.0 } else { 14.0 })));
    }
    let mut folders: Vec<PathBuf> = vscode_like(machine).into_iter().filter(|v| v.id == ide.id).map(|v| v.extensions).collect();
    folders.extend(built_in_extensions(&ide.exe));
    let read = match find_theme(&name, &folders) {
        Some((file, extension, ui)) => theme(&Extension(extension), &file, 0).map(|mut t| {
            // The extension says dark, light or high contrast; the theme file often does not.
            if let Some(base) = ["vs", "vs-dark", "hc-black", "hc-light"].into_iter().find(|b| ui.as_deref() == Some(*b)) {
                t.base = base;
            }
            t
        }),
        None => default_theme(&name).and_then(|file| theme(&Bundled, &file, 0)),
    };
    let read = read.unwrap_or_else(|| {
        // A theme not found on disk: its base, so the panel is at least dark, light or high contrast like the editor.
        let lower = name.to_lowercase();
        let (hc, light) = (lower.contains("high contrast"), lower.contains("light"));
        let base = match (hc, light) {
            (true, true) => "hc-light",
            (true, false) => "hc-black",
            (false, true) => "vs",
            (false, false) => "vs-dark",
        };
        let colors = if hc || light { Vec::new() } else { vec![("editor.background".to_string(), Value::text("#1F1F1F"))] };
        Theme { base, rules: Vec::new(), colors }
    });
    set(&mut out, "theme", read.value());
    object(out)
}

/// Opens a file at a line in an editor, in its own window.
pub fn open(ide: &Ide, file: &str, line: u64, programs: &mut dyn Programs) {
    let line = line.max(1);
    let args = match ide.id {
        "rider" => vec!["--line".to_string(), line.to_string(), file.to_string()],
        "visualstudio" => vec!["/Edit".to_string(), file.to_string()],
        _ => vec!["-g".to_string(), format!("{file}:{line}")],
    };
    programs.start(&ide.exe.to_string_lossy(), &args);
}

/// The `/api/ides` routes, with the list and the looks kept for a minute.
#[derive(Default)]
pub struct IdeRoutes {
    found: Option<(u64, Vec<Ide>)>,
    looks: HashMap<&'static str, (u64, Value)>,
}

impl IdeRoutes {
    fn ides(&mut self, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> &[Ide] {
        if self.found.as_ref().is_none_or(|f| now_ms.saturating_sub(f.0) > KEPT_MS) {
            self.found = Some((now_ms, find(machine, programs)));
        }
        self.found.as_ref().map_or(&[], |f| &f.1)
    }

    fn one(&mut self, id: Option<&str>, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> Option<Ide> {
        self.ides(now_ms, machine, programs).iter().find(|i| Some(i.id) == id).cloned()
    }

    /// `GET /api/ides`: which there are; the programs' paths stay here.
    pub fn list(&mut self, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> (u16, Value) {
        let list = self.ides(now_ms, machine, programs).iter().map(|i| object(vec![("id", Value::text(i.id)), ("name", Value::text(i.name))])).collect();
        (200, Value::Arr(list))
    }

    /// `GET /api/ides/look?id=`.
    pub fn look(&mut self, id: Option<&str>, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> (u16, Value) {
        let Some(ide) = self.one(id, now_ms, machine, programs) else { return refused(404, NOT_HERE) };
        if let Some((_, kept)) = self.looks.get(ide.id).filter(|k| now_ms.saturating_sub(k.0) < KEPT_MS) {
            return (200, kept.clone());
        }
        let look = style(&ide, machine);
        self.looks.insert(ide.id, (now_ms, look.clone()));
        (200, look)
    }

    /// `POST /api/ides/open`: a file of this computer's, never a URL or a switch for the editor's command line.
    pub fn open(&mut self, body: &Value, now_ms: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> (u16, Value) {
        let Some(ide) = self.one(body.get("id").and_then(Value::as_str), now_ms, machine, programs) else { return refused(404, NOT_HERE) };
        let file = body.get("file").and_then(Value::as_str).unwrap_or("");
        if !Path::new(file).is_absolute() || file.starts_with('-') || file.contains('\0') || !Path::new(file).is_file() {
            return refused(400, "No such file.");
        }
        let line = match body.get("line") {
            Some(Value::Num(n)) => n.parse::<f64>().ok(),
            Some(Value::Str(s)) => s.trim().parse::<f64>().ok(),
            _ => None,
        };
        open(&ide, file, line.filter(|l| l.is_finite()).map_or(1, |l| l.floor().max(1.0) as u64), programs);
        (200, object(vec![("ok", Value::Bool(true))]))
    }
}
