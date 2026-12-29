//! `mcpb.ts`, part 1: the checks of a `.mcpb` / `.dxt` extension's `manifest.json` and of the settings the user fills in
//! (library only, no endpoint). Nothing here touches the disk: the platform, the home folder and the way a path is joined
//! are given by the caller. The ZIP and its entry names are [`crate::zip`], the signature is [`crate::mcpb_signature`].

use std::sync::OnceLock;

use grep_matcher::Matcher;
use grep_regex::RegexMatcher;
use kesher_base::js;

use crate::js_coerce::{as_parsed, number, string};
use crate::json::{Value, Wire};
use crate::zip::safe_entry_name;
use crate::{record, string_union};

/// The platforms a manifest can name.
const PLATFORMS: [&str; 3] = ["darwin", "win32", "linux"];

/// The names every JavaScript object inherits: `given[name]` finds something even when nothing was entered.
const INHERITED: [&str; 12] = [
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
    "__proto__",
];

/// A manifest or bundle that cannot be installed; the message says why.
#[derive(Debug, Clone, PartialEq)]
pub struct McpbError {
    /// What is wrong, in English.
    pub message: String,
    /// The same in Hebrew, where the page should show it.
    pub he: Option<String>,
}

impl McpbError {
    /// An error with its text.
    pub fn new(message: impl Into<String>, he: Option<&str>) -> McpbError {
        McpbError { message: message.into(), he: he.map(str::to_string) }
    }
}

impl std::fmt::Display for McpbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for McpbError {}

fn refuse<T>(message: impl Into<String>) -> Result<T, McpbError> {
    Err(McpbError::new(message, None))
}

string_union!(
    /// What a setting holds.
    FieldType { Text => "string", Number => "number", Boolean => "boolean", Directory => "directory", File => "file", }
);

record!(
    /// A setting the user fills in before the server starts (`user_config`).
    McpbField {
        kind: FieldType => "type",
        title: String => "title",
        description: Option<String> => "description",
        required: bool => "required",
        /// Kept sealed, and never shown again.
        sensitive: bool => "sensitive",
        /// A list of values.
        multiple: bool => "multiple",
        default: Option<Value> => "default",
        min: Option<f64> => "min",
        max: Option<f64> => "max",
    }
);

record!(
    /// How to start the server on one platform.
    McpbCommand {
        command: String => "command",
        args: Vec<String> => "args",
        /// An object of strings.
        env: Value => "env",
    }
);

record!(
    /// The replacements of one platform (`mcp_config.platform_overrides`).
    McpbOverride {
        command: Option<String> => "command",
        args: Option<Vec<String>> => "args",
        env: Option<Value> => "env",
    }
);

record!(
    /// A tool the manifest names.
    McpbTool {
        name: String => "name",
        description: String => "description",
    }
);

/// A checked manifest.
#[derive(Debug, Clone, PartialEq)]
pub struct McpbManifest {
    /// `manifest_version` (or the old `dxt_version`).
    pub spec: String,
    pub name: String,
    pub display_name: String,
    pub version: String,
    pub description: String,
    pub author: Option<String>,
    /// `node`, `python` or `binary`.
    pub kind: String,
    pub entry_point: String,
    /// The start command from `mcp_config`, with `${…}` still in it.
    pub config: McpbCommand,
    pub overrides: Vec<(&'static str, McpbOverride)>,
    pub user_config: Vec<(String, McpbField)>,
    /// `compatibility.platforms`, when the manifest limits them.
    pub platforms: Option<Vec<String>>,
    /// `compatibility.runtimes`, an object of strings (shown to the user; not enforced).
    pub runtimes: Value,
    pub tools: Vec<McpbTool>,
}

/// The settings list as JSON, in its order.
pub fn user_config_value(fields: &[(String, McpbField)]) -> Value {
    Value::Obj(fields.iter().map(|(k, f)| (k.clone(), f.to_value())).collect())
}

impl McpbManifest {
    /// The JSON the TypeScript writes for this manifest.
    pub fn to_value(&self) -> Value {
        let mut out: Vec<(String, Value)> = Vec::new();
        let mut put = |key: &str, value: Value| out.push((key.to_string(), value));
        put("spec", Value::text(&self.spec));
        put("name", Value::text(&self.name));
        put("displayName", Value::text(&self.display_name));
        put("version", Value::text(&self.version));
        put("description", Value::text(&self.description));
        if let Some(author) = &self.author {
            put("author", Value::text(author));
        }
        put("type", Value::text(&self.kind));
        put("entryPoint", Value::text(&self.entry_point));
        put("config", self.config.to_value());
        put("overrides", Value::Obj(self.overrides.iter().map(|(p, o)| (p.to_string(), o.to_value())).collect()));
        put("userConfig", user_config_value(&self.user_config));
        if let Some(platforms) = &self.platforms {
            put("platforms", platforms.to_value());
        }
        put("runtimes", self.runtimes.clone());
        put("tools", self.tools.to_value());
        Value::Obj(out)
    }
}

fn str_of(v: Option<&Value>, max: usize) -> Option<String> {
    let trimmed = js::trim(v?.as_str()?);
    (!trimmed.is_empty()).then(|| js::head(trimmed, max).to_string())
}

fn obj(v: Option<&Value>) -> Option<&Value> {
    v.filter(|v| matches!(v, Value::Obj(_)))
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(members)) => members,
        _ => &[],
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn strs(v: Option<&Value>) -> Vec<String> {
    items(v).iter().filter_map(Value::as_str).take(100).map(str::to_string).collect()
}

fn str_map(v: Option<&Value>) -> Value {
    Value::Obj(members(v).iter().filter(|(_, v)| v.as_str().is_some()).take(100).cloned().collect())
}

/// Reads and checks a bundle's `manifest.json` for `platform` (Node's `process.platform`).
///
/// # Errors
///
/// When it is not valid, or not for this platform.
pub fn parse_manifest(text: &str, platform: &str) -> Result<McpbManifest, McpbError> {
    let parsed = Value::parse(text).map(as_parsed);
    let Some(j) = obj(parsed.as_ref()) else { return refuse("manifest.json is not valid JSON.") };
    // Both names count: the old `dxt_version`, and `manifest_version`.
    let Some(spec) = str_of(j.get("manifest_version"), 20).or_else(|| str_of(j.get("dxt_version"), 20)) else {
        return refuse("manifest.json has no manifest_version (or dxt_version).");
    };
    let name = str_of(j.get("name"), 100);
    let version = str_of(j.get("version"), 50);
    let description = str_of(j.get("description"), 2000);
    let Some(name) = name else { return refuse("manifest.json has no name.") };
    let Some(version) = version else { return refuse("manifest.json has no version.") };
    let Some(description) = description else { return refuse("manifest.json has no description.") };
    let server = obj(j.get("server"));
    let kind = match server.and_then(|s| s.get("type")).and_then(Value::as_str) {
        Some(kind @ ("node" | "python" | "binary")) => kind,
        _ => return refuse(r#"server.type must be "node", "python" or "binary"."#),
    };
    let entry_point = str_of(server.and_then(|s| s.get("entry_point")), 300).filter(|e| safe_entry_name(e).is_some());
    let Some(entry_point) = entry_point else { return refuse("server.entry_point is missing or points outside the bundle.") };
    let mc = obj(server.and_then(|s| s.get("mcp_config")));
    let at = |key: &str| mc.and_then(|mc| mc.get(key));
    // Without mcp_config the type says how to start it: node/python run the entry point, a binary is the entry point.
    let in_bundle = format!("${{__dirname}}/{entry_point}");
    let (fallback_command, fallback_args) = match kind {
        "binary" => (in_bundle, Vec::new()),
        "node" => ("node".to_string(), vec![in_bundle]),
        _ => ("python".to_string(), vec![in_bundle]),
    };
    let config = McpbCommand {
        command: str_of(at("command"), 500).unwrap_or(fallback_command),
        args: if mc.is_some() { strs(at("args")) } else { fallback_args },
        env: str_map(at("env")),
    };
    let mut overrides = Vec::new();
    for p in PLATFORMS {
        let Some(o) = obj(obj(at("platform_overrides")).and_then(|all| all.get(p))) else { continue };
        overrides.push((
            p,
            McpbOverride {
                command: str_of(o.get("command"), 500),
                args: matches!(o.get("args"), Some(Value::Arr(_))).then(|| strs(o.get("args"))),
                env: obj(o.get("env")).map(|env| str_map(Some(env))),
            },
        ));
    }
    let user_config = parse_user_config(j.get("user_config"))?;
    let compat = obj(j.get("compatibility"));
    let platforms: Vec<String> = items(compat.and_then(|c| c.get("platforms")))
        .iter()
        .filter_map(Value::as_str)
        .filter(|p| PLATFORMS.contains(p))
        .map(str::to_string)
        .collect();
    if !platforms.is_empty() && !platforms.iter().any(|p| p == platform) {
        return refuse(format!("This extension is for {}, not for this computer ({platform}).", platforms.join(", ")));
    }
    let author = str_of(obj(j.get("author")).and_then(|a| a.get("name")), 100);
    let tools = items(j.get("tools"))
        .iter()
        .take(200)
        .filter_map(|t| {
            let t = obj(Some(t))?;
            Some(McpbTool { name: str_of(t.get("name"), 100)?, description: str_of(t.get("description"), 300).unwrap_or_default() })
        })
        .collect();
    Ok(McpbManifest {
        spec,
        display_name: str_of(j.get("display_name"), 100).unwrap_or_else(|| name.clone()),
        name,
        version,
        description,
        author,
        kind: kind.to_string(),
        entry_point,
        config,
        overrides,
        user_config,
        platforms: (!platforms.is_empty()).then_some(platforms),
        runtimes: str_map(compat.and_then(|c| c.get("runtimes"))),
        tools,
    })
}

/// `/^[A-Za-z_][\w.-]{0,63}$/`
fn field_name() -> &'static RegexMatcher {
    static RULE: OnceLock<RegexMatcher> = OnceLock::new();
    // `\A` and `\z`: the matcher's `^` and `$` also match at line breaks. `\w` is ASCII without the u flag.
    RULE.get_or_init(|| js::pattern(r"\A[A-Za-z_][A-Za-z0-9_.\-]{0,63}\z", false))
}

/// Reads a manifest's settings list (`user_config` of an extension, `userConfig` of a Claude Code plugin). Not an object
/// gives none; at most 50 fields are read.
///
/// # Errors
///
/// When a field's name or type is not valid.
pub fn parse_user_config(list: Option<&Value>) -> Result<Vec<(String, McpbField)>, McpbError> {
    let list = list.cloned().map(as_parsed);
    let mut out = Vec::new();
    for (key, raw) in members(list.as_ref()).iter().take(50) {
        let f = obj(Some(raw)).filter(|_| field_name().is_match(key.as_bytes()).unwrap_or(false));
        let Some(f) = f else { return refuse(format!("user_config \"{}\" is not valid.", js::head(key, 40))) };
        let Some(kind) = f.get("type").and_then(FieldType::from_value) else { return refuse(format!("user_config \"{key}\" has an unknown type.")) };
        // Assigning `__proto__` in JavaScript adds no member.
        if key == "__proto__" {
            continue;
        }
        let default = f.get("default").filter(|d| match d {
            Value::Str(_) | Value::Num(_) | Value::Bool(_) => true,
            Value::Arr(all) => all.iter().all(|x| x.as_str().is_some()),
            _ => false,
        });
        let is_true = |name: &str| f.get(name) == Some(&Value::Bool(true));
        out.push((
            key.clone(),
            McpbField {
                kind,
                title: str_of(f.get("title"), 120).unwrap_or_else(|| key.clone()),
                description: str_of(f.get("description"), 600),
                required: is_true("required"),
                sensitive: is_true("sensitive"),
                multiple: is_true("multiple"),
                default: default.cloned(),
                min: f.get("min").and_then(Value::as_f64),
                max: f.get("max").and_then(Value::as_f64),
            },
        ));
    }
    Ok(out)
}

/// What [`check_user_config`] found.
#[derive(Debug, Clone, PartialEq)]
pub struct Checked {
    /// The values to keep: a string, number, boolean or list of strings each.
    pub values: Vec<(String, Value)>,
    /// `required`, `number` or `range` for each field that is wrong or missing.
    pub errors: Vec<(String, &'static str)>,
}

impl Checked {
    /// The JSON the TypeScript writes: `{ values, errors }`.
    pub fn to_value(&self) -> Value {
        let errors = self.errors.iter().map(|(k, e)| (k.clone(), Value::text(*e))).collect();
        Value::Obj(vec![("values".into(), Value::Obj(self.values.clone())), ("errors".into(), Value::Obj(errors))])
    }
}

fn empty(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => true,
        Some(Value::Str(s)) => s.is_empty(),
        Some(Value::Arr(items)) => items.is_empty(),
        Some(_) => false,
    }
}

/// `given[key]`, with what an object inherits under a few names (a function, or `Object.prototype`) as its `String`.
fn entered(given: &Value, key: &str) -> Option<Value> {
    if let Some(v) = given.get(key) {
        return Some(v.clone());
    }
    INHERITED.contains(&key).then(|| {
        Value::Str(match key {
            "__proto__" => "[object Object]".to_string(),
            "constructor" => "function Object() { [native code] }".to_string(),
            name => format!("function {name}() {{ [native code] }}"),
        })
    })
}

/// Checks the user's settings (`given`, an object) against `user_config` and fills the defaults. `expand` fills the
/// manifest's own `${HOME}` and the like in a default.
pub fn check_user_config(fields: &[(String, McpbField)], given: &Value, expand: &dyn Fn(&str) -> String) -> Checked {
    let given = as_parsed(given.clone());
    let mut values = Vec::new();
    let mut errors = Vec::new();
    for (key, f) in fields {
        let mut v = entered(&given, key);
        if empty(v.as_ref()) {
            v = f.default.clone();
        }
        // Also a default that was saved as it is. What the user typed stays.
        if f.default.is_some() && v.as_ref().map(Value::write) == f.default.as_ref().map(Value::write) {
            v = v.map(|v| match v {
                Value::Arr(items) => Value::Arr(items.iter().map(|x| Value::Str(expand(&string(x)))).collect()),
                Value::Str(s) => Value::Str(expand(&s)),
                other => other,
            });
        }
        // Assigning `__proto__` in JavaScript adds no member, neither to the values nor to the errors.
        let kept = key != "__proto__";
        let mut wrong = |why: &'static str| {
            if kept {
                errors.push((key.clone(), why));
            }
        };
        let v = match v {
            Some(v) if !empty(Some(&v)) => v,
            _ => {
                if f.required {
                    wrong("required");
                }
                continue;
            }
        };
        let value = if f.multiple {
            let list = match &v {
                Value::Arr(items) => items.iter().map(string).collect::<Vec<_>>(),
                one => vec![string(one)],
            };
            Value::Arr(list.into_iter().take(100).map(Value::Str).collect())
        } else if f.kind == FieldType::Number {
            let n = number(&v);
            if !n.is_finite() {
                wrong("number");
                continue;
            }
            if f.min.is_some_and(|min| n < min) || f.max.is_some_and(|max| n > max) {
                wrong("range");
                continue;
            }
            Value::number(n)
        } else if f.kind == FieldType::Boolean {
            Value::Bool(v == Value::Bool(true) || v.as_str() == Some("true"))
        } else {
            Value::Str(js::head(&string(&v), 4000).to_string())
        };
        if kept {
            values.push((key.clone(), value));
        }
    }
    Checked { values, errors }
}

record!(
    /// Where `${HOME}` and the folders named in a manifest point.
    McpbPaths {
        home: String => "home",
        desktop: String => "desktop",
        documents: String => "documents",
        downloads: String => "downloads",
    }
);

/// The user's usual folders under `home`. `join` puts a path together as this computer does (Node's `path.join`).
pub fn default_paths(home: &str, join: &dyn Fn(&[&str]) -> String) -> McpbPaths {
    McpbPaths { home: home.to_string(), desktop: join(&[home, "Desktop"]), documents: join(&[home, "Documents"]), downloads: join(&[home, "Downloads"]) }
}
