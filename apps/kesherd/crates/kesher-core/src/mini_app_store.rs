//! Mini-app manifest validation and version storage decisions.

use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::{js, json::{Json, Value}};

type Result<T> = std::result::Result<T, String>;

const JSON_FILE: &str = "mini-apps.json";
const DB_FILE: &str = "mini-apps.db";
const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS mini_apps (
  id TEXT PRIMARY KEY,
  current_version INTEGER NOT NULL CHECK (current_version >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS mini_app_versions (
  app_id TEXT NOT NULL REFERENCES mini_apps(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  manifest TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, version)
) WITHOUT ROWID;
"#;

/// The synchronous SQLite operations used by the store. Query rows are objects keyed by column name.
pub trait MiniAppDb {
    fn exec(&mut self, sql: &str) -> Result<()>;
    fn run(&mut self, sql: &str, args: &[Value]) -> Result<()>;
    fn query(&mut self, sql: &str, args: &[Value]) -> Result<Vec<Value>>;
    fn close(&mut self) -> Result<()>;
}

/// Runtime and storage operations. `remove_file` removes only the named file or link,
/// accepts a missing file, and never follows a link or recursively removes a directory.
pub trait MiniAppIo {
    fn sqlite_available(&self) -> bool;
    fn open_sqlite(&self, path: &Path) -> Result<Box<dyn MiniAppDb>>;
    fn exists(&self, path: &Path) -> bool;
    fn read_utf8(&self, path: &Path) -> Result<String>;
    fn write_utf8(&self, path: &Path, data: &str) -> Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> Result<()>;
    fn remove_file(&self, root: &Path, name: &str) -> Result<()>;
    fn pid(&self) -> u32;
    fn now_ms(&self) -> u64;
}

/// A versioned mini-app store. Records and versions are returned in their TypeScript JSON field order.
pub struct MiniAppStore<'a> {
    io: &'a dyn MiniAppIo,
    backend: Backend,
}

enum Backend {
    Json(PathBuf),
    Sqlite(Box<dyn MiniAppDb>),
}

/// Opens the store in `data_root`. An existing JSON file takes precedence over SQLite.
pub fn open_mini_app_store<'a>(
    io: &'a dyn MiniAppIo,
    data_root: &Path,
    force_json: bool,
) -> Result<MiniAppStore<'a>> {
    let root = normalize_root(data_root);
    let backend = if force_json || !io.sqlite_available() || io.exists(&root.join(JSON_FILE)) {
        Backend::Json(root)
    } else {
        let mut db = io.open_sqlite(&root.join(DB_FILE))?;
        db.exec("PRAGMA journal_mode = WAL;")?;
        db.exec("PRAGMA foreign_keys = ON;")?;
        db.exec(SCHEMA)?;
        Backend::Sqlite(db)
    };
    Ok(MiniAppStore { io, backend })
}

// Node's path.join resolves dot segments lexically, before any file operation.
fn normalize_root(root: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in root.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir if matches!(normalized.components().next_back(), Some(Component::Normal(_))) => {
                normalized.pop();
            }
            Component::ParentDir if normalized.has_root() => {}
            part => normalized.push(part.as_os_str()),
        }
    }
    normalized
}

fn obj<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn value<'a>(object: &'a Value, key: &str) -> &'a Value {
    object.get(key).unwrap_or(&Value::Null)
}

fn string<'a>(object: &'a Value, key: &str) -> &'a str {
    value(object, key).as_str().unwrap_or_default()
}

fn array(input: &Value) -> Option<&[Value]> {
    if let Value::Arr(values) = input { Some(values) } else { None }
}

fn num(n: u64) -> Value {
    Value::number(n as f64)
}

fn is_version(input: &Value) -> bool {
    input.as_f64().is_some_and(|n| (1.0..=9_007_199_254_740_991.0).contains(&n) && n.fract() == 0.0)
}

fn js_string(input: &Value) -> String {
    match input {
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".into(),
        Value::Arr(items) => items.iter().map(|item| {
            if *item == Value::Null { String::new() } else { js_string(item) }
        }).collect::<Vec<_>>().join(","),
        Value::Num(n) => input.as_f64().map_or_else(|| n.clone(), |x| {
            if x.is_infinite() {
                if x.is_sign_negative() { "-Infinity".into() } else { "Infinity".into() }
            } else {
                Value::number(x).write()
            }
        }),
        _ => input.write(),
    }
}

static APP_ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[a-z0-9][a-z0-9-]{1,47}$", false));
static PART_ID: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[a-z0-9][a-z0-9_-]{0,47}$", false));
static TOOL_NAME: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[a-z][a-z0-9_]{0,63}$", false));
static SHA256: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[0-9a-f]{64}$", false));
static HOTKEY_KEY: LazyLock<RegexMatcher> =
    LazyLock::new(|| js::pattern(r"^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Tab|Up|Down|Left|Right)$", false));
static DRIVE: LazyLock<RegexMatcher> = LazyLock::new(|| js::pattern(r"^[A-Za-z]:", false));
const PERMISSIONS: [&str; 4] = ["sandboxed", "files", "network", "system"];
const MODIFIERS: [&str; 4] = ["Ctrl", "Alt", "Shift", "Meta"];

fn matches(regex: &RegexMatcher, s: &str) -> bool {
    regex.is_match(s.as_bytes()).unwrap_or(false)
}

fn hotkey(s: &str) -> bool {
    let Some((modifiers, key)) = s.rsplit_once('+') else { return false };
    let mut next = 0;
    for modifier in modifiers.split('+') {
        let Some(index) = MODIFIERS.iter().position(|m| *m == modifier) else { return false };
        if index < next {
            return false;
        }
        next = index + 1;
    }
    matches(&HOTKEY_KEY, key)
}

fn relative_path(s: &str) -> bool {
    js::len(s) <= 200 && !s.contains('\\') && !matches(&DRIVE, s)
        && s.split('/').all(|part| !matches!(part, "" | "." | "..") && !part.bytes().any(|c| c < 0x20))
}

fn text(input: &Value, max: usize) -> bool {
    input.as_str().is_some_and(|s| !js::trim(s).is_empty() && js::len(s) <= max)
}

fn permission(input: &Value) -> Option<usize> {
    PERMISSIONS.iter().position(|p| input.as_str() == Some(*p))
}

fn property_index(key: &str) -> Option<u32> {
    let n = key.parse::<u32>().ok()?;
    (n != u32::MAX && n.to_string() == key).then_some(n)
}

fn unknown_keys(input: &Value, allowed: &[&str], location: &str, errors: &mut Vec<String>) {
    if let Value::Obj(fields) = input {
        let mut keys: Vec<&str> = fields.iter().map(|(key, _)| key.as_str()).collect();
        keys.sort_by_key(|key| property_index(key).unwrap_or(u32::MAX));
        for key in keys {
            if !allowed.contains(&key) {
                errors.push(format!(r#"{location}: unknown field "{key}""#));
            }
        }
    }
}

fn part_key<'a>(
    item: &'a Value, key: &str, regex: &RegexMatcher, seen: &mut HashSet<&'a str>,
    location: &str, errors: &mut Vec<String>,
) {
    let Some(name) = value(item, key).as_str() else {
        errors.push(format!("{location}: bad {key}"));
        return;
    };
    let fresh = seen.insert(name);
    if !matches(regex, name) {
        errors.push(format!("{location}: bad {key}"));
    } else if !fresh {
        errors.push(format!(r#"{location}: duplicate {key} "{name}""#));
    }
}

#[derive(Clone, Copy)]
enum Part {
    Page,
    Tool,
    Artifact,
}

impl Part {
    fn list(self, input: &Value, app_permission: Option<usize>, errors: &mut Vec<String>) -> Value {
        let (key, limit, fields): (&str, usize, &[&str]) = match self {
            Self::Page => ("pages", 20, &["id", "title", "entry"]),
            Self::Tool => ("tools", 50, &["name", "description", "permission"]),
            Self::Artifact => ("artifacts", 100, &["id", "path", "version", "sha256"]),
        };
        let mut parts = Vec::new();
        let Some(list) = input.get(key) else { return Value::Arr(parts) };
        let Some(list) = array(list) else {
            errors.push(format!("{key} must be a list"));
            return Value::Arr(parts);
        };
        if list.len() > limit {
            errors.push(format!("{key}: at most {limit}"));
        }
        let mut seen = HashSet::new();
        for (index, item) in list.iter().take(limit).enumerate() {
            let location = format!("{key}[{index}]");
            if !matches!(item, Value::Obj(_)) {
                errors.push(format!("{location}: must be an object"));
                continue;
            }
            unknown_keys(item, fields, &location, errors);
            match self {
                Self::Page => {
                    part_key(item, "id", &PART_ID, &mut seen, &location, errors);
                    if !text(value(item, "title"), 80) {
                        errors.push(format!("{location}: title must be 1-80 characters"));
                    }
                    if !relative_path(string(item, "entry")) {
                        errors.push(format!("{location}: entry must be a relative path inside the app"));
                    }
                }
                Self::Tool => {
                    part_key(item, "name", &TOOL_NAME, &mut seen, &location, errors);
                    if !text(value(item, "description"), 500) {
                        errors.push(format!("{location}: description must be 1-500 characters"));
                    }
                    match permission(value(item, "permission")) {
                        None => errors.push(format!("{location}: bad permission")),
                        Some(tool) => {
                            if let Some(app) = app_permission.filter(|app| tool > *app) {
                                errors.push(format!(r#"{location}: permission "{}" is above the app's "{}""#,
                                    PERMISSIONS[tool], PERMISSIONS[app]));
                            }
                        }
                    }
                }
                Self::Artifact => {
                    part_key(item, "id", &PART_ID, &mut seen, &location, errors);
                    if !relative_path(string(item, "path")) {
                        errors.push(format!("{location}: path must be a relative path inside the app"));
                    }
                    if !is_version(value(item, "version")) {
                        errors.push(format!("{location}: version must be a whole number from 1"));
                    }
                    if item.get("sha256").is_some() && !matches(&SHA256, string(item, "sha256")) {
                        errors.push(format!("{location}: sha256 must be 64 lowercase hex characters"));
                    }
                }
            }
            parts.push(Value::Obj(fields.iter().filter_map(|key| {
                item.get(key).map(|v| ((*key).into(), v.as_f64().map_or_else(|| v.clone(), Value::number)))
            }).collect()));
        }
        Value::Arr(parts)
    }
}

fn clean_manifest(input: &Value) -> Result<Value> {
    const PREFIX: &str = "bad mini-app manifest";
    if !matches!(input, Value::Obj(_)) {
        return Err(format!("{PREFIX}: manifest must be an object"));
    }
    let mut errors = Vec::new();
    unknown_keys(input, &["schema", "id", "name", "description", "permission", "pages", "tools", "artifacts", "autostart", "hotkey"],
        "manifest", &mut errors);
    if value(input, "schema").as_f64() != Some(1.0) {
        errors.push("schema must be 1".into());
    }
    if !matches(&APP_ID, string(input, "id")) {
        errors.push("id must be 2-48 characters: a-z, 0-9 and -".into());
    }
    if !text(value(input, "name"), 80) {
        errors.push("name must be 1-80 characters".into());
    }
    if input.get("description").is_some_and(|v| !v.as_str().is_some_and(|s| js::len(s) <= 500)) {
        errors.push("description must be at most 500 characters".into());
    }
    let app_permission = permission(value(input, "permission"));
    if app_permission.is_none() {
        errors.push(format!("permission must be one of {}", PERMISSIONS.join(", ")));
    }
    if input.get("autostart").is_some_and(|v| !matches!(v, Value::Bool(_))) {
        errors.push("autostart must be true or false".into());
    }
    if input.get("hotkey").is_some() && !hotkey(string(input, "hotkey")) {
        errors.push("hotkey must look like Ctrl+Shift+K (modifiers Ctrl, Alt, Shift, Meta in that order, then one key)".into());
    }
    let pages = Part::Page.list(input, app_permission, &mut errors);
    let tools = Part::Tool.list(input, app_permission, &mut errors);
    let artifacts = Part::Artifact.list(input, app_permission, &mut errors);
    if !errors.is_empty() {
        return Err(format!("{PREFIX}: {}", errors.join("; ")));
    }
    let mut fields = vec![
        ("schema".into(), num(1)),
        ("id".into(), value(input, "id").clone()),
        ("name".into(), Value::text(js::trim(string(input, "name")))),
        ("permission".into(), value(input, "permission").clone()),
        ("pages".into(), pages),
        ("tools".into(), tools),
        ("artifacts".into(), artifacts),
        ("autostart".into(), Value::Bool(value(input, "autostart") == &Value::Bool(true))),
    ];
    let description = js::trim(string(input, "description"));
    if !description.is_empty() {
        fields.push(("description".into(), Value::text(description)));
    }
    if let Some(hotkey) = input.get("hotkey") {
        fields.push(("hotkey".into(), hotkey.clone()));
    }
    Ok(Value::Obj(fields))
}

fn missing(id: &str) -> String {
    format!("mini-app not found: {id}")
}

fn duplicate(id: &str) -> String {
    format!("mini-app already exists: {id}")
}

fn no_version(id: &str, version: &Value) -> String {
    format!("mini-app {id} has no version {}", js_string(version))
}

fn record(id: Value, current: Value, latest: Value, manifest: Value, created: Value, updated: Value) -> Value {
    obj([
        ("id", id), ("currentVersion", current), ("latestVersion", latest),
        ("manifest", manifest), ("createdAt", created), ("updatedAt", updated),
    ])
}

fn version_row(version: Value, manifest: Value, created: Value) -> Value {
    obj([("version", version), ("manifest", manifest), ("createdAt", created)])
}

fn parse_json(source: &str) -> Result<Value> {
    Value::parse(source).map(normalize_json).ok_or_else(|| {
        let mut json = Json { b: source.as_bytes(), at: 0, depth: 0 };
        let problem = match scan_json(&mut json, 0) {
            Err(problem) => problem,
            Ok(()) => {
                json.peek();
                "Unexpected non-whitespace character after JSON"
            }
        };
        json_error(source, json.at, problem)
    })
}

// JSON.parse replaces repeated keys in place, and JSON.stringify writes array-index keys first.
fn normalize_json(input: Value) -> Value {
    match input {
        Value::Obj(fields) => {
            let mut object = Value::Obj(Vec::new());
            for (key, value) in fields {
                set(&mut object, &key, normalize_json(value));
            }
            if let Value::Obj(fields) = &mut object {
                fields.sort_by_key(|(key, _)| property_index(key).unwrap_or(u32::MAX));
            }
            object
        }
        Value::Arr(items) => Value::Arr(items.into_iter().map(normalize_json).collect()),
        Value::Num(_) => Value::number(input.as_f64().unwrap_or(f64::NAN)),
        _ => input,
    }
}

// The base parser reports whether input is valid. On failure, locate the offending token
// and distinguish the syntax errors that callers of JSON.parse see.
fn scan_json(json: &mut Json<'_>, depth: usize) -> std::result::Result<(), &'static str> {
    if depth > 128 {
        return Err("JSON nesting is too deep");
    }
    match json.peek() {
        Some(b'{') => {
            json.at += 1;
            if json.eat(b'}') {
                return Ok(());
            }
            let mut key_error = "Expected property name or '}' in JSON";
            loop {
                if json.peek() != Some(b'"') {
                    return Err(key_error);
                }
                scan_string(json)?;
                if !json.eat(b':') {
                    return Err("Expected ':' after property name in JSON");
                }
                scan_json(json, depth + 1)?;
                if json.eat(b'}') {
                    return Ok(());
                }
                if !json.eat(b',') {
                    return Err("Expected ',' or '}' after property value in JSON");
                }
                key_error = "Expected double-quoted property name in JSON";
            }
        }
        Some(b'[') => {
            json.at += 1;
            if json.eat(b']') {
                return Ok(());
            }
            loop {
                scan_json(json, depth + 1)?;
                if json.eat(b']') {
                    return Ok(());
                }
                if !json.eat(b',') {
                    return Err("Expected ',' or ']' after array element in JSON");
                }
            }
        }
        Some(b'"') => scan_string(json),
        Some(b'-' | b'0'..=b'9') => {
            let start = json.at;
            if json.number().is_ok() {
                if matches!(json.b.get(json.at), Some(b'0'..=b'9')) {
                    return Err("Unexpected number in JSON");
                }
                return Ok(());
            }
            let seen = &json.b[start..json.at];
            Err(if seen.len() == 1 && seen[0] == b'-' {
                "No number after minus sign in JSON"
            } else if seen.last() == Some(&b'.') {
                "Unterminated fractional number in JSON"
            } else {
                "Exponent part is missing a number in JSON"
            })
        }
        Some(head @ (b't' | b'f' | b'n')) => {
            let literal: &[u8] = match head {
                b't' => b"true",
                b'f' => b"false",
                _ => b"null",
            };
            for byte in literal {
                if json.b.get(json.at) != Some(byte) {
                    return Err("");
                }
                json.at += 1;
            }
            Ok(())
        }
        _ => Err(""),
    }
}

fn scan_string(json: &mut Json<'_>) -> std::result::Result<(), &'static str> {
    let start = json.at;
    if json.string().is_ok() {
        return Ok(());
    }
    // The reader stops after a control character, or at the first byte of an escape.
    if let Some(&byte) = json.b.get(json.at.saturating_sub(1)) {
        if byte < 0x20 {
            json.at -= 1;
            return Err("Bad control character in string literal in JSON");
        }
        if byte == b'\\' && json.at > start + 1 {
            match json.b.get(json.at) {
                Some(b'u') => {
                    json.at += 1;
                    json.at += json.b[json.at..].iter().take(4).take_while(|b| b.is_ascii_hexdigit()).count();
                    return Err("Bad Unicode escape in JSON");
                }
                Some(_) => return Err("Bad escaped character in JSON"),
                None => {}
            }
        }
    }
    json.at = json.b.len();
    Err("Unterminated string in JSON")
}

fn json_error(source: &str, byte: usize, problem: &str) -> String {
    let prefix = &source[..byte];
    let position = js::len(prefix);
    if !problem.is_empty() {
        let mut line = 1;
        let mut line_start = 0;
        let mut previous_cr = false;
        for (index, ch) in prefix.char_indices() {
            if ch == '\r' || ch == '\n' {
                line += usize::from(ch == '\r' || !previous_cr);
                line_start = index + 1;
            }
            previous_cr = ch == '\r';
        }
        let column = js::len(&prefix[line_start..]) + 1;
        return format!("{problem} at position {position} (line {line} column {column})");
    }
    let Some(token) = source[byte..].chars().next() else {
        return "Unexpected end of JSON input".into();
    };
    if matches!(source, "undefined" | "NaN" | "Infinity" | "[object Object]") {
        return format!("\"{source}\" is not valid JSON");
    }
    let units: Vec<u16> = source.encode_utf16().collect();
    let (start, end) = if units.len() <= 20 {
        (0, units.len())
    } else {
        (position.saturating_sub(10), (position + 10).min(units.len()))
    };
    let before = if start == 0 { "" } else { "..." };
    let after = if end == units.len() { "" } else { "..." };
    let excerpt = String::from_utf16_lossy(&units[start..end]);
    format!("Unexpected token '{token}', {before}\"{excerpt}\"{after} is not valid JSON")
}

struct JsonStore<'a> {
    root: &'a Path,
    io: &'a dyn MiniAppIo,
}

impl JsonStore<'_> {
    fn load(&self) -> Result<Vec<Value>> {
        let path = self.root.join(JSON_FILE);
        if !self.io.exists(&path) {
            return Ok(Vec::new());
        }
        let data = parse_json(&self.io.read_utf8(&path)?)?;
        array(value(&data, "apps")).map(<[Value]>::to_vec).ok_or_else(|| "mini-apps.json is damaged".into())
    }

    fn save(&self, apps: Vec<Value>) -> Result<()> {
        let name = format!("{JSON_FILE}.{}.tmp", self.io.pid());
        let tmp = self.root.join(&name);
        let data = obj([("v", num(1)), ("apps", Value::Arr(apps))]).write();
        let saved = self.io.write_utf8(&tmp, &data).and_then(|()| self.io.rename(&tmp, &self.root.join(JSON_FILE)));
        if saved.is_err() {
            self.io.remove_file(self.root, &name)?;
        }
        saved
    }

    fn versions<'a>(app: &'a Value, method: &str) -> Result<&'a [Value]> {
        if let Some(versions) = array(value(app, "versions")) {
            return Ok(versions);
        }
        let error = match app.get("versions") {
            None => format!("Cannot read properties of undefined (reading '{method}')"),
            Some(Value::Null) => format!("Cannot read properties of null (reading '{method}')"),
            Some(_) => format!("a.versions.{method} is not a function"),
        };
        Err(error)
    }

    fn latest(app: &Value) -> Result<Option<&Value>> {
        let last = Self::versions(app, "at")?.last()
            .ok_or_else(|| "Cannot read properties of undefined (reading 'version')".to_owned())?;
        check_property(last, "version")?;
        Ok(last.get("version"))
    }

    fn find_version<'a>(app: &'a Value, version: Option<&Value>, method: &str) -> Result<Option<&'a Value>> {
        for entry in Self::versions(app, method)? {
            check_property(entry, "version")?;
            if same_version(entry.get("version"), version) {
                return Ok(Some(entry));
            }
        }
        Ok(None)
    }

    fn record(app: &Value) -> Result<Value> {
        check_property(app, "id")?;
        let latest = Self::latest(app)?;
        let current = app.get("currentVersion");
        let saved = Self::find_version(app, current, "find")?
            .ok_or_else(|| "Cannot read properties of undefined (reading 'manifest')".to_owned())?;
        // Undefined fields of an externally written record are omitted by JSON.stringify.
        Ok(Value::Obj([
            ("id", app.get("id")), ("currentVersion", current), ("latestVersion", latest),
            ("manifest", saved.get("manifest")), ("createdAt", app.get("createdAt")), ("updatedAt", app.get("updatedAt")),
        ].into_iter().filter_map(|(key, value)| value.map(|v| (key.into(), v.clone()))).collect()))
    }

    fn change(&self, id: &str, edit: impl FnOnce(&mut Value) -> Result<()>) -> Result<Value> {
        let mut apps = self.load()?;
        let index = find_app(&apps, id)?.ok_or_else(|| missing(id))?;
        edit(&mut apps[index])?;
        let app = apps[index].clone();
        self.save(apps)?;
        Self::record(&app)
    }
}

fn check_property(input: &Value, key: &str) -> Result<()> {
    if *input == Value::Null {
        return Err(format!("Cannot read properties of null (reading '{key}')"));
    }
    Ok(())
}

fn has_id(app: &Value, id: &str) -> Result<bool> {
    check_property(app, "id")?;
    Ok(value(app, "id").as_str() == Some(id))
}

fn find_app(apps: &[Value], id: &str) -> Result<Option<usize>> {
    for (index, app) in apps.iter().enumerate() {
        if has_id(app, id)? {
            return Ok(Some(index));
        }
    }
    Ok(None)
}

fn same_version(a: Option<&Value>, b: Option<&Value>) -> bool {
    match (a, b) {
        (Some(left @ Value::Num(_)), Some(right @ Value::Num(_))) => left.as_f64() == right.as_f64(),
        (Some(Value::Arr(_) | Value::Obj(_)), _) => false,
        _ => a == b,
    }
}

fn set(app: &mut Value, key: &str, new: Value) {
    if let Value::Obj(fields) = app {
        if let Some((_, old)) = fields.iter_mut().find(|(k, _)| k == key) {
            *old = new;
        } else {
            fields.push((key.into(), new));
        }
    }
}

fn tx<T>(db: &mut dyn MiniAppDb, work: impl FnOnce(&mut dyn MiniAppDb) -> Result<T>) -> Result<T> {
    db.exec("BEGIN IMMEDIATE")?;
    let result = work(db).and_then(|out| {
        db.exec("COMMIT")?;
        Ok(out)
    });
    if result.is_err() {
        db.exec("ROLLBACK")?;
    }
    result
}

fn one(db: &mut dyn MiniAppDb, sql: &str, args: &[Value]) -> Result<Option<Value>> {
    Ok(db.query(sql, args)?.into_iter().next())
}

fn db_row(db: &mut dyn MiniAppDb, id: &Value) -> Result<Option<Value>> {
    one(db, "SELECT * FROM mini_apps WHERE id = ?", std::slice::from_ref(id))
}

fn db_latest(db: &mut dyn MiniAppDb, id: &Value) -> Result<Value> {
    let row = one(db, "SELECT MAX(version) AS v FROM mini_app_versions WHERE app_id = ?", std::slice::from_ref(id))?;
    Ok(Value::number(row.as_ref().and_then(|r| value(r, "v").as_f64()).unwrap_or(0.0)))
}

fn db_record(db: &mut dyn MiniAppDb, row: &Value) -> Result<Value> {
    let id = value(row, "id");
    let current = value(row, "current_version");
    let saved = one(db, "SELECT manifest FROM mini_app_versions WHERE app_id = ? AND version = ?",
        &[id.clone(), current.clone()])?
        .ok_or_else(|| "Cannot read properties of undefined (reading 'manifest')".to_owned())?;
    Ok(record(id.clone(), current.clone(), db_latest(db, id)?, parse_json(string(&saved, "manifest"))?,
        value(row, "created_at").clone(), value(row, "updated_at").clone()))
}

fn db_must_get(db: &mut dyn MiniAppDb, id: &Value) -> Result<Value> {
    let row = db_row(db, id)?.ok_or_else(|| missing(&js_string(id)))?;
    db_record(db, &row)
}

fn db_update(db: &mut dyn MiniAppDb, id: Value, version: Value, now: Value) -> Result<()> {
    db.run("UPDATE mini_apps SET current_version = ?, updated_at = ? WHERE id = ?", &[version, now, id])
}

impl MiniAppStore<'_> {
    /// Installs a validated manifest at version 1.
    pub fn create(&mut self, manifest: &Value) -> Result<Value> {
        let manifest = clean_manifest(manifest)?;
        let id = value(&manifest, "id").clone();
        let name = string(&manifest, "id");
        match &mut self.backend {
            Backend::Json(root) => {
                let store = JsonStore { root, io: self.io };
                let mut apps = store.load()?;
                if find_app(&apps, name)?.is_some() {
                    return Err(duplicate(name));
                }
                let now = num(self.io.now_ms());
                let app = obj([
                    ("id", id), ("currentVersion", num(1)), ("createdAt", now.clone()), ("updatedAt", now.clone()),
                    ("versions", Value::Arr(vec![version_row(num(1), manifest, now)])),
                ]);
                apps.push(app.clone());
                store.save(apps)?;
                JsonStore::record(&app)
            }
            Backend::Sqlite(db) => tx(db.as_mut(), |db| {
                if db_row(db, &id)?.is_some() {
                    return Err(duplicate(name));
                }
                let now = num(self.io.now_ms());
                db.run("INSERT INTO mini_apps (id, current_version, created_at, updated_at) VALUES (?, 1, ?, ?)",
                    &[id.clone(), now.clone(), now.clone()])?;
                db.run("INSERT INTO mini_app_versions (app_id, version, manifest, created_at) VALUES (?, 1, ?, ?)",
                    &[id.clone(), Value::text(manifest.write()), now])?;
                db_must_get(db, &id)
            }),
        }
    }

    /// Lists current records, newest change first, with an id tie-break.
    pub fn list(&mut self) -> Result<Vec<Value>> {
        match &mut self.backend {
            Backend::Json(root) => {
                let mut apps = JsonStore { root, io: self.io }.load()?;
                if apps.len() > 1 && apps.contains(&Value::Null) {
                    check_property(&Value::Null, "updatedAt")?;
                }
                apps.sort_by(|a, b| {
                    let updated = |app| value(app, "updatedAt").as_f64().unwrap_or(f64::NAN);
                    updated(b).partial_cmp(&updated(a)).unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| string(a, "id").encode_utf16().cmp(string(b, "id").encode_utf16()))
                });
                apps.iter().map(JsonStore::record).collect()
            }
            Backend::Sqlite(db) => db.query("SELECT * FROM mini_apps ORDER BY updated_at DESC, id", &[])?
                .iter().map(|row| db_record(db.as_mut(), row)).collect(),
        }
    }

    /// Gets the current record, if the app exists.
    pub fn get(&mut self, id: &str) -> Result<Option<Value>> {
        match &mut self.backend {
            Backend::Json(root) => {
                let apps = JsonStore { root, io: self.io }.load()?;
                find_app(&apps, id)?.map(|index| JsonStore::record(&apps[index])).transpose()
            }
            Backend::Sqlite(db) => db_row(db.as_mut(), &Value::text(id))?
                .map(|row| db_record(db.as_mut(), &row)).transpose(),
        }
    }

    /// Reads all saved versions, oldest first.
    pub fn versions(&mut self, id: &str) -> Result<Value> {
        match &mut self.backend {
            Backend::Json(root) => {
                let apps = JsonStore { root, io: self.io }.load()?;
                Ok(find_app(&apps, id)?.and_then(|index| apps[index].get("versions"))
                    .filter(|versions| **versions != Value::Null)
                    .cloned().unwrap_or_else(|| Value::Arr(Vec::new())))
            }
            Backend::Sqlite(db) => db.query(
                "SELECT version, manifest, created_at FROM mini_app_versions WHERE app_id = ? ORDER BY version",
                &[Value::text(id)])?.iter().map(|row| {
                    Ok(version_row(value(row, "version").clone(), parse_json(string(row, "manifest"))?,
                        value(row, "created_at").clone()))
                }).collect::<Result<Vec<_>>>().map(Value::Arr),
        }
    }

    /// Saves a validated manifest as the next version and makes it current.
    pub fn new_version(&mut self, manifest: &Value) -> Result<Value> {
        let manifest = clean_manifest(manifest)?;
        let id = value(&manifest, "id").clone();
        match &mut self.backend {
            Backend::Json(root) => JsonStore { root, io: self.io }.change(&js_string(&id), |app| {
                let now = num(self.io.now_ms());
                let version = match JsonStore::latest(app)? {
                    Some(v @ (Value::Str(_) | Value::Obj(_) | Value::Arr(_))) => Value::text(format!("{}1", js_string(v))),
                    Some(Value::Null | Value::Bool(false)) => num(1),
                    Some(Value::Bool(true)) => num(2),
                    newest => Value::number(newest.and_then(Value::as_f64).unwrap_or(f64::NAN) + 1.0),
                };
                let mut versions = JsonStore::versions(app, "push")?.to_vec();
                versions.push(version_row(version.clone(), manifest, now.clone()));
                set(app, "versions", Value::Arr(versions));
                set(app, "currentVersion", version);
                set(app, "updatedAt", now);
                Ok(())
            }),
            Backend::Sqlite(db) => tx(db.as_mut(), |db| {
                if db_row(db, &id)?.is_none() {
                    return Err(missing(&js_string(&id)));
                }
                let next = Value::number(db_latest(db, &id)?.as_f64().unwrap_or_default() + 1.0);
                let now = num(self.io.now_ms());
                db.run("INSERT INTO mini_app_versions (app_id, version, manifest, created_at) VALUES (?, ?, ?, ?)",
                    &[id.clone(), next.clone(), Value::text(manifest.write()), now.clone()])?;
                db_update(db, id.clone(), next, now)?;
                db_must_get(db, &id)
            }),
        }
    }

    /// Makes a saved version current and preserves the complete version history.
    pub fn rollback(&mut self, id: &str, version: &Value) -> Result<Value> {
        if !is_version(version) {
            return Err(format!("bad version: {}", js_string(version)));
        }
        let version = Value::number(version.as_f64().unwrap_or_default());
        match &mut self.backend {
            Backend::Json(root) => JsonStore { root, io: self.io }.change(id, |app| {
                if JsonStore::find_version(app, Some(&version), "some")?.is_none() {
                    return Err(no_version(id, &version));
                }
                set(app, "currentVersion", version);
                set(app, "updatedAt", num(self.io.now_ms()));
                Ok(())
            }),
            Backend::Sqlite(db) => tx(db.as_mut(), |db| {
                let key = Value::text(id);
                if db_row(db, &key)?.is_none() {
                    return Err(missing(id));
                }
                if one(db, "SELECT 1 FROM mini_app_versions WHERE app_id = ? AND version = ?", &[key.clone(), version.clone()])?.is_none() {
                    return Err(no_version(id, &version));
                }
                db_update(db, key.clone(), version, num(self.io.now_ms()))?;
                db_must_get(db, &key)
            }),
        }
    }

    /// Uninstalls the app with its history. Returns whether the app was present.
    pub fn remove(&mut self, id: &str) -> Result<bool> {
        match &mut self.backend {
            Backend::Json(root) => {
                let store = JsonStore { root, io: self.io };
                let apps = store.load()?;
                let count = apps.len();
                let mut left = Vec::with_capacity(count);
                for app in apps {
                    if !has_id(&app, id)? {
                        left.push(app);
                    }
                }
                if left.len() == count {
                    return Ok(false);
                }
                store.save(left)?;
                Ok(true)
            }
            Backend::Sqlite(db) => tx(db.as_mut(), |db| {
                let id = Value::text(id);
                if db_row(db, &id)?.is_none() {
                    return Ok(false);
                }
                let args = &[id];
                db.run("DELETE FROM mini_app_versions WHERE app_id = ?", args)?;
                db.run("DELETE FROM mini_apps WHERE id = ?", args)?;
                Ok(true)
            }),
        }
    }

    /// Closes the SQLite handle. JSON storage holds no open handle.
    pub fn close(&mut self) -> Result<()> {
        match &mut self.backend {
            Backend::Json(_) => Ok(()),
            Backend::Sqlite(db) => db.close(),
        }
    }
}
