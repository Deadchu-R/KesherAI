//! `claude-plugin-store.ts`, part 1 of 2: which addresses may be cloned, reading a `marketplace.json`, and how git is
//! run for a plugin. Library only: nothing calls it yet. The program itself is behind [`Exec`].
//!
//! `gitAddress` is [`crate::claude_import`]'s. Where it (and so [`is_clone_url`]) differs: an address is read by the
//! narrow reader ([`crate::net::url`]), so one that `new URL` would take but could be read two ways (a non-ASCII or
//! encoded host, a `\`, an empty user name, a single slash after `https:`) is refused.
//!
//! `parseDependencies` (plugin-deps.ts) and `inlineParts` (claude-plugin.ts) are private helpers here because their
//! own ports were not there yet.

use std::path::Path;
use std::time::Duration;

use kesher_base::js;

pub use crate::claude_import::git_address;
use crate::js_coerce::as_parsed;
use crate::json::Value;

/// A plugin that cannot be installed or changed; the message says why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginError(pub String);

impl std::fmt::Display for PluginError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for PluginError {}

/// Where a plugin comes from.
#[derive(Debug, Clone, PartialEq)]
pub enum PluginSource {
    /// A folder.
    Path {
        /// Relative to the marketplace, starting with `.`.
        path: String,
    },
    /// A git repository.
    Git {
        /// The https address.
        url: String,
        /// A branch or tag.
        reference: Option<String>,
        /// A commit.
        sha: Option<String>,
        /// A folder of the repository.
        subdir: Option<String>,
    },
}

/// One dependency a plugin declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PluginDependency {
    /// The plugin.
    pub name: String,
    /// The version range as written; empty = any.
    pub range: String,
    /// The marketplace named after `@`.
    pub market: Option<String>,
}

/// One plugin listed by a marketplace.
#[derive(Debug, Clone, PartialEq)]
pub struct MarketplaceEntry {
    /// The cleaned name.
    pub name: String,
    /// The description, or empty.
    pub description: String,
    /// The version.
    pub version: Option<String>,
    /// The category.
    pub category: Option<String>,
    /// Where it comes from.
    pub source: PluginSource,
    /// Other plugins it needs, as the entry says.
    pub dependencies: Vec<PluginDependency>,
    /// Parts the entry defines itself.
    pub inline: Option<Value>,
}

/// A parsed `marketplace.json`.
#[derive(Debug, Clone, PartialEq)]
pub struct Marketplace {
    /// The cleaned name.
    pub name: String,
    /// Who keeps it.
    pub owner: Option<String>,
    /// The entries that can be fetched.
    pub plugins: Vec<MarketplaceEntry>,
    /// The entries left out: name and reason.
    pub skipped: Vec<(String, String)>,
}

fn object(members: Vec<(&str, Option<Value>)>) -> Value {
    Value::Obj(members.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect())
}

fn text(s: &str) -> Option<Value> {
    Some(Value::text(s))
}

impl PluginSource {
    /// The object the TypeScript holds.
    pub fn to_value(&self) -> Value {
        match self {
            PluginSource::Path { path } => object(vec![("kind", text("path")), ("path", text(path))]),
            PluginSource::Git { url, reference, sha, subdir } => object(vec![
                ("kind", text("git")),
                ("url", text(url)),
                ("ref", reference.as_deref().map(Value::text)),
                ("sha", sha.as_deref().map(Value::text)),
                ("subdir", subdir.as_deref().map(Value::text)),
            ]),
        }
    }
}

impl MarketplaceEntry {
    /// The object the TypeScript holds.
    pub fn to_value(&self) -> Value {
        let dep = |d: &PluginDependency| object(vec![("name", text(&d.name)), ("range", text(&d.range)), ("market", d.market.as_deref().map(Value::text))]);
        object(vec![
            ("name", text(&self.name)),
            ("description", text(&self.description)),
            ("version", self.version.as_deref().map(Value::text)),
            ("category", self.category.as_deref().map(Value::text)),
            ("source", Some(self.source.to_value())),
            ("dependencies", (!self.dependencies.is_empty()).then(|| Value::Arr(self.dependencies.iter().map(dep).collect()))),
            ("inline", self.inline.clone()),
        ])
    }
}

impl Marketplace {
    /// The object the TypeScript holds.
    pub fn to_value(&self) -> Value {
        let row = |(name, reason): &(String, String)| object(vec![("name", text(name)), ("reason", text(reason))]);
        object(vec![
            ("name", text(&self.name)),
            ("owner", self.owner.as_deref().map(Value::text)),
            ("plugins", Some(Value::Arr(self.plugins.iter().map(MarketplaceEntry::to_value).collect()))),
            ("skipped", (!self.skipped.is_empty()).then(|| Value::Arr(self.skipped.iter().map(row).collect()))),
        ])
    }
}

/// Whether an address may be cloned: https only, with a host, nothing a git option or helper could take for a path.
pub fn is_clone_url(url: &str) -> bool {
    // With `://` and no white space, `gitAddress` cannot read `owner/repo` or trim, so it answers only for a clone address.
    url.contains("://") && !url.contains(js::js_space) && git_address(url).is_some()
}

/// `/^([a-zA-Z]:|[\\/])/`: a drive or a root.
fn rooted(path: &str) -> bool {
    let b = path.as_bytes();
    b.first().is_some_and(|c| matches!(c, b'/' | b'\\')) || (b.first().is_some_and(u8::is_ascii_alphabetic) && b.get(1) == Some(&b':'))
}

fn climbs(path: &str) -> bool {
    path.split(['/', '\\']).any(|part| part == "..")
}

/// One marketplace `source` as a place to fetch from, or the reason there is none.
pub fn parse_marketplace_source(src: &Value, plugin_root: Option<&str>) -> Result<PluginSource, String> {
    let no = |reason: &str| Err(reason.to_string());
    if let Value::Str(src) = src {
        let rel = if src.starts_with("./") {
            src.clone()
        } else {
            match plugin_root.filter(|r| !r.is_empty()) {
                Some(root) if !rooted(src) && !src.is_empty() => format!("{}/{src}", root.trim_end_matches('/')),
                _ => return no("its source is a text that is not a folder of the marketplace"),
            }
        };
        if climbs(&rel) {
            return no("its folder leaves the marketplace");
        }
        let path = if rel.starts_with('.') { rel } else { format!("./{rel}") };
        return Ok(PluginSource::Path { path });
    }
    if !matches!(src, Value::Obj(_) | Value::Arr(_)) {
        return no("it has no source");
    }
    let member = |key: &str| src.get(key).and_then(Value::as_str);
    let kind = member("source").unwrap_or("url");
    if kind == "npm" || kind == "pip" {
        return Err(format!("its source is a {kind} package, which KesherAI does not fetch"));
    }
    if !["github", "url", "git", "git-subdir"].contains(&kind) {
        return Err(format!("its source kind \"{}\" is not supported", js::head(kind, 30)));
    }
    let Some(url) = member(if kind == "github" { "repo" } else { "url" }).and_then(git_address) else {
        return no("its git address is not an https address (or owner/repo)");
    };
    let sub = member("path");
    if sub.is_some_and(|s| s.is_empty() || rooted(s) || climbs(s)) {
        return no("its subfolder leaves the repository");
    }
    Ok(PluginSource::Git {
        url,
        reference: member("ref").map(|r| js::head(r, 100).to_string()),
        sha: member("sha").filter(|s| (7..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit())).map(str::to_string),
        subdir: sub.map(str::to_string),
    })
}

/// `s.toLowerCase().replace(/[^a-z0-9._-]+/g, "-")`.
fn dashed(s: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in s.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c) {
            out.push(c);
            gap = false;
        } else {
            if !gap {
                out.push('-');
            }
            gap = true;
        }
    }
    out
}

/// The name of a marketplace or of one of its plugins; empty when there is none.
fn entry_name(v: &Value) -> String {
    v.get("name").and_then(Value::as_str).map_or_else(String::new, |n| js::head(&dashed(js::trim(n)), 60).to_string())
}

/// The most dependencies read from one plugin.
const MAX_DEPS: usize = 20;

/// `parseDependencies` of plugin-deps.ts.
fn parse_dependencies(raw: Option<&Value>) -> Vec<PluginDependency> {
    let Some(Value::Arr(items)) = raw else { return Vec::new() };
    let mut out: Vec<PluginDependency> = Vec::new();
    for item in items.iter().take(MAX_DEPS * 2) {
        let written = item.as_str().or_else(|| item.get("name").and_then(Value::as_str)).unwrap_or_default();
        let mut parts = js::trim(written).split('@');
        let name = dashed(parts.next().unwrap_or_default());
        let name = js::head(name.trim_matches('-'), 60);
        if name.is_empty() || out.len() >= MAX_DEPS || out.iter().any(|d| d.name == name) {
            continue;
        }
        let range = item.get("version").and_then(Value::as_str).map_or("", |v| js::head(js::trim(v), 40));
        let market = parts.next().map(|m| js::head(&dashed(m), 60).to_string()).filter(|m| !m.is_empty());
        out.push(PluginDependency { name: name.to_string(), range: range.to_string(), market });
    }
    out
}

/// `inlineParts` of claude-plugin.ts: the components and the plain information an entry defines itself.
fn inline_parts(entry: &Value) -> Option<Value> {
    const KEYS: [&str; 10] = ["skills", "commands", "agents", "hooks", "mcpServers", "userConfig", "version", "description", "author", "homepage"];
    let out: Vec<(String, Value)> = KEYS.iter().filter_map(|k| entry.get(k).map(|v| (k.to_string(), v.clone()))).collect();
    if out.is_empty() {
        return None;
    }
    let out = Value::Obj(out);
    (js::len(&out.write()) <= 200 * 1024).then_some(out)
}

/// The most `skipped` rows kept per marketplace.
const MAX_SKIPPED: usize = 100;

/// Reads a `marketplace.json`; an error when it has no name or plugins.
pub fn parse_marketplace(json: &Value) -> Result<Marketplace, PluginError> {
    let o = as_parsed(json.clone());
    let name = entry_name(&o);
    let (false, Some(Value::Arr(list))) = (name.is_empty(), o.get("plugins")) else {
        return Err(PluginError("This is not a marketplace: it needs a name and a plugins list.".into()));
    };
    let owner = o.get("owner").and_then(|w| w.get("name")).and_then(Value::as_str).map(|n| js::head(n, 100).to_string()).filter(|n| !n.is_empty());
    let plugin_root = o.get("metadata").and_then(|m| m.get("pluginRoot")).and_then(Value::as_str).map(|r| js::head(js::trim(r), 200)).filter(|r| !r.is_empty());
    let mut plugins = Vec::new();
    let mut skipped = Vec::new();
    for p in list.iter().take(500) {
        let pn = entry_name(p);
        if pn.is_empty() {
            continue;
        }
        let source = match parse_marketplace_source(p.get("source").unwrap_or(&Value::Null), plugin_root) {
            Ok(source) => source,
            Err(reason) => {
                if skipped.len() < MAX_SKIPPED {
                    skipped.push((pn, reason));
                }
                continue;
            }
        };
        let cut = |key: &str, n: usize| p.get(key).and_then(Value::as_str).map(|s| js::head(s, n).to_string());
        plugins.push(MarketplaceEntry {
            name: pn,
            description: cut("description", 300).unwrap_or_default(),
            version: cut("version", 40),
            category: cut("category", 40),
            source,
            dependencies: parse_dependencies(p.get("dependencies")),
            inline: inline_parts(p),
        });
    }
    Ok(Marketplace { name, owner, plugins, skipped })
}

/// Runs git for the plugin store (tests give a fake): its output, or a readable message.
pub trait GitRun {
    /// One call.
    fn run(&self, args: &[&str], cwd: Option<&Path>) -> Result<String, PluginError>;
}

/// One program to start, with no shell.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramCall<'a> {
    /// The program's name.
    pub program: &'a str,
    /// Its arguments.
    pub args: Vec<&'a str>,
    /// The folder it runs in; the caller's own when `None`.
    pub cwd: Option<&'a Path>,
    /// How long it may run.
    pub timeout: Duration,
    /// The most bytes of output taken.
    pub max_buffer: usize,
    /// Variables added to this process's environment.
    pub env: &'a [(&'a str, &'a str)],
    /// No console window on Windows.
    pub hide_window: bool,
}

/// What a failed program leaves.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramFailure {
    /// The error's own message; it holds `ENOENT` when the program was not found.
    pub message: String,
    /// Standard error.
    pub stderr: String,
}

/// Starts programs.
pub trait Exec {
    /// Runs to the end: standard output, or the failure (not started, a bad exit, the time or size limit).
    fn exec(&self, call: ProgramCall<'_>) -> Result<String, ProgramFailure>;
}

/// The real git: no prompts, no helpers, a time limit.
pub struct RunGit<E>(pub E);

impl<E: Exec> GitRun for RunGit<E> {
    fn run(&self, args: &[&str], cwd: Option<&Path>) -> Result<String, PluginError> {
        let mut all = vec!["-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "core.hooksPath=/dev/null"];
        all.extend_from_slice(args);
        let call = ProgramCall { program: "git", args: all, cwd, timeout: Duration::from_millis(180_000), max_buffer: 4 * 1024 * 1024, env: &[("GIT_TERMINAL_PROMPT", "0")], hide_window: true };
        self.0.exec(call).map_err(|failure| {
            if failure.message.contains("ENOENT") {
                return PluginError("git is not installed on this computer.".into());
            }
            let said = if failure.stderr.is_empty() { &failure.message } else { &failure.stderr };
            let lines: Vec<&str> = js::trim(said).split('\n').collect();
            let last = lines[lines.len().saturating_sub(2)..].join(" ");
            PluginError(format!("git failed: {}", js::head(&last, 300)))
        })
    }
}
