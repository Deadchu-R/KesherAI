//! The plugin store (`packages/core/src/plugin-store.ts`): the index check, what may be installed, the checksum, the
//! download cap, the safe unpack and the phone's install requests. The network, the disk, the clock and the random
//! ids are the caller's. Library only: nothing calls it yet.
//!
//! The index and the manifest are checked as the TypeScript's zod schemas do it, so a refusal carries the same text.
//! Two texts cannot be the same: V8's own message for a manifest that is not JSON, and fflate's for a broken DEFLATE
//! stream (all of them read "invalid zip data" here).

use crate::hash::sha256;
use crate::js_coerce;
use crate::json::Value;
use kesher_base::js;
use std::path::{Path, PathBuf};

/// The schemas' patterns, by hand: they are anchored runs of ASCII classes (but for the last).
mod is {

    /// Whether a text is what a pattern asks for.
    pub(super) type Found = fn(&str) -> bool;

    fn run(s: &str, min: usize, max: usize, class: fn(u8) -> bool) -> bool {
        (min..=max).contains(&s.len()) && s.bytes().all(class)
    }

    fn lower(b: u8) -> bool {
        b.is_ascii_lowercase() || b.is_ascii_digit()
    }

    fn lower_dash(b: u8) -> bool {
        lower(b) || b == b'-'
    }

    fn file_name(b: u8) -> bool {
        b.is_ascii_alphanumeric() || b"_.-".contains(&b)
    }

    fn head_then(s: &str, max: usize) -> bool {
        s.bytes().next().is_some_and(lower) && run(&s[1..], 0, max, lower_dash)
    }

    pub(super) fn store_id(s: &str) -> bool {
        head_then(s, 60)
    }

    pub(super) fn manifest_id(s: &str) -> bool {
        head_then(s, usize::MAX)
    }

    pub(super) fn part_id(s: &str) -> bool {
        run(s, 1, usize::MAX, lower_dash)
    }

    pub(super) fn kind(s: &str) -> bool {
        run(s, 1, 30, lower_dash)
    }

    pub(super) fn file_type(s: &str) -> bool {
        run(s, 1, 8, lower)
    }

    pub(super) fn program_id(s: &str) -> bool {
        run(s, 1, usize::MAX, |b| lower(b) || b == b'_')
    }

    pub(super) fn semver(s: &str) -> bool {
        s.split('.').count() == 3 && s.split('.').all(|n| run(n, 1, usize::MAX, |b| b.is_ascii_digit()))
    }

    pub(super) fn repo(s: &str) -> bool {
        s.split_once('/').is_some_and(|(owner, name)| run(owner, 1, 60, file_name) && run(name, 1, 100, file_name))
    }

    pub(super) fn asset(s: &str) -> bool {
        s.strip_suffix(".zip").is_some_and(|stem| run(stem, 1, 100, file_name))
    }

    pub(super) fn hex64(s: &str) -> bool {
        run(s, 64, 64, |b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }

    /// `^(?!\/)(?![a-zA-Z]:)(?!.*\.\.)[^\0]+$`: the `.` of the third look-ahead stops at the first line's end.
    pub(super) fn rel_path(s: &str) -> bool {
        let first_line = s.split(['\n', '\r', '\u{2028}', '\u{2029}']).next().unwrap_or("");
        let drive = s.len() >= 2 && s.as_bytes()[0].is_ascii_alphabetic() && s.as_bytes()[1] == b':';
        !s.is_empty() && !s.contains('\0') && !s.starts_with('/') && !drive && !first_line.contains("..")
    }
}

use is::Found;

/// Biggest zip the store accepts, and limits on what it unpacks.
const MAX_ZIP: f64 = 50.0 * 1024.0 * 1024.0;
const MAX_FILES: usize = 2000;
const MAX_UNPACKED: u64 = 150 * 1024 * 1024;
const MAX_SAFE: f64 = 9_007_199_254_740_991.0;
/// How long a download may take.
pub const DOWNLOAD_TIMEOUT_MS: u64 = 120_000;

/// A pattern: its JavaScript source (for the message), the test, and the message when it is not zod's own.
struct Re(&'static str, Found, Option<&'static str>);

enum T {
    /// A string of `min..=max` code points (as zod counts them) that matches the pattern.
    Str(usize, usize, Option<Re>),
    Url,
    /// A safe integer in `min..=max`.
    Int(f64, f64),
    Bool,
    One,
    Enum(&'static [&'static str]),
    Arr(&'static T, usize, usize),
    Obj(&'static [F]),
}

enum P {
    Required,
    Optional,
    /// Filled in with this JSON when the member is missing.
    Default(&'static str),
}

struct F(&'static str, T, P);

const ANY: usize = usize::MAX;
const TEXT: T = T::Str(0, ANY, None);
const PERMISSIONS: &[&str] = &["files", "network", "models", "engines"];
const BILINGUAL: T = T::Obj(&[F("he", T::Str(1, 400, None), P::Required), F("en", T::Str(1, 400, None), P::Required)]);

const ENTRY: T = T::Obj(&[
    F("id", T::Str(0, ANY, Some(Re(r"^[a-z0-9][a-z0-9-]{0,60}$", is::store_id, Some("lower-case letters, digits and '-'")))), P::Required),
    F("name", BILINGUAL, P::Required),
    F("description", BILINGUAL, P::Required),
    F("version", T::Str(0, ANY, Some(Re(r"^\d+\.\d+\.\d+$", is::semver, Some("semver, like 1.2.3")))), P::Required),
    F("author", T::Str(1, 80, None), P::Required),
    F("repo", T::Str(0, ANY, Some(Re(r"^[A-Za-z0-9_.-]{1,60}\/[A-Za-z0-9_.-]{1,100}$", is::repo, Some("owner/name on GitHub")))), P::Required),
    F("asset", T::Str(0, ANY, Some(Re(r"^[A-Za-z0-9_.-]{1,100}\.zip$", is::asset, None))), P::Optional),
    F("permissions", T::Arr(&T::Enum(PERMISSIONS), 0, 4), P::Default("[]")),
    F("size", T::Int(1.0, MAX_ZIP), P::Required),
    F("sha256", T::Str(0, ANY, Some(Re(r"^[0-9a-f]{64}$", is::hex64, Some("64 hex digits, lower case")))), P::Required),
]);

const INDEX: T = T::Obj(&[F("schema", T::One, P::Required), F("plugins", T::Arr(&ENTRY, 0, 500), P::Required)]);

const REL_PATH: T = T::Str(0, ANY, Some(Re(r"^(?!\/)(?![a-zA-Z]:)(?!.*\.\.)[^\0]+$", is::rel_path, Some("a path inside the plugin folder"))));
const PART_ID: T = T::Str(0, ANY, Some(Re(r"^[a-z0-9-]+$", is::part_id, None)));

const UI: T = T::Obj(&[
    F(
        "pages",
        T::Arr(
            &T::Obj(&[
                F("id", PART_ID, P::Required),
                F("title", TEXT, P::Required),
                F("icon", T::Str(0, 4, None), P::Optional),
                F("file", REL_PATH, P::Required),
                F("layout", T::Enum(&["page", "app"]), P::Default("\"page\"")),
            ]),
            0,
            ANY,
        ),
        P::Default("[]"),
    ),
    F("panels", T::Arr(&T::Obj(&[F("id", PART_ID, P::Required), F("title", TEXT, P::Required), F("file", REL_PATH, P::Required)]), 0, ANY), P::Default("[]")),
    F(
        "surfaces",
        T::Arr(
            &T::Obj(&[
                F("id", PART_ID, P::Required),
                F("title", T::Obj(&[F("he", T::Str(1, 60, None), P::Required), F("en", T::Str(1, 60, None), P::Required)]), P::Required),
                F("kinds", T::Arr(&T::Str(0, ANY, Some(Re(r"^[a-z0-9-]{1,30}$", is::kind, None))), 1, 8), P::Required),
                F("fileTypes", T::Arr(&T::Str(0, ANY, Some(Re(r"^[a-z0-9]{1,8}$", is::file_type, None))), 0, 16), P::Default("[]")),
                F("card", REL_PATH, P::Optional),
                F("panel", REL_PATH, P::Required),
                F("phone", T::Enum(&["edit", "view+ask", "open-on-pc"]), P::Default("\"view+ask\"")),
            ]),
            0,
            ANY,
        ),
        P::Default("[]"),
    ),
    F("styles", T::Arr(&REL_PATH, 0, ANY), P::Default("[]")),
    F("composerActions", T::Arr(&T::Obj(&[F("id", TEXT, P::Required), F("label", TEXT, P::Required), F("prompt", TEXT, P::Required)]), 0, ANY), P::Default("[]")),
]);

const PROGRAM: T = T::Obj(&[
    F("id", T::Str(0, ANY, Some(Re(r"^[a-z0-9_]+$", is::program_id, None))), P::Required),
    F("name", TEXT, P::Required),
    F("description", TEXT, P::Required),
    F("command", TEXT, P::Required),
    F("args", T::Arr(&TEXT, 0, ANY), P::Default("[]")),
    F("extraArgs", T::Bool, P::Default("true")),
    F("timeoutSeconds", T::Int(0.0, 3600.0), P::Default("120")),
]);

const MANIFEST: T = T::Obj(&[
    F("id", T::Str(0, ANY, Some(Re(r"^[a-z0-9][a-z0-9-]*$", is::manifest_id, Some("lower-case letters, digits and '-'")))), P::Required),
    F("name", TEXT, P::Required),
    F("version", TEXT, P::Required),
    F("description", TEXT, P::Optional),
    F("author", TEXT, P::Optional),
    F("homepage", T::Url, P::Optional),
    F("main", TEXT, P::Optional),
    F("kesher", T::Obj(&[F("apiVersion", T::Int(f64::NEG_INFINITY, f64::INFINITY), P::Required)]), P::Required),
    F("permissions", T::Arr(&T::Enum(&["network", "filesystem", "shell"]), 0, ANY), P::Default("[]")),
    F("uses", T::Arr(&T::Enum(&["chat", "image", "speech", "video", "sound", "model", "microphone"]), 0, ANY), P::Default("[]")),
    F("ui", UI, P::Optional),
    F("programs", T::Arr(&PROGRAM, 0, ANY), P::Default("[]")),
]);

/// zod's issues so far; `fatal` once one of them stops the refinements.
#[derive(Default)]
struct Issues {
    list: Vec<Value>,
    fatal: bool,
}

impl Issues {
    /// Adds an issue: its members before `path`, the path, its message.
    fn add(&mut self, head: Vec<(&str, Value)>, path: &[Value], message: String) {
        let mut issue: Vec<(String, Value)> = head.into_iter().map(|(k, v)| (k.to_string(), v)).collect();
        issue.push(("path".into(), Value::Arr(path.to_vec())));
        issue.push(("message".into(), Value::Str(message)));
        self.list.push(Value::Obj(issue));
    }

    fn wrong_type(&mut self, expected: &str, got: Option<&Value>, path: &[Value]) {
        self.fatal = true;
        let got = match got {
            None => "undefined",
            Some(Value::Null) => "null",
            Some(Value::Bool(_)) => "boolean",
            Some(Value::Num(_)) => "number",
            Some(Value::Str(_)) => "string",
            Some(Value::Arr(_)) => "array",
            Some(Value::Obj(_)) => "object",
        };
        let head = vec![("expected", Value::text(expected)), ("code", Value::text("invalid_type"))];
        self.add(head, path, format!("Invalid input: expected {expected}, received {got}"));
    }

    fn wrong_value(&mut self, values: Vec<Value>, path: &[Value], message: String) {
        self.fatal = true;
        self.add(vec![("code", Value::text("invalid_value")), ("values", Value::Arr(values))], path, message);
    }

    /// `.min()` and `.max()` of a string or an array. zod runs them on anything with a length, the wrong type too.
    fn length(&mut self, v: Option<&Value>, min: usize, max: usize, path: &[Value]) {
        let (origin, length) = match v {
            Some(Value::Str(s)) => ("string", s.chars().count() as f64),
            Some(Value::Arr(items)) => ("array", items.len() as f64),
            Some(Value::Obj(members)) => match member(members, "length") {
                Some(length) => ("unknown", js_coerce::number(length)),
                None => return,
            },
            _ => return,
        };
        // NaN is neither long enough nor short enough.
        if min > 0 && (length < min as f64 || length.is_nan()) {
            self.size(origin, true, min as f64, false, path);
        }
        if max < ANY && (length > max as f64 || length.is_nan()) {
            self.size(origin, false, max as f64, false, path);
        }
    }

    /// `too_small` or `too_big`; `note` is the safe integer one.
    fn size(&mut self, origin: &str, small: bool, limit: f64, note: bool, path: &[Value]) {
        let (code, word, key, sign) = if small { ("too_small", "Too small", "minimum", ">=") } else { ("too_big", "Too big", "maximum", "<=") };
        let n = Value::number(limit).write();
        let message = match origin {
            "string" => format!("{word}: expected string to have {sign}{n} characters"),
            "array" => format!("{word}: expected array to have {sign}{n} items"),
            _ => format!("{word}: expected {origin} to be {sign}{n}"),
        };
        let mut head = vec![("origin", Value::text(origin)), ("code", Value::text(code)), (key, Value::number(limit))];
        if note {
            head = vec![("code", Value::text(code)), (key, Value::number(limit)), ("note", Value::text("Integers must be within the safe integer range.")), ("origin", Value::text(origin))];
        }
        head.push(("inclusive", Value::Bool(true)));
        self.add(head, path, message);
    }
}

/// The last member of this name, as `JSON.parse` keeps it.
fn member<'a>(members: &'a [(String, Value)], key: &str) -> Option<&'a Value> {
    members.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// The value as the schema returns it; its problems go into `issues`.
fn check(t: &T, v: Option<&Value>, path: &mut Vec<Value>, issues: &mut Issues) -> Value {
    let out = v.cloned().unwrap_or(Value::Null);
    match t {
        T::Str(min, max, re) => {
            let Some(Value::Str(s)) = v else {
                issues.wrong_type("string", v, path);
                issues.length(v, *min, *max, path);
                return out;
            };
            issues.length(v, *min, *max, path);
            if let Some(Re(source, found, message)) = re {
                if !found(s) {
                    let pattern = format!("/{source}/");
                    let message = message.map_or_else(|| format!("Invalid string: must match pattern {pattern}"), str::to_string);
                    let head = vec![("origin", Value::text("string")), ("code", Value::text("invalid_format")), ("format", Value::text("regex")), ("pattern", Value::Str(pattern))];
                    issues.add(head, path, message);
                }
            }
        }
        T::Url => {
            let Some(Value::Str(s)) = v else {
                issues.wrong_type("string", v, path);
                return out;
            };
            let trimmed = js::trim(s);
            if !url_parses(trimmed) {
                issues.add(vec![("code", Value::text("invalid_format")), ("format", Value::text("url"))], path, "Invalid URL".into());
            }
            return Value::text(trimmed);
        }
        T::Int(min, max) => {
            let Some(x) = v.and_then(Value::as_f64) else {
                issues.wrong_type("number", v, path);
                return out;
            };
            if !x.is_finite() {
                issues.fatal = true;
                let head = vec![("expected", Value::text("number")), ("code", Value::text("invalid_type")), ("received", Value::text("Infinity"))];
                issues.add(head, path, "Invalid input: expected number, received Infinity".into());
                return out;
            }
            if x.fract() != 0.0 {
                issues.fatal = true;
                let head = vec![("expected", Value::text("int")), ("format", Value::text("safeint")), ("code", Value::text("invalid_type"))];
                issues.add(head, path, "Invalid input: expected int, received number".into());
                return out;
            }
            if x > MAX_SAFE {
                issues.size("int", false, MAX_SAFE, true, path);
            }
            if x < -MAX_SAFE {
                issues.size("int", true, -MAX_SAFE, true, path);
            }
            if x < *min {
                issues.size("number", true, *min, false, path);
            }
            if x > *max {
                issues.size("number", false, *max, false, path);
            }
            return Value::number(x);
        }
        T::Bool => {
            if !matches!(v, Some(Value::Bool(_))) {
                issues.wrong_type("boolean", v, path);
            }
        }
        T::One => {
            if v.and_then(Value::as_f64) != Some(1.0) {
                issues.wrong_value(vec![Value::number(1.0)], path, "Invalid input: expected 1".into());
            }
            return Value::number(1.0);
        }
        T::Enum(options) => {
            if !v.and_then(Value::as_str).is_some_and(|s| options.contains(&s)) {
                let quoted: Vec<String> = options.iter().map(|o| format!("\"{o}\"")).collect();
                let message = format!("Invalid option: expected one of {}", quoted.join("|"));
                issues.wrong_value(options.iter().map(|o| Value::text(*o)).collect(), path, message);
            }
        }
        T::Arr(item, min, max) => {
            let Some(Value::Arr(items)) = v else {
                issues.wrong_type("array", v, path);
                issues.length(v, *min, *max, path);
                return out;
            };
            issues.length(v, *min, *max, path);
            // zod does not look inside an array that is too long.
            if items.len() > *max {
                return out;
            }
            let each = items.iter().enumerate().map(|(i, v)| {
                path.push(Value::number(i as f64));
                let v = check(item, Some(v), path, issues);
                path.pop();
                v
            });
            return Value::Arr(each.collect());
        }
        T::Obj(fields) => {
            let Some(Value::Obj(members)) = v else {
                issues.wrong_type("object", v, path);
                return out;
            };
            let mut kept = Vec::new();
            for F(key, t, presence) in *fields {
                let had = member(members, key);
                let value = match (had, presence) {
                    (None, P::Optional) => continue,
                    (None, P::Default(json)) => Value::parse(json).unwrap_or(Value::Null),
                    _ => {
                        path.push(Value::text(*key));
                        let value = check(t, had, path, issues);
                        path.pop();
                        value
                    }
                };
                kept.push((key.to_string(), value));
            }
            return Value::Obj(kept);
        }
    }
    out
}

/// `JSON.stringify(v, null, 2)`, which is how zod words its error.
fn pretty(v: &Value, pad: usize, out: &mut String) {
    let (open, close, rows): (char, char, Vec<(Option<&str>, &Value)>) = match v {
        Value::Arr(items) => ('[', ']', items.iter().map(|v| (None, v)).collect()),
        Value::Obj(members) => ('{', '}', members.iter().map(|(k, v)| (Some(k.as_str()), v)).collect()),
        other => return out.push_str(&other.write()),
    };
    out.push(open);
    for (i, (key, value)) in rows.iter().enumerate() {
        out.push_str(if i == 0 { "\n" } else { ",\n" });
        out.push_str(&" ".repeat(pad + 2));
        if let Some(key) = key {
            out.push_str(&Value::text(*key).write());
            out.push_str(": ");
        }
        pretty(value, pad + 2, out);
    }
    if !rows.is_empty() {
        out.push('\n');
        out.push_str(&" ".repeat(pad));
    }
    out.push(close);
}

fn zod_error(issues: Vec<Value>) -> String {
    let mut out = String::new();
    pretty(&Value::Arr(issues), 0, &mut out);
    out
}

/// Whether `new URL(text)` accepts it: the scheme, the host and the port (IDNA's own refusals are not repeated).
fn url_parses(text: &str) -> bool {
    let text: String = text.trim_matches(|c| c <= ' ').chars().filter(|c| !matches!(c, '\t' | '\n' | '\r')).collect();
    let Some((scheme, rest)) = text.split_once(':') else { return false };
    if !scheme.starts_with(|c: char| c.is_ascii_alphabetic()) || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
        return false;
    }
    let scheme = scheme.to_ascii_lowercase();
    let file = scheme == "file";
    let special = file || ["http", "https", "ws", "wss", "ftp"].contains(&scheme.as_str());
    let slash = |c: char| c == '/' || (special && c == '\\');
    let rest = if file {
        let mut c = rest.chars();
        if !(c.next().is_some_and(slash) && c.next().is_some_and(slash)) {
            return true;
        }
        &rest[2..]
    } else if special {
        rest.trim_start_matches(slash)
    } else {
        match rest.strip_prefix("//") {
            Some(rest) => rest,
            None => return true,
        }
    };
    let authority = &rest[..rest.find(|c| slash(c) || c == '?' || c == '#').unwrap_or(rest.len())];
    if file {
        let drive = authority.len() == 2 && authority.as_bytes()[0].is_ascii_alphabetic() && b":|".contains(&authority.as_bytes()[1]);
        return authority.is_empty() || drive || host_parses(authority, true);
    }
    let (user, host_port) = authority.rsplit_once('@').map_or((false, authority), |(_, h)| (true, h));
    let (host, port) = match host_port.strip_prefix('[') {
        Some(inner) => {
            let Some((ip, after)) = inner.split_once(']') else { return false };
            if ip.parse::<std::net::Ipv6Addr>().is_err() || !(after.is_empty() || after.starts_with(':')) {
                return false;
            }
            (None, after.strip_prefix(':'))
        }
        None => host_port.split_once(':').map_or((Some(host_port), None), |(h, p)| (Some(h), Some(p))),
    };
    if port.is_some_and(|p| !p.bytes().all(|b| b.is_ascii_digit()) || (!p.trim_start_matches('0').is_empty() && p.parse::<u16>().is_err())) {
        return false;
    }
    match host {
        Some("") => !special && !user && port.is_none(),
        Some(h) => host_parses(h, special),
        None => true,
    }
}

fn host_parses(host: &str, special: bool) -> bool {
    const FORBIDDEN: &str = "\0 #/:<>?@[\\]^|";
    if !special {
        return !host.contains(|c| FORBIDDEN.contains(c));
    }
    let mut bytes = Vec::new();
    let mut at = 0;
    while at < host.len() {
        let hex = host.get(at + 1..at + 3).filter(|h| h.bytes().all(|b| b.is_ascii_hexdigit()));
        match hex.filter(|_| host.as_bytes()[at] == b'%').and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(b) => (bytes.push(b), at += 3).1,
            None => (bytes.push(host.as_bytes()[at]), at += 1).1,
        }
    }
    let host = String::from_utf8_lossy(&bytes);
    if host.is_empty() || host.contains(|c: char| c <= ' ' || c == '%' || c == '\u{7f}' || FORBIDDEN.contains(c)) {
        return false;
    }
    let number = |s: &str| -> Option<f64> {
        let (digits, radix) = match s.get(..2) {
            Some("0x" | "0X") => (&s[2..], 16),
            _ if s.len() > 1 && s.starts_with('0') => (&s[1..], 8),
            _ => (s, 10),
        };
        digits.chars().try_fold(0.0, |all, c| Some(all * f64::from(radix) + f64::from(c.to_digit(radix)?)))
    };
    let parts: Vec<&str> = host.strip_suffix('.').unwrap_or(&host).split('.').collect();
    let last = parts[parts.len() - 1];
    let numeric = !last.is_empty() && (last.bytes().all(|b| b.is_ascii_digit()) || (last.len() >= 2 && last[..2].eq_ignore_ascii_case("0x") && last[2..].bytes().all(|b| b.is_ascii_hexdigit())));
    if !numeric {
        return true;
    }
    let values: Option<Vec<f64>> = parts.iter().map(|p| if p.is_empty() { None } else { number(p) }).collect();
    values.is_some_and(|v| v.len() <= 4 && v[..v.len() - 1].iter().all(|&n| n <= 255.0) && v[v.len() - 1] < 256f64.powi(5 - v.len() as i32))
}

/// `parseStoreIndex`: the index with its known members only, in the schema's order.
pub fn parse_store_index(json: &Value) -> Result<Value, String> {
    let mut issues = Issues::default();
    let index = check(&INDEX, Some(json), &mut Vec::new(), &mut issues);
    if !issues.list.is_empty() {
        return Err(zod_error(issues.list));
    }
    let mut seen = std::collections::HashSet::new();
    if let Some(Value::Arr(plugins)) = index.get("plugins") {
        for id in plugins.iter().map(|p| text(p, "id")) {
            if !seen.insert(id) {
                return Err(format!("The index lists \"{id}\" twice."));
            }
        }
    }
    Ok(index)
}

/// `PluginManifestSchema.parse`: a `kesher-plugin.json`.
pub fn parse_manifest(json: &Value) -> Result<Value, String> {
    let mut issues = Issues::default();
    let manifest = check(&MANIFEST, Some(json), &mut Vec::new(), &mut issues);
    if !issues.fatal && !list(&manifest, "programs").is_empty() && !has(&manifest, "permissions", "shell") {
        let message = "programs need the \"shell\" permission".to_string();
        issues.add(vec![("code", Value::text("custom"))], &[Value::text("permissions")], message);
    }
    if issues.list.is_empty() {
        Ok(manifest)
    } else {
        Err(zod_error(issues.list))
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn has(v: &Value, key: &str, wanted: &str) -> bool {
    list(v, key).iter().any(|x| x.as_str() == Some(wanted))
}

/// `releaseUrl` of a parsed entry.
pub fn release_url(e: &Value) -> String {
    let asset = e.get("asset").and_then(Value::as_str).map_or_else(|| format!("{}.zip", text(e, "id")), str::to_string);
    format!("https://github.com/{}/releases/download/v{}/{asset}", text(e, "repo"), text(e, "version"))
}

/// `permissionsOfManifest`: what a manifest asks for, in the store's words, sorted.
pub fn permissions_of_manifest(m: &Value) -> Vec<&'static str> {
    [
        ("engines", has(m, "permissions", "shell") || !list(m, "programs").is_empty()),
        ("files", has(m, "permissions", "filesystem")),
        ("models", list(m, "uses").iter().any(|u| u.as_str() != Some("chat"))),
        ("network", has(m, "permissions", "network")),
    ]
    .into_iter()
    .filter_map(|(name, wanted)| wanted.then_some(name))
    .collect()
}

fn to_number(s: &str) -> f64 {
    let s = js::trim(s);
    let (sign, s) = match s.strip_prefix('-') {
        Some(s) => (-1.0, s),
        None => (1.0, s.strip_prefix('+').unwrap_or(s)),
    };
    let digits = &s[..s.find(|c: char| !c.is_ascii_digit()).unwrap_or(s.len())];
    let n: f64 = digits.parse().unwrap_or(0.0);
    if n == 0.0 {
        0.0
    } else {
        sign * n
    }
}

/// `compareVersions`: positive when `a` is newer than `b`.
pub fn compare_versions(a: &str, b: &str) -> f64 {
    let parts = |s: &str| s.split('.').map(to_number).collect::<Vec<_>>();
    let (a, b) = (parts(a), parts(b));
    (0..3).map(|i| (a.get(i).copied().unwrap_or(0.0), b.get(i).copied().unwrap_or(0.0))).find(|(x, y)| x != y).map_or(0.0, |(x, y)| x - y)
}

/// `acceptedAll`: the user accepted exactly the entry's permissions.
pub fn accepted_all(entry: &Value, accept: Option<&Value>) -> bool {
    let Some(Value::Arr(accept)) = accept else { return false };
    let a: std::collections::HashSet<String> = accept.iter().map(js_coerce::string).collect();
    let need: std::collections::HashSet<String> = list(entry, "permissions").iter().map(js_coerce::string).collect();
    a == need
}

/// `safeEntryName`: a zip entry's name as a safe relative path.
pub fn safe_entry_name(name: &str) -> Option<String> {
    let drive = name.len() >= 2 && name.as_bytes()[0].is_ascii_alphabetic() && name.as_bytes()[1] == b':';
    if name.is_empty() || name.contains('\0') || name.contains('\\') || name.starts_with('/') || drive {
        return None;
    }
    let parts: Vec<&str> = name.split('/').filter(|p| !p.is_empty()).collect();
    (!parts.is_empty() && !parts.iter().any(|p| *p == ".." || *p == ".")).then(|| parts.join("/"))
}

/// `verifySha256`.
pub fn verify_sha256(data: &[u8], expected: &str) -> Result<(), String> {
    if sha256(data) != expected.to_lowercase() {
        return Err("The downloaded file does not match the checksum in the store index, so it was not installed.".into());
    }
    Ok(())
}

/// The answer to the download request: the status and, when there is a body, its chunks as they arrive.
pub struct Response<'a> {
    pub status: u16,
    pub body: Option<Box<dyn Iterator<Item = Result<Vec<u8>, String>> + 'a>>,
}

/// The network: one GET that follows redirects, given up after [`DOWNLOAD_TIMEOUT_MS`].
pub trait Fetch {
    fn get(&self, url: &str, headers: &[(&str, &str)], timeout_ms: u64) -> Result<Response<'_>, String>;
}

/// `downloadRelease`: the zip's bytes, stopped once they pass the listed size.
pub fn download_release(e: &Value, net: &dyn Fetch) -> Result<Vec<u8>, String> {
    let response = net.get(&release_url(e), &[("user-agent", "KesherAI")], DOWNLOAD_TIMEOUT_MS)?;
    let body = match response.body {
        Some(body) if (200..300).contains(&response.status) => body,
        _ => return Err(format!("GitHub answered {} for the release of {} {}.", response.status, text(e, "id"), text(e, "version"))),
    };
    let size = e.get("size").and_then(Value::as_f64).unwrap_or(0.0);
    let mut out = Vec::new();
    for chunk in body {
        let chunk = chunk?;
        if (out.len() + chunk.len()) as f64 > size {
            return Err("The download is bigger than the store index says, so it was stopped.".into());
        }
        out.extend(chunk);
    }
    Ok(out)
}

/// The disk, for the unpack and the bundled index.
pub trait Disk {
    fn create_dir_all(&self, path: &Path) -> Result<(), String>;
    fn write(&self, path: &Path, data: &[u8]) -> Result<(), String>;
    /// Removes a folder and what is in it; one that is not there is no error.
    fn remove_dir_all(&self, path: &Path) -> Result<(), String>;
    /// A file's text, `None` when it cannot be read.
    fn read_to_string(&self, path: &Path) -> Option<String>;
}

// The ZIP is read as fflate's `unzipSync` reads it: bytes past the end are zeros, and an entry's bytes are cut to the
// size the directory gives.
fn le(data: &[u8], at: usize, bytes: usize) -> u64 {
    (0..bytes).rev().fold(0, |all, i| all << 8 | u64::from(at.checked_add(i).and_then(|at| data.get(at)).copied().unwrap_or(0)))
}

fn slice(data: &[u8], from: usize, length: u64) -> &[u8] {
    let from = from.min(data.len());
    let to = from.saturating_add(usize::try_from(length).unwrap_or(usize::MAX)).min(data.len());
    &data[from..to]
}

const BAD_ZIP: &str = "invalid zip data";

type Files = Vec<(String, Vec<u8>)>;

/// The unpacked files by name, after the store's limits; `Err` of the outer result is the reader's own.
fn unzip(data: &[u8]) -> Result<Result<Files, String>, String> {
    let mut end = data.len().checked_sub(22).ok_or(BAD_ZIP)?;
    while le(data, end, 4) != 0x0605_4b50 {
        if end == 0 || data.len() - end > 65_558 {
            return Err(BAD_ZIP.into());
        }
        end -= 1;
    }
    let mut count = le(data, end + 8, 2);
    if count == 0 {
        return Ok(Ok(Vec::new()));
    }
    let mut at = le(data, end + 16, 4) as usize;
    let back = |n: usize| end.checked_sub(n).map_or(0, |at| le(data, at, 4));
    let mut zip64 = back(20) == 0x0706_4b50;
    if zip64 {
        let record = back(12) as usize;
        zip64 = le(data, record, 4) == 0x0606_4b50;
        if zip64 {
            count = le(data, record + 32, 4);
            at = le(data, record + 48, 4) as usize;
        }
    }
    let mut files = Files::new();
    let mut place = std::collections::HashMap::new();
    let (mut bad, mut seen, mut unpacked) = (String::new(), 0usize, 0u64);
    for _ in 0..count {
        // Past the end there is nothing but empty names: once refused, nothing more can change.
        if !bad.is_empty() && at >= data.len() {
            break;
        }
        let (name_len, extra_len) = (le(data, at + 28, 2) as usize, le(data, at + 30, 2) as usize);
        let raw = slice(data, at + 46, name_len as u64);
        let name = if le(data, at + 8, 2) & 2048 == 0 {
            raw.iter().map(|&b| char::from(b)).collect()
        } else {
            let name = String::from_utf8_lossy(raw);
            name.strip_prefix('\u{feff}').unwrap_or(&name).to_string()
        };
        let extra = at + 46 + name_len;
        let (mut packed, mut size, mut local) = (le(data, at + 20, 4), le(data, at + 24, 4), le(data, at + 42, 4));
        let wide = [packed, size, local].map(|v| v == 0xffff_ffff);
        if zip64 && wide.contains(&true) {
            let mut field = extra;
            loop {
                if field + 4 >= extra + extra_len {
                    return Err(BAD_ZIP.into());
                }
                if le(data, field, 2) == 1 {
                    break;
                }
                field += 4 + le(data, field + 2, 2) as usize;
            }
            let eight = |skip: bool, i: usize| le(data, field + 4 + 8 * i, if skip { 0 } else { 8 });
            let [c, s, o] = wide;
            if c {
                packed = eight(false, usize::from(s));
            }
            if s {
                size = eight(false, 0);
            }
            if o {
                local = eight(false, usize::from(s) + usize::from(c));
            }
        }
        let method = le(data, at + 10, 2);
        let local = usize::try_from(local).unwrap_or(usize::MAX).min(data.len());
        let body = local + 30 + le(data, local + 26, 2) as usize + le(data, local + 28, 2) as usize;
        at = extra + extra_len + le(data, at + 32, 2) as usize;
        if name.ends_with('/') {
            continue;
        }
        seen += 1;
        unpacked = unpacked.saturating_add(size);
        if bad.is_empty() {
            if safe_entry_name(&name).is_none() {
                bad = format!("The zip has an unsafe path: {}.", quoted_head(&name, 80));
            } else if seen > MAX_FILES {
                bad = "The zip has too many files.".into();
            } else if unpacked > MAX_UNPACKED {
                bad = "The zip unpacks to more than 150 MB.".into();
            }
        }
        if !bad.is_empty() {
            continue;
        }
        let bytes = slice(data, body, packed);
        let content = match method {
            0 => bytes.to_vec(),
            8 if bytes.is_empty() => vec![0; size as usize],
            8 => {
                let (mut out, _) = crate::gzip::inflate(bytes, MAX_UNPACKED as usize).ok_or(BAD_ZIP)?;
                out.truncate(size as usize);
                out
            }
            other => return Err(format!("unknown compression type {other}")),
        };
        // An object's `__proto__` is not one of its keys.
        if name == "__proto__" {
            continue;
        }
        match place.get(&name) {
            Some(&i) => files[i] = (name, content),
            None => {
                place.insert(name.clone(), files.len());
                files.push((name, content));
            }
        }
    }
    if !bad.is_empty() {
        return Ok(Err(bad));
    }
    // `Object.keys`: the whole-number names first, ascending.
    files.sort_by_key(|(k, _)| k.parse::<u32>().ok().filter(|n| n.to_string() == *k && *n != u32::MAX).map_or((1, 0), |n| (0, n)));
    Ok(Ok(files))
}

/// `JSON.stringify(s.slice(0, units))`, with a cut surrogate pair written as JavaScript writes it.
fn quoted_head(s: &str, units: usize) -> String {
    let cut: Vec<u16> = s.encode_utf16().take(units).collect();
    let (whole, half) = match cut.last() {
        Some(&u) if (0xd800..0xdc00).contains(&u) => (&cut[..cut.len() - 1], Some(u)),
        _ => (&cut[..], None),
    };
    let mut out = Value::Str(String::from_utf16_lossy(whole)).write();
    if let Some(u) = half {
        out.pop();
        out.push_str(&format!("\\u{u:04x}\""));
    }
    out
}

/// `unpackVerified`: checks the zip against the entry and writes it into `into/install-<id>`; returns that folder and
/// the parsed manifest. `id` is a fresh random one.
pub fn unpack_verified(e: &Value, zip: &[u8], into: &Path, id: &str, disk: &dyn Disk) -> Result<(PathBuf, Value), String> {
    verify_sha256(zip, text(e, "sha256"))?;
    let files = unzip(zip)??;
    let found = |name: &str| files.iter().find(|(n, _)| n == name).map(|(_, data)| data);
    let mut prefix = String::new();
    if found("kesher-plugin.json").is_none() {
        let tops: std::collections::HashSet<&str> = files.iter().map(|(n, _)| n.split('/').next().unwrap_or("")).collect();
        if let (1, Some(top)) = (tops.len(), tops.iter().next()) {
            if found(&format!("{top}/kesher-plugin.json")).is_some() {
                prefix = format!("{top}/");
            }
        }
    }
    let bytes = found(&format!("{prefix}kesher-plugin.json")).ok_or("The zip has no kesher-plugin.json.")?;
    let manifest = Value::parse(&String::from_utf8_lossy(bytes))
        .ok_or_else(|| "it is not valid JSON.".to_string())
        .and_then(|json| parse_manifest(&json))
        .map_err(|why| format!("kesher-plugin.json in the zip is invalid: {why}"))?;
    if text(&manifest, "id") != text(e, "id") || text(&manifest, "version") != text(e, "version") {
        return Err("The plugin's kesher-plugin.json does not match the store index (id or version).".into());
    }
    let extra: Vec<&str> = permissions_of_manifest(&manifest).into_iter().filter(|p| !has(e, "permissions", p)).collect();
    if !extra.is_empty() {
        return Err(format!("The plugin asks for more than the store lists ({}), so it was not installed.", extra.join(", ")));
    }

    let dir = into.join(format!("install-{id}"));
    let write = || -> Result<(), String> {
        for (name, data) in &files {
            let Some(rel) = name.strip_prefix(&prefix).and_then(safe_entry_name) else { continue };
            let target = rel.split('/').fold(dir.clone(), |path, part| path.join(part));
            if target == dir || !target.starts_with(&dir) {
                return Err("The zip has an unsafe path.".into());
            }
            disk.create_dir_all(target.parent().unwrap_or(&dir))?;
            disk.write(&target, data)?;
        }
        Ok(())
    };
    if let Err(why) = write() {
        disk.remove_dir_all(&dir)?;
        return Err(why);
    }
    Ok((dir, manifest))
}

/// A way to fetch a newer copy of the index.
pub type Remote<'a> = &'a dyn Fn() -> Result<Value, String>;

/// `loadStoreIndex`: the remote copy when it is valid, else the first root's `index.json`, else an empty index.
pub fn load_store_index(roots: &[PathBuf], remote: Option<Remote<'_>>, disk: &dyn Disk) -> (Value, &'static str) {
    if let Some(Ok(index)) = remote.map(|fetch| fetch().and_then(|json| parse_store_index(&json))) {
        return (index, "remote");
    }
    let bundled = roots.iter().find_map(|root| {
        let json = Value::parse(&disk.read_to_string(&root.join("index.json"))?)?;
        parse_store_index(&json).ok()
    });
    match bundled {
        Some(index) => (index, "bundled"),
        None => (Value::Obj(vec![("schema".into(), Value::number(1.0)), ("plugins".into(), Value::Arr(Vec::new()))]), "none"),
    }
}

/// A phone's request to install a plugin.
#[derive(Debug, Clone, PartialEq)]
pub struct InstallRequest {
    pub id: String,
    pub plugin_id: String,
    /// When it was asked (ms since epoch).
    pub at: f64,
}

impl InstallRequest {
    /// The request as JSON.
    pub fn to_value(&self) -> Value {
        Value::Obj(vec![("id".into(), Value::text(&self.id)), ("pluginId".into(), Value::text(&self.plugin_id)), ("at".into(), Value::number(self.at))])
    }
}

/// `InstallRequests`: kept in memory, one per plugin, gone after an hour.
pub struct InstallRequests {
    items: Vec<InstallRequest>,
    now: Box<dyn Fn() -> f64 + Send>,
    new_id: Box<dyn FnMut() -> String + Send>,
}

impl InstallRequests {
    /// `now` is the clock in milliseconds; `new_id` gives a fresh random id.
    pub fn new(now: Box<dyn Fn() -> f64 + Send>, new_id: Box<dyn FnMut() -> String + Send>) -> Self {
        InstallRequests { items: Vec::new(), now, new_id }
    }

    fn prune(&mut self) {
        let now = (self.now)();
        self.items.retain(|r| now - r.at <= 3_600_000.0);
    }

    /// Adds a request; asking again for a plugin returns the waiting one.
    pub fn create(&mut self, plugin_id: &str) -> Result<InstallRequest, String> {
        self.prune();
        if let Some(waiting) = self.items.iter().find(|r| r.plugin_id == plugin_id) {
            return Ok(waiting.clone());
        }
        if self.items.len() >= 20 {
            return Err("Too many install requests are waiting at the computer.".into());
        }
        let r = InstallRequest { id: (self.new_id)(), plugin_id: plugin_id.to_string(), at: (self.now)() };
        self.items.push(r.clone());
        Ok(r)
    }

    /// The waiting requests, oldest first.
    pub fn list(&mut self) -> Vec<InstallRequest> {
        self.prune();
        let mut items = self.items.clone();
        items.sort_by(|a, b| a.at.total_cmp(&b.at));
        items
    }

    /// Removes a request (approved or declined).
    pub fn take(&mut self, id: &str) -> Option<InstallRequest> {
        self.prune();
        let i = self.items.iter().position(|r| r.id == id)?;
        Some(self.items.remove(i))
    }
}
