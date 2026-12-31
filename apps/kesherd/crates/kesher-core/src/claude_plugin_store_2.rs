//! The second part of `claude-plugin-store.ts` (R184): the installed plugins and marketplaces under one folder
//! (`state.json`, `plugins/`, `marketplaces/`, `data/`, the TypeScript's layout). Git, the network, the server list and
//! sealing are the caller's. Library only, nothing calls it. `tests/claude_plugin_store_2.rs` compares with the
//! TypeScript.
//!
//! The approval hashes order names as `localeCompare` does for ASCII; a name outside ASCII may order differently, and
//! the plugin then asks for approval again. Stricter than the TypeScript: a secret that cannot be sealed is not saved.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use crate::claude_plugin::{inside_plugin, load_plugin, summarize_inline, with_plugin_root};
use crate::claude_plugin_store::{git_address, is_clone_url, parse_marketplace, GitRun};
use crate::extension_sandbox::{runtime_dirs, SandboxParts, SandboxPlan, SandboxPolicy, SandboxRuntime, SandboxStatus};
use crate::hash::sha256;
use crate::json::Value;
use crate::mcpb::{check_user_config, parse_user_config, user_config_value, McpbField};
use crate::mcpb_2::ExtensionHost;
use crate::plugin_deps::{check_dependencies, plan_install, InstalledPlugin, PlanEntry, PluginDependency};
use crate::plugins::hooks::HOOK_EVENTS;
use crate::settings_store::SecretBox;
use crate::speeds::pretty_json;
use crate::store::chats::write_atomic;

const COPY_FILES: u64 = 5000;
const COPY_BYTES: u64 = 50 * 1024 * 1024;
const MASK: &str = "••••";
const NO_PLUGIN: &str = "No such plugin.";
const NO_MARKET: &str = "No such marketplace.";
const BAD_ADDRESS: &str = "Give an https address of a git repository, or owner/repo for GitHub.";

type Members = Vec<(String, Value)>;

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn put(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(m) = v {
        match m.iter_mut().find(|(k, _)| k == key) {
            Some(slot) => slot.1 = value,
            None => m.push((key.to_string(), value)),
        }
    }
}

fn drop_key(v: &mut Value, key: &str) {
    if let Value::Obj(m) = v {
        m.retain(|(k, _)| k != key);
    }
}

/// The named members of `from` that hold something (`...(x ? { x } : {})`).
fn copy_set(into: &mut Members, from: &Value, keys: &[&str]) {
    for key in keys {
        match from.get(key) {
            None | Some(Value::Null) => {}
            Some(Value::Str(s)) if s.is_empty() => {}
            Some(v) => into.push(((*key).to_string(), v.clone())),
        }
    }
}

fn failed(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn head(s: &str, units: usize) -> String {
    let mut left = units;
    s.chars().take_while(|c| left.checked_sub(c.len_utf16()).map(|n| left = n).is_some()).collect()
}

/// `String(v)`; a list joined by commas.
fn string(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Arr(a) => a.iter().map(string).collect::<Vec<_>>().join(","),
        other => other.write(),
    }
}

/// `localeCompare`'s order for ASCII: punctuation and symbols, digits, then letters; lower case first on a tie.
fn collation(s: &str) -> (Vec<u32>, Vec<u8>) {
    const MARKS: &str = "\t\n\u{b}\u{c}\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";
    let primary = s
        .chars()
        .map(|c| match MARKS.find(c) {
            Some(at) => at as u32 + 1,
            None if c.is_ascii_digit() => 100 + u32::from(c),
            None if c.is_ascii_alphabetic() => 200 + u32::from(c.to_ascii_lowercase()),
            None => 1000 + u32::from(c),
        })
        .collect();
    (primary, s.chars().map(|c| u8::from(c.is_uppercase())).collect())
}

/// `copyPlugin`: files and folders only (no links, no `.git`), within size limits.
///
/// # Errors
/// When it is too big or cannot be copied.
pub fn copy_plugin(from: &Path, to: &Path) -> Result<(), String> {
    fn walk(src: &Path, dst: &Path, files: &mut u64, bytes: &mut u64) -> Result<(), String> {
        std::fs::create_dir_all(dst).map_err(failed)?;
        for entry in std::fs::read_dir(src).map_err(failed)? {
            let entry = entry.map_err(failed)?;
            let kind = entry.file_type().map_err(failed)?;
            if entry.file_name() == ".git" || kind.is_symlink() {
                continue;
            }
            let into = dst.join(entry.file_name());
            if kind.is_dir() {
                walk(&entry.path(), &into, files, bytes)?;
            } else if kind.is_file() {
                *files += 1;
                *bytes += entry.metadata().map_err(failed)?.len();
                if *files > COPY_FILES || *bytes > COPY_BYTES {
                    return Err("The plugin is too big (over 5,000 files or 50 MB).".into());
                }
                std::fs::copy(entry.path(), into).map_err(failed)?;
            }
        }
        Ok(())
    }
    walk(from, to, &mut 0, &mut 0)
}

fn used(hook: &Value) -> bool {
    HOOK_EVENTS.contains(&text(hook, "event"))
}

/// `hooksHash`: what the user approves of a plugin's hooks.
pub fn hooks_hash(hooks: &[Value]) -> String {
    let mut rows: Vec<String> = hooks
        .iter()
        .filter(|h| used(h))
        .map(|h| {
            let take = |k| h.get(k).cloned().unwrap_or(Value::Null);
            let mut row = vec![take("event"), Value::text(text(h, "matcher")), take("command"), take("timeoutMs")];
            if text(h, "type") == "prompt" {
                row.push(Value::text("prompt"));
            }
            if flag(h, "agent") {
                row.push(Value::text("reads-files"));
            }
            Value::Arr(row).write()
        })
        .collect();
    rows.sort_by_cached_key(|row| collation(row));
    sha256(format!("[{}]", rows.join(",")).as_bytes())
}

/// `mcpHash`: what the user approves of a plugin's servers.
pub fn mcp_hash(servers: &Value) -> String {
    let sorted = |v: Option<&Value>| {
        let mut all = members(v).to_vec();
        all.sort_by_cached_key(|(k, _)| collation(k));
        Value::Arr(all.into_iter().map(|(k, v)| Value::Arr(vec![Value::Str(k), v])).collect())
    };
    let mut all = members(Some(servers)).to_vec();
    all.sort_by_cached_key(|(k, _)| collation(k));
    let rows = all.iter().map(|(name, m)| {
        let or = |k, other: Value| m.get(k).filter(|v| **v != Value::Null).cloned().unwrap_or(other);
        Value::Arr(vec![
            Value::text(name.as_str()),
            m.get("transport").cloned().unwrap_or(Value::Null),
            or("command", Value::text("")),
            or("args", Value::Arr(Vec::new())),
            sorted(m.get("env")),
            or("url", Value::text("")),
            sorted(m.get("headers")),
        ])
    });
    sha256(Value::Arr(rows.collect()).write().as_bytes())
}

/// `fillUserConfig`: `${user_config.x}`; unless `raw`, only a value that cannot change a shell command goes in.
pub fn fill_user_config(input: &str, values: &Value, raw: bool) -> String {
    const START: &str = "${user_config.";
    let mut out = String::new();
    let mut rest = input;
    while let Some(at) = rest.find(START) {
        let after = &rest[at + START.len()..];
        let Some(end) = after.find('}').filter(|n| *n > 0) else {
            out.push_str(&rest[..=at]);
            rest = &rest[at + 1..];
            continue;
        };
        out.push_str(&rest[..at]);
        let all = &rest[at..at + START.len() + end + 1];
        let safe = |t: &String| raw || t.chars().all(|c| c.is_ascii_alphanumeric() || "_@%+=:,./ -".contains(c));
        match values.get(&after[..end]).map(string).filter(safe) {
            Some(t) => out.push_str(&t),
            None => out.push_str(all),
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn slug(s: &str) -> String {
    let mut out = String::new();
    for c in s.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').to_string()
}

/// `pluginMcpId`: the server's id in KesherAI's list.
pub fn plugin_mcp_id(plugin: &str, server: &str) -> String {
    let tag = sha256(format!("{plugin}\0{server}").as_bytes());
    let id = format!("p-{}-{}-{}", head(&slug(plugin), 12), head(&slug(server), 8), &tag[..4]);
    let mut out = String::new();
    for c in id.chars() {
        if c != '-' || !out.ends_with('-') {
            out.push(c);
        }
    }
    out
}

/// What a git checkout gave: the temporary folder it is in, removed when dropped.
struct Checkout {
    tmp: PathBuf,
    dir: PathBuf,
    commit: String,
}

impl Drop for Checkout {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.tmp);
    }
}

/// A `GET`: status and text.
pub type Fetch<'a> = dyn Fn(&str) -> Result<(u16, String), String> + 'a;

/// What the store reaches outside its folder.
pub struct Outside<'a> {
    /// The server list.
    pub host: &'a dyn ExtensionHost,
    /// Runs git.
    pub git: &'a dyn GitRun,
    /// A `GET` of a marketplace file: status and text.
    pub fetch: &'a Fetch<'a>,
    /// Seals the sensitive settings.
    pub seal: &'a dyn SecretBox,
    /// The sandbox and its plan, when there is one.
    pub sandbox: Option<(&'a SandboxRuntime<'a>, &'a dyn SandboxParts)>,
    /// The time as an ISO string.
    pub now: &'a dyn Fn() -> String,
}

/// `ClaudePluginStore`.
pub struct ClaudePluginStore<'a> {
    dir: PathBuf,
    out: Outside<'a>,
    plugins: Value,
    marketplaces: Vec<Value>,
    loaded: Members,
}

impl<'a> ClaudePluginStore<'a> {
    /// The store under `dir` (absolute), with what is saved there read (`load`).
    pub fn open(dir: &Path, out: Outside<'a>) -> Self {
        let saved = std::fs::read(dir.join("state.json")).ok().and_then(|b| Value::parse(&String::from_utf8_lossy(&b)));
        let plugins = saved.as_ref().and_then(|s| s.get("plugins")).filter(|p| matches!(p, Value::Obj(_))).cloned().unwrap_or(Value::Obj(Vec::new()));
        let marketplaces = items(saved.as_ref().and_then(|s| s.get("marketplaces"))).to_vec();
        let mut store = ClaudePluginStore { dir: dir.to_path_buf(), out, plugins, marketplaces, loaded: Vec::new() };
        let names: Vec<String> = members(Some(&store.plugins)).iter().map(|(n, _)| n.clone()).collect();
        for name in names {
            store.reread(&name);
        }
        store
    }

    fn data_dir(&self, name: &str) -> PathBuf {
        self.dir.join("data").join(name)
    }

    fn plugin_dir(&self, name: &str) -> Result<PathBuf, String> {
        let b = name.as_bytes();
        let plain = |c: &u8| c.is_ascii_lowercase() || c.is_ascii_digit();
        let fits = (1..=60).contains(&b.len()) && plain(&b[0]) && b.iter().all(|c| plain(c) || b"._-".contains(c));
        if fits {
            Ok(self.dir.join("plugins").join(name))
        } else {
            Err(NO_PLUGIN.into())
        }
    }

    fn state(&self, name: &str) -> Option<&Value> {
        self.plugins.get(name)
    }

    fn known(&self, name: &str) -> Result<Value, String> {
        self.state(name).cloned().ok_or_else(|| NO_PLUGIN.into())
    }

    fn plugin(&self, name: &str) -> Option<&Value> {
        self.loaded.iter().find(|(n, _)| n == name).map(|(_, p)| p)
    }

    fn reread(&mut self, name: &str) {
        let Ok(dir) = self.plugin_dir(name) else { return };
        let inline = self.state(name).and_then(|s| s.get("inline")).cloned();
        let read = load_plugin(&dir.to_string_lossy(), Some(name), inline.as_ref());
        match self.loaded.iter_mut().find(|(n, _)| n == name) {
            Some(slot) => slot.1 = read,
            None => self.loaded.push((name.to_string(), read)),
        }
    }

    fn save(&self) -> Result<(), String> {
        std::fs::create_dir_all(&self.dir).map_err(failed)?;
        let state = object(vec![("plugins", self.plugins.clone()), ("marketplaces", Value::Arr(self.marketplaces.clone()))]);
        write_atomic(&self.dir.join("state.json"), pretty_json(&state).as_bytes()).map_err(failed)
    }

    /// Changes a known plugin's state and saves.
    fn change(&mut self, name: &str, edit: impl FnOnce(&mut Value)) -> Result<(), String> {
        let mut state = self.known(name)?;
        edit(&mut state);
        put(&mut self.plugins, name, state);
        self.save()
    }

    fn active(&self) -> impl Iterator<Item = (&String, &Value)> {
        self.loaded.iter().filter(|(n, _)| self.state(n).is_some_and(|s| flag(s, "enabled"))).map(|entry| (&entry.0, &entry.1))
    }

    fn gather(&self, key: &str) -> Vec<Value> {
        self.active().flat_map(|(_, p)| items(p.get(key)).to_vec()).collect()
    }

    /// `skillRoots` of the plugins that are on.
    pub fn skill_roots(&self) -> Vec<Value> {
        self.gather("skillRoots")
    }

    /// `commands` of the plugins that are on.
    pub fn commands(&self) -> Vec<Value> {
        self.gather("commands")
    }

    /// `agents` of the plugins that are on.
    pub fn agents(&self) -> Vec<Value> {
        self.gather("agents")
    }

    /// `hookCommands`: the approved hooks of the plugins that are on, with the settings filled in.
    pub fn hook_commands(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for (name, p) in self.active() {
            let hooks = items(p.get("hooks"));
            if hooks.is_empty() || self.state(name).map(|s| text(s, "hooksApproved")) != Some(hooks_hash(hooks).as_str()) {
                continue;
            }
            let (env, values) = self.options_of(name, p);
            for hook in hooks.iter().filter(|h| used(h)) {
                let mut hook = hook.clone();
                let command = fill_user_config(text(&hook, "command"), &values, false);
                put(&mut hook, "command", Value::Str(command));
                if !env.is_empty() {
                    put(&mut hook, "env", Value::Obj(env.clone()));
                }
                out.push(hook);
            }
        }
        out
    }

    fn fields(p: &Value) -> Vec<(String, McpbField)> {
        parse_user_config(p.get("userConfig")).unwrap_or_default()
    }

    fn values_of(&self, name: &str) -> Value {
        let config = self.state(name).and_then(|s| s.get("config"));
        let mut out = Value::Obj(members(config.and_then(|c| c.get("values"))).to_vec());
        for (key, sealed) in members(config.and_then(|c| c.get("sealed"))) {
            if let Some(value) = sealed.as_str().and_then(|s| self.out.seal.unseal(s)).and_then(|open| Value::parse(&open)) {
                put(&mut out, key, value);
            }
        }
        out
    }

    /// The `CLAUDE_PLUGIN_OPTION_…` variables and the checked values.
    fn options_of(&self, name: &str, p: &Value) -> (Members, Value) {
        let values = check_user_config(&Self::fields(p), &self.values_of(name), &|t| t.to_string()).values;
        let env = values.iter().map(|(k, v)| {
            let upper: String = k.to_uppercase().chars().map(|c| if c.is_ascii_uppercase() || c.is_ascii_digit() { c } else { '_' }).collect();
            (format!("CLAUDE_PLUGIN_OPTION_{upper}"), Value::Str(string(v)))
        });
        (env.collect(), Value::Obj(values))
    }

    fn missing(&self, name: &str, p: &Value) -> Vec<String> {
        let fields = Self::fields(p);
        let errors = check_user_config(&fields, &self.values_of(name), &|t| t.to_string()).errors;
        errors.iter().map(|(k, _)| fields.iter().find(|(n, _)| n == k).map_or_else(|| k.clone(), |(_, f)| f.title.clone())).collect()
    }

    fn mcp_ok(&self, name: &str) -> bool {
        let approved = self.state(name).map(|s| text(s, "mcpApproved"));
        self.plugin(name).is_some_and(|p| approved == p.get("mcpServers").map(mcp_hash).as_deref())
    }

    fn fields_of(&self, name: &str, p: &Value) -> Value {
        let values = self.values_of(name);
        let shown = user_config_value(&Self::fields(p));
        let out = Self::fields(p).into_iter().map(|(key, f)| {
            let mut out = vec![("key".to_string(), Value::text(key.as_str()))];
            out.extend(members(shown.get(&key)).to_vec());
            let mine = values.get(&key);
            out.push(("has".to_string(), Value::Bool(mine.is_some())));
            if let (false, Some(mine)) = (f.sensitive, mine) {
                out.push(("value".to_string(), mine.clone()));
            }
            Value::Obj(out)
        });
        Value::Arr(out.collect())
    }

    fn installed_now(&self) -> Vec<InstalledPlugin> {
        members(Some(&self.plugins))
            .iter()
            .map(|(n, st)| InstalledPlugin { name: n.clone(), version: self.plugin(n).map(|p| text(p, "version")).filter(|v| !v.is_empty()).map(str::to_string), enabled: flag(st, "enabled") })
            .collect()
    }

    fn info(&self, name: &str, st: &Value, p: &Value, status: Option<&SandboxStatus>) -> Value {
        let hooks = items(p.get("hooks"));
        let servers = p.get("mcpServers").cloned().unwrap_or(Value::Obj(Vec::new()));
        let any_used = hooks.iter().any(used);
        let pick = |v: &Value, keys: &[&str]| Value::Obj(keys.iter().filter_map(|k| Some(((*k).to_string(), v.get(k)?.clone()))).collect());
        let short = |v: &Value| {
            let mut out = pick(v, &["name"]);
            put(&mut out, "description", Value::Str(head(text(v, "description"), 200)));
            out
        };
        let list = |key: &str, map: &dyn Fn(&Value) -> Value| Value::Arr(items(p.get(key)).iter().map(map).collect());
        let mcp = members(Some(&servers)).iter().map(|(n, s)| {
            let target = if text(s, "transport") == "http" {
                text(s, "url").to_string()
            } else {
                std::iter::once(text(s, "command").to_string()).chain(items(s.get("args")).iter().map(string)).collect::<Vec<_>>().join(" ")
            };
            object(vec![("name", Value::text(n.as_str())), ("transport", Value::text(text(s, "transport"))), ("target", Value::Str(head(&target, 300)))])
        });
        let adds = object(vec![
            ("skills", list("skills", &short)),
            ("commands", list("commands", &|c| pick(c, &["command", "title", "hint"]))),
            ("agents", list("agents", &short)),
            ("mcp", Value::Arr(mcp.collect())),
            ("hooks", list("hooks", &|h| {
                let mut out = pick(h, &["event", "matcher", "command", "type", "agent", "timeoutMs"]);
                put(&mut out, "used", Value::Bool(used(h)));
                out
            })),
        ]);
        let mut out: Members = vec![("name".into(), Value::text(name))];
        copy_set(&mut out, p, &["version", "description", "author", "homepage"]);
        out.push(("enabled".into(), Value::Bool(flag(st, "enabled"))));
        out.push(("source".into(), st.get("source").cloned().unwrap_or(Value::Null)));
        copy_set(&mut out, st, &["commit"]);
        out.push(("pinned".into(), Value::Bool(flag(st, "pinned"))));
        copy_set(&mut out, st, &["skippedVersion"]);
        out.push(("installedAt".into(), st.get("installedAt").cloned().unwrap_or(Value::Null)));
        let hooks_hash = hooks_hash(hooks);
        let hooks_are = if !any_used { "none" } else if text(st, "hooksApproved") == hooks_hash { "approved" } else { "needs-approval" };
        let mcp_are = if members(Some(&servers)).is_empty() { "none" } else if self.mcp_ok(name) { "approved" } else { "needs-approval" };
        let runs = any_used || members(Some(&servers)).iter().any(|(_, m)| text(m, "transport") == "stdio");
        let state = if !runs { "none" } else if status.is_some_and(|s| s.active) { "on" } else { status.and_then(|s| s.reason).map_or("no-tool", |r| r.as_str()) };
        let mut sandbox = vec![("state", Value::text(state))];
        if let Some(tool) = status.and_then(|s| s.tool) {
            sandbox.push(("tool", Value::text(tool.as_str())));
        }
        sandbox.push(("network", Value::Bool(flag(st, "network"))));
        let deps: Vec<PluginDependency> = items(p.get("dependencies")).iter().map(dependency).collect();
        let deps = check_dependencies(&deps, &self.installed_now()).into_iter().map(|row| {
            let mut out = vec![("name", Value::Str(row.dependency.name)), ("range", Value::Str(row.dependency.range))];
            out.extend(row.dependency.market.map(|m| ("market", Value::Str(m))));
            out.push(("state", Value::text(row.state.as_str())));
            out.extend(row.have.map(|h| ("have", Value::Str(h))));
            object(out)
        });
        let rest = vec![
            ("adds", adds),
            ("hooksHash", Value::Str(hooks_hash)),
            ("hooks", Value::text(hooks_are)),
            ("mcpHash", Value::Str(mcp_hash(&servers))),
            ("mcp", Value::text(mcp_are)),
            ("sandbox", object(sandbox)),
            ("fields", self.fields_of(name, p)),
            ("dependencies", Value::Arr(deps.collect())),
            ("ready", Value::Bool(self.missing(name, p).is_empty())),
            ("warnings", p.get("warnings").cloned().unwrap_or(Value::Arr(Vec::new()))),
        ];
        out.extend(rest.into_iter().map(|(k, v)| (k.to_string(), v)));
        Value::Obj(out)
    }

    /// `list`: every plugin that is installed.
    pub fn list(&self) -> Vec<Value> {
        let status = self.out.sandbox.map(|(s, _)| s.status());
        members(Some(&self.plugins)).iter().filter_map(|(name, st)| Some(self.info(name, st, self.plugin(name)?, status.as_ref()))).collect()
    }

    fn one(&self, name: &str) -> Result<Value, String> {
        self.list().into_iter().find(|p| text(p, "name") == name).ok_or_else(|| NO_PLUGIN.into())
    }

    fn sync_mcp(&self, name: &str) -> Result<(), String> {
        let on = self.state(name).is_some_and(|s| flag(s, "enabled")) && self.mcp_ok(name);
        for (server, spec) in members(self.plugin(name).and_then(|p| p.get("mcpServers"))) {
            let mut config = vec![("id", Value::Str(plugin_mcp_id(name, server))), ("name", Value::Str(format!("{server} ({name})"))), ("transport", Value::text(text(spec, "transport")))];
            let none = || Value::Obj(Vec::new());
            if text(spec, "transport") == "stdio" {
                config.extend([("command", Value::text("plugin")), ("args", Value::Arr(Vec::new())), ("env", none())]);
            } else {
                config.extend([("url", Value::text(text(spec, "url"))), ("headers", none())]);
            }
            config.push(("enabled", Value::Bool(on)));
            config.push(("managed", object(vec![("kind", Value::text("plugin")), ("id", Value::Str(format!("{name}:{server}")))])));
            self.out.host.upsert(&object(config))?;
        }
        Ok(())
    }

    fn install_from(&mut self, src: &Path, origin: Value, name: Option<&str>, commit: Option<&str>, pinned: bool, inline: Option<&Value>) -> Result<Value, String> {
        let base = name.map(str::to_string).or_else(|| src.file_name().map(|n| n.to_string_lossy().into_owned()));
        let probe = load_plugin(&src.to_string_lossy(), base.as_deref(), inline);
        if ["skills", "commands", "agents", "hooks"].iter().all(|k| items(probe.get(k)).is_empty()) && members(probe.get("mcpServers")).is_empty() {
            return Err("This folder holds no Claude Code plugin: no skills, commands, agents, hooks or MCP servers were found.".into());
        }
        let name = text(&probe, "name").to_string();
        let dest = self.plugin_dir(&name)?;
        let mut staging = dest.clone().into_os_string();
        staging.push(".new");
        let staging = PathBuf::from(staging);
        let remove = |p: &Path| if std::fs::symlink_metadata(p).is_ok() { std::fs::remove_dir_all(p).map_err(failed) } else { Ok(()) };
        remove(&staging)?;
        copy_plugin(src, &staging)?;
        remove(&dest)?;
        std::fs::rename(&staging, &dest).map_err(failed)?;
        let old = self.state(&name).cloned().unwrap_or(Value::Obj(Vec::new()));
        let mut state: Members = vec![("enabled".into(), old.get("enabled").cloned().unwrap_or(Value::Bool(true)))];
        copy_set(&mut state, &old, &["hooksApproved"]);
        state.push(("source".into(), origin));
        if let Some(commit) = commit.filter(|c| !c.is_empty()) {
            state.push(("commit".into(), Value::text(commit)));
        }
        if let Some(inline) = inline {
            state.push(("inline".into(), inline.clone()));
        }
        if pinned || flag(&old, "pinned") {
            state.push(("pinned".into(), Value::Bool(true)));
        }
        copy_set(&mut state, &old, &["config"]);
        state.push(("installedAt".into(), Value::Str((self.out.now)())));
        put(&mut self.plugins, &name, Value::Obj(state));
        self.reread(&name);
        self.save()?;
        self.sync_mcp(&name)?;
        self.one(&name)
    }

    /// `installFolder`.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn install_folder(&mut self, folder: &str) -> Result<Value, String> {
        let abs = std::path::absolute(folder).map_err(failed)?;
        if !std::fs::symlink_metadata(&abs).is_ok_and(|m| m.is_dir()) {
            return Err("That folder does not exist.".into());
        }
        let shown = abs.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        self.install_from(&abs, object(vec![("kind", Value::text("folder")), ("where", Value::Str(shown))]), None, None, false, None)
    }

    fn checkout(&self, url: &str, reference: &str, sha: &str) -> Result<Checkout, String> {
        if !is_clone_url(url) {
            return Err(BAD_ADDRESS.into());
        }
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.subsec_nanos());
        let tmp = std::env::temp_dir().join(format!("kesher-plugin-{}-{nanos}-{}", std::process::id(), NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)));
        // A new folder of its own, so nothing that was there is used or removed.
        std::fs::create_dir(&tmp).map_err(failed)?;
        let mut out = Checkout { dir: tmp.join("repo"), tmp, commit: String::new() };
        let git = |args: &[&str], cwd: Option<&Path>| self.out.git.run(args, cwd).map_err(|e| e.0);
        if !sha.is_empty() {
            // A revision that starts with `-` would be read as an option.
            if sha.starts_with('-') {
                return Err(BAD_ADDRESS.into());
            }
            std::fs::create_dir(&out.dir).map_err(failed)?;
            git(&["init", "-q"], Some(&out.dir))?;
            git(&["fetch", "-q", "--depth", "1", "--no-tags", url, sha], Some(&out.dir))?;
            git(&["checkout", "-q", "FETCH_HEAD"], Some(&out.dir))?;
        } else {
            let dir = out.dir.to_string_lossy().into_owned();
            let mut args = vec!["clone", "-q", "--depth", "1", "--no-tags", "--single-branch"];
            if !reference.is_empty() {
                args.extend(["--branch", reference]);
            }
            args.extend(["--", url, &dir]);
            git(&args, None)?;
        }
        out.commit = head(kesher_base::js::trim(&git(&["rev-parse", "HEAD"], Some(&out.dir))?), 40);
        Ok(out)
    }

    /// `installGit`: `opts` holds `ref`, `sha`, `subdir`, `name`, `marketplace` and `inline`.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn install_git(&mut self, address: &str, opts: &Value) -> Result<Value, String> {
        let url = git_address(address).ok_or(BAD_ADDRESS)?;
        let co = self.checkout(&url, text(opts, "ref"), text(opts, "sha"))?;
        let subdir = text(opts, "subdir");
        let from = if subdir.is_empty() {
            co.dir.clone()
        } else {
            inside_plugin(&co.dir.to_string_lossy(), subdir).map(PathBuf::from).ok_or("The plugin's folder is outside the repository.")?
        };
        // Stricter than the TypeScript: a link in the repository may not lead the folder out of it.
        if !matches!((co.dir.canonicalize(), from.canonicalize()), (Ok(root), Ok(from)) if from.starts_with(&root)) {
            return Err("The plugin's folder is outside the repository.".into());
        }
        let market = text(opts, "marketplace");
        let bare = url.strip_prefix("https://").unwrap_or(&url);
        let bare = bare.strip_suffix(".git").unwrap_or(bare);
        let mut origin: Members = vec![("kind".into(), Value::text(if market.is_empty() { "git" } else { "marketplace" })), ("where".into(), Value::text(bare))];
        copy_set(&mut origin, opts, &["marketplace", "ref", "subdir"]);
        let name = Some(text(opts, "name")).filter(|n| !n.is_empty());
        self.install_from(&from, Value::Obj(origin), name, Some(&co.commit), !text(opts, "sha").is_empty(), opts.get("inline"))
    }

    /// `setNetwork`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn set_network(&mut self, name: &str, on: bool) -> Result<(), String> {
        self.change(name, |s| put(s, "network", Value::Bool(on)))
    }

    /// `setEnabled`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn set_enabled(&mut self, name: &str, enabled: bool) -> Result<(), String> {
        self.change(name, |s| put(s, "enabled", Value::Bool(enabled)))?;
        self.sync_mcp(name)
    }

    fn approve(&mut self, name: &str, key: &str, part: &str, hash: &str, changed: &str) -> Result<(), String> {
        let p = self.plugin(name).ok_or(NO_PLUGIN)?;
        let now = match part {
            "hooks" => hooks_hash(items(p.get(part))),
            _ => mcp_hash(p.get(part).unwrap_or(&Value::Null)),
        };
        self.known(name)?;
        if now != hash {
            return Err(changed.into());
        }
        self.change(name, |s| put(s, key, Value::text(hash)))
    }

    /// `approveHooks`: the hash the user saw.
    ///
    /// # Errors
    /// When there is no such plugin or its hooks changed.
    pub fn approve_hooks(&mut self, name: &str, hash: &str) -> Result<(), String> {
        self.approve(name, "hooksApproved", "hooks", hash, "The plugin's hooks changed. Look at them again.")
    }

    /// `revokeHooks`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn revoke_hooks(&mut self, name: &str) -> Result<(), String> {
        self.change(name, |s| drop_key(s, "hooksApproved"))
    }

    /// `approveMcp`: the hash the user saw.
    ///
    /// # Errors
    /// When there is no such plugin or its servers changed.
    pub fn approve_mcp(&mut self, name: &str, hash: &str) -> Result<(), String> {
        self.approve(name, "mcpApproved", "mcpServers", hash, "The plugin's MCP servers changed. Look at them again.")?;
        self.sync_mcp(name)
    }

    /// `revokeMcp`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn revoke_mcp(&mut self, name: &str) -> Result<(), String> {
        self.change(name, |s| drop_key(s, "mcpApproved"))?;
        self.sync_mcp(name)
    }

    /// `hashOf`: the hooks' hash.
    pub fn hash_of(&self, name: &str) -> Option<String> {
        self.plugin(name).map(|p| hooks_hash(items(p.get("hooks"))))
    }

    /// `setPinned`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn set_pinned(&mut self, name: &str, pinned: bool) -> Result<(), String> {
        self.change(name, |s| if pinned { put(s, "pinned", Value::Bool(true)) } else { drop_key(s, "pinned") })
    }

    /// `setSkipped`.
    ///
    /// # Errors
    /// When there is no such plugin or it cannot be saved.
    pub fn set_skipped(&mut self, name: &str, version: Option<&str>) -> Result<(), String> {
        self.change(name, |s| match version.filter(|v| !v.is_empty()) {
            Some(v) => put(s, "skippedVersion", Value::text(v)),
            None => drop_key(s, "skippedVersion"),
        })
    }

    /// `uninstall`.
    ///
    /// # Errors
    /// When the name is not valid, or a removal or the save fails.
    pub fn uninstall(&mut self, name: &str) -> Result<(), String> {
        let dir = self.plugin_dir(name)?;
        for (server, _) in members(self.plugin(name).and_then(|p| p.get("mcpServers"))) {
            self.out.host.remove(&plugin_mcp_id(name, server))?;
        }
        drop_key(&mut self.plugins, name);
        self.loaded.retain(|(n, _)| n != name);
        if std::fs::symlink_metadata(&dir).is_ok() {
            std::fs::remove_dir_all(dir).map_err(failed)?;
        }
        self.save()
    }

    /// `update`: `None` for a pinned plugin or one from a folder.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn update(&mut self, name: &str) -> Result<Option<Value>, String> {
        let st = self.known(name)?;
        let source = st.get("source").cloned().unwrap_or(Value::Null);
        if flag(&st, "pinned") || text(&source, "kind") == "folder" {
            return Ok(None);
        }
        if text(&source, "kind") == "marketplace" && !text(&source, "marketplace").is_empty() {
            return self.install_from_marketplace(text(&source, "marketplace"), name).map(Some);
        }
        let mut opts: Members = Vec::new();
        copy_set(&mut opts, &source, &["ref", "subdir"]);
        opts.push(("name".into(), Value::text(name)));
        self.install_git(&format!("https://{}", text(&source, "where")), &Value::Obj(opts)).map(Some)
    }

    /// The saved file of a marketplace; a name that would leave the folder has none.
    fn market_file(&self, name: &str) -> Result<PathBuf, String> {
        if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
            return Err(NO_MARKET.into());
        }
        Ok(self.dir.join("marketplaces").join(name).join("marketplace.json"))
    }

    fn market(&self, name: &str) -> Option<&Value> {
        self.marketplaces.iter().find(|m| text(m, "name") == name)
    }

    fn read_market(&self, name: &str) -> Option<Value> {
        Value::parse(&String::from_utf8_lossy(&std::fs::read(self.market_file(name).ok()?).ok()?))
    }

    /// `addMarketplace`: an address of a `marketplace.json`, or a git repository that holds one.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn add_marketplace(&mut self, input: &str) -> Result<Value, String> {
        let t = kesher_base::js::trim(input);
        let lower = t.to_ascii_lowercase();
        let path = lower.split_once('?').map_or(lower.as_str(), |x| x.0);
        let parse = |s: &str| Value::parse(s).ok_or_else(|| "The marketplace file is not valid JSON.".to_string()).and_then(|j| parse_marketplace(&j).map_err(|e| e.0));
        let write = |file: &Path, value: &Value| -> Result<(), String> {
            std::fs::create_dir_all(file.parent().unwrap_or(file)).map_err(failed)?;
            write_atomic(file, value.write().as_bytes()).map_err(failed)
        };
        let is_file = lower.starts_with("https://") && !t.contains(kesher_base::js::js_space) && path.ends_with(".json") && path.len() > "https://.json".len();
        let (market, kind, place, commit) = if is_file {
            let (status, body) = (self.out.fetch)(t)?;
            if !(200..300).contains(&status) {
                return Err(format!("The marketplace answered {status}."));
            }
            if body.encode_utf16().count() > 1024 * 1024 {
                return Err("The marketplace file is too big.".into());
            }
            let market = parse(&body)?;
            write(&self.market_file(&market.name)?, &market.to_value())?;
            (market, "url", t.to_string(), String::new())
        } else {
            let url = git_address(t).ok_or("Give owner/repo, a git address (https) or the address of a marketplace.json.")?;
            let co = self.checkout(&url, "", "")?;
            let file = co.dir.join(".claude-plugin").join("marketplace.json");
            // Not through a link that leaves the repository.
            let inside = matches!((co.dir.canonicalize(), file.canonicalize()), (Ok(root), Ok(file)) if file.starts_with(&root));
            let body = inside.then(|| std::fs::read(&file).ok()).flatten().ok_or("This repository has no .claude-plugin/marketplace.json.")?;
            let market = parse(&String::from_utf8_lossy(&body))?;
            let file = self.market_file(&market.name)?;
            let root = file.parent().unwrap_or(&file).to_path_buf();
            if std::fs::symlink_metadata(&root).is_ok() {
                std::fs::remove_dir_all(&root).map_err(failed)?;
            }
            copy_plugin(&co.dir, &root)?;
            write(&file, &market.to_value())?;
            (market, "git", url, co.commit.clone())
        };
        let mut entry: Members = [("name", market.name.as_str()), ("kind", kind), ("where", &place)].map(|(k, v)| (k.to_string(), Value::text(v))).to_vec();
        entry.push(("addedAt".into(), Value::Str((self.out.now)())));
        if !commit.is_empty() {
            entry.push(("commit".into(), Value::Str(commit)));
        }
        self.marketplaces.retain(|m| text(m, "name") != market.name);
        self.marketplaces.push(Value::Obj(entry));
        self.save()?;
        Ok(market.to_value())
    }

    /// `refreshMarketplace`.
    ///
    /// # Errors
    /// When there is no such marketplace or it cannot be read again.
    pub fn refresh_marketplace(&mut self, name: &str) -> Result<Value, String> {
        let place = text(self.market(name).ok_or(NO_MARKET)?, "where").to_string();
        self.add_marketplace(&place)
    }

    /// `removeMarketplace`.
    ///
    /// # Errors
    /// When a removal or the save fails.
    pub fn remove_marketplace(&mut self, name: &str) -> Result<(), String> {
        self.marketplaces.retain(|m| text(m, "name") != name);
        let safe: String = name.chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(*c)).collect();
        // Stricter than the TypeScript: nothing left of the name, or dots only, would name a folder above.
        if !safe.chars().all(|c| c == '.') {
            let dir = self.dir.join("marketplaces").join(safe);
            if std::fs::symlink_metadata(&dir).is_ok() {
                std::fs::remove_dir_all(dir).map_err(failed)?;
            }
        }
        self.save()
    }

    /// `marketplaces`: each with its plugins and what is installed of them.
    pub fn marketplaces(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for m in &self.marketplaces {
            let Some(market) = self.read_market(text(m, "name")) else { continue };
            let mut row: Members = vec![("name".into(), Value::text(text(m, "name")))];
            copy_set(&mut row, &market, &["owner"]);
            row.push(("kind".into(), Value::text(text(m, "kind"))));
            let place = text(m, "where");
            row.push(("where".into(), Value::text(place.strip_prefix("https://").unwrap_or(place))));
            copy_set(&mut row, m, &["commit"]);
            if !items(market.get("skipped")).is_empty() {
                copy_set(&mut row, &market, &["skipped"]);
            }
            let plugins = items(market.get("plugins")).iter().map(|e| {
                let name = text(e, "name");
                let installed = self.plugin(name);
                let version = installed.map(|p| text(p, "version")).filter(|v| !v.is_empty());
                let mut shown = e.clone();
                drop_key(&mut shown, "inline");
                let adds = summarize_inline(e.get("inline"));
                if !items(Some(&adds)).is_empty() {
                    put(&mut shown, "adds", adds);
                }
                put(&mut shown, "installed", Value::Bool(installed.is_some()));
                if let Some(version) = version {
                    put(&mut shown, "installedVersion", Value::text(version));
                }
                let skipped = self.state(name).map(|s| text(s, "skippedVersion")).filter(|v| installed.is_some() && !v.is_empty());
                if let Some(skipped) = skipped {
                    put(&mut shown, "skippedVersion", Value::text(skipped));
                }
                let offered = text(e, "version");
                put(&mut shown, "update", Value::Bool(!offered.is_empty() && version.is_some_and(|v| v != offered)));
                let source = e.get("source").cloned().unwrap_or(Value::Null);
                if text(&source, "kind") == "git" && !text(&source, "sha").is_empty() {
                    put(&mut shown, "pinnedTo", Value::Str(head(text(&source, "sha"), 12)));
                }
                shown
            });
            row.push(("plugins".into(), Value::Arr(plugins.collect())));
            out.push(Value::Obj(row));
        }
        out
    }

    /// `installFromMarketplace`: the plugin after the ones it needs.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn install_from_marketplace(&mut self, market: &str, plugin: &str) -> Result<Value, String> {
        let m = self.market(market).cloned().ok_or(NO_MARKET)?;
        let mk = self.read_market(market).ok_or(NO_MARKET)?;
        let entries = items(mk.get("plugins"));
        if !entries.iter().any(|p| text(p, "name") == plugin) {
            return Err("This marketplace has no such plugin.".into());
        }
        let plan: Vec<PlanEntry> = entries.iter().map(|e| PlanEntry { name: text(e, "name").to_string(), dependencies: items(e.get("dependencies")).iter().map(dependency).collect() }).collect();
        let installed: HashSet<String> = members(Some(&self.plugins)).iter().map(|(n, _)| n.clone()).collect();
        let plan = plan_install(plugin, &plan, &installed);
        if let Some(cycle) = plan.cycle {
            return Err(format!("These plugins need each other in a circle ({}), so none was installed.", cycle.join(" > ")));
        }
        for dep in plan.order.iter().filter(|n| *n != plugin) {
            self.install_one(market, &m, entries, dep)?;
        }
        self.install_one(market, &m, entries, plugin)
    }

    fn install_one(&mut self, market: &str, m: &Value, entries: &[Value], plugin: &str) -> Result<Value, String> {
        let e = entries.iter().find(|p| text(p, "name") == plugin).ok_or("This marketplace has no such plugin.")?;
        let source = e.get("source").cloned().unwrap_or(Value::Null);
        let name = text(e, "name");
        if text(&source, "kind") == "git" {
            let mut opts: Members = Vec::new();
            copy_set(&mut opts, &source, &["ref", "sha", "subdir"]);
            opts.push(("name".into(), Value::text(name)));
            opts.push(("marketplace".into(), Value::text(market)));
            copy_set(&mut opts, e, &["inline"]);
            return self.install_git(text(&source, "url"), &Value::Obj(opts));
        }
        if text(m, "kind") != "git" {
            return Err("This marketplace is only a file, so a plugin in a folder of it cannot be fetched. Add the marketplace by its git address.".into());
        }
        let root = self.dir.join("marketplaces").join(market);
        let path = text(&source, "path");
        let from = inside_plugin(&root.to_string_lossy(), path).map(PathBuf::from).ok_or("The plugin's folder is outside the marketplace.")?;
        let shown = format!("{market}/{}", path.strip_prefix("./").unwrap_or(path));
        let origin = object(vec![("kind", Value::text("marketplace")), ("where", Value::Str(shown)), ("marketplace", Value::text(market))]);
        self.install_from(&from, origin, Some(name), Some(text(m, "commit")), false, e.get("inline"))
    }

    /// `configure`: what is wrong with the given values (then nothing is saved).
    ///
    /// # Errors
    /// When there is no such plugin, or a secret cannot be sealed or saved.
    pub fn configure(&mut self, name: &str, given: &Value) -> Result<Value, String> {
        let fields = Self::fields(self.plugin(name).ok_or(NO_PLUGIN)?);
        self.known(name)?;
        let have = self.values_of(name);
        let mut merged = Value::Obj(members(Some(given)).to_vec());
        for (key, _) in fields.iter().filter(|(_, f)| f.sensitive) {
            if given.get(key).is_none() || given.get(key).and_then(Value::as_str) == Some(MASK) {
                match have.get(key) {
                    Some(value) => put(&mut merged, key, value.clone()),
                    None => drop_key(&mut merged, key),
                }
            }
        }
        let checked = check_user_config(&fields, &merged, &|t| t.to_string());
        let hard: Members = checked.errors.iter().filter(|(_, e)| *e != "required").map(|(k, e)| (k.clone(), Value::text(*e))).collect();
        if !hard.is_empty() {
            return Ok(object(vec![("errors", Value::Obj(hard))]));
        }
        let (mut values, mut sealed) = (Vec::new(), Vec::new());
        for (key, value) in checked.values {
            if fields.iter().any(|(k, f)| *k == key && f.sensitive) {
                let secret = self.out.seal.seal(&value.write()).ok_or("The secret cannot be saved safely on this computer.")?;
                sealed.push((key, Value::Str(secret)));
            } else {
                values.push((key, value));
            }
        }
        self.change(name, |s| put(s, "config", object(vec![("values", Value::Obj(values)), ("sealed", Value::Obj(sealed))])))?;
        Ok(object(vec![("errors", Value::Obj(Vec::new()))]))
    }

    /// `resolve`: how to reach an approved server of a plugin that is on.
    ///
    /// # Errors
    /// When it is gone, off, not approved or not filled in.
    pub fn resolve(&self, config: &Value) -> Result<Value, String> {
        let id = config.get("managed").map(|m| text(m, "id")).unwrap_or("");
        let mut parts = id.split(':');
        let (plugin, server) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let found = self.plugin(plugin).and_then(|p| Some((p, p.get("mcpServers")?.get(server)?)));
        let Some((p, spec)) = found.filter(|_| self.state(plugin).is_some_and(|s| flag(s, "enabled"))) else { return Err("This plugin or its server is gone or turned off.".into()) };
        if !self.mcp_ok(plugin) {
            return Err("This plugin's MCP servers are not approved (KesherAI → Extensions → the plugin → approve).".into());
        }
        let root = self.plugin_dir(plugin)?.to_string_lossy().into_owned();
        let bad = self.missing(plugin, p);
        if !bad.is_empty() {
            return Err(format!("Fill in the plugin's settings first: {}.", bad.join(", ")));
        }
        let (options, settings) = self.options_of(plugin, p);
        let fill = |t: &str| fill_user_config(&with_plugin_root(t, &root), &settings, true);
        let filled = |key: &str| -> Members { members(spec.get(key)).iter().map(|(k, v)| (k.clone(), Value::Str(fill(&string(v))))).collect() };
        let mut out = config.clone();
        if text(spec, "transport") == "http" {
            put(&mut out, "url", Value::Str(fill(text(spec, "url"))));
            put(&mut out, "headers", Value::Obj(filled("headers")));
            return Ok(out);
        }
        put(&mut out, "command", Value::Str(fill(text(spec, "command"))));
        put(&mut out, "args", Value::Arr(items(spec.get("args")).iter().map(|a| Value::Str(fill(&string(a)))).collect()));
        let mut env = Value::Obj(filled("env"));
        for (k, v) in options {
            put(&mut env, &k, v);
        }
        put(&mut env, "CLAUDE_PLUGIN_ROOT", Value::Str(root));
        put(&mut out, "env", env);
        Ok(out)
    }

    /// `sandboxServer`: a plugin's program server wrapped in the sandbox; any other is returned as it came.
    ///
    /// # Errors
    /// When the sandbox cannot be planned.
    pub fn sandbox_server(&self, config: &Value, env: &[(String, String)]) -> Result<Value, String> {
        let id = config.get("managed").map(|m| text(m, "id")).unwrap_or("");
        let plugin = id.split(':').next().unwrap_or("");
        let command = text(config, "command");
        let (Some((sandbox, parts)), Some(st), Some(p)) = (self.out.sandbox, self.state(plugin), self.plugin(plugin)) else { return Ok(config.clone()) };
        if text(config, "transport") != "stdio" || command.is_empty() {
            return Ok(config.clone());
        }
        let root = self.plugin_dir(plugin)?.to_string_lossy().into_owned();
        let data = self.data_dir(plugin);
        std::fs::create_dir_all(&data).map_err(failed)?;
        let path = ["PATH", "Path"].iter().find_map(|name| env.iter().find(|(k, _)| k == name)).map(|(_, v)| v.as_str());
        let mut read = vec![root];
        read.extend(runtime_dirs(path, if cfg!(windows) { ';' } else { ':' }));
        let mut write = vec![data.to_string_lossy().into_owned()];
        let fields = user_config_value(&Self::fields(p));
        for (key, value) in members(Some(&self.options_of(plugin, p).1)) {
            let all = match value {
                Value::Arr(a) => a.clone(),
                one => vec![one.clone()],
            };
            for one in all.iter().filter_map(Value::as_str).filter(|s| s.starts_with('/')) {
                match fields.get(key).map(|f| text(f, "type")) {
                    Some("directory") => write.push(one.to_string()),
                    Some("file") => read.push(one.to_string()),
                    _ => {}
                }
            }
        }
        let policy = SandboxPolicy { read_dirs: read, write_dirs: write, network: flag(st, "network"), cwd: None, trusted: Some(vec![self.dir.to_string_lossy().into_owned()]) };
        let args: Vec<String> = items(config.get("args")).iter().map(string).collect();
        let plan = sandbox.plan(parts, command, &args, policy)?;
        let mut out = config.clone();
        if plan.kind.is_some() {
            put(&mut out, "command", Value::Str(plan.command));
            put(&mut out, "args", Value::Arr(plan.args.into_iter().map(Value::Str).collect()));
        }
        Ok(out)
    }

    /// `sandboxHook`: how to run a hook inside the sandbox; `None` runs it as it is.
    ///
    /// # Errors
    /// When the sandbox cannot be planned.
    pub fn sandbox_hook(&self, hook: &Value, cwd: Option<&str>, path: Option<&str>) -> Result<Option<SandboxPlan>, String> {
        let plugin = text(hook, "plugin");
        let (Some((sandbox, parts)), Some(st)) = (self.out.sandbox, self.state(plugin)) else { return Ok(None) };
        let data = self.data_dir(plugin);
        std::fs::create_dir_all(&data).map_err(failed)?;
        let root = text(hook, "root").to_string();
        let mut read = vec![root.clone()];
        read.extend(runtime_dirs(path, if cfg!(windows) { ';' } else { ':' }));
        let mut write = vec![data.to_string_lossy().into_owned()];
        write.extend(cwd.filter(|c| !c.is_empty() && *c != root).map(str::to_string));
        let policy = SandboxPolicy { read_dirs: read, write_dirs: write, network: flag(st, "network"), cwd: cwd.filter(|c| !c.is_empty()).map(str::to_string), trusted: Some(vec![self.dir.to_string_lossy().into_owned()]) };
        let plan = sandbox.plan(parts, "/bin/sh", &["-c".to_string(), text(hook, "command").to_string()], policy)?;
        Ok(plan.kind.is_some().then_some(plan))
    }
}

/// A dependency as `load_plugin` and `parse_marketplace` write it.
fn dependency(d: &Value) -> PluginDependency {
    PluginDependency { name: text(d, "name").to_string(), range: text(d, "range").to_string(), market: d.get("market").and_then(Value::as_str).map(str::to_string) }
}
