//! "Import from Claude": `core/claude-import.ts`. Library only: nothing calls it. It reads what Claude Desktop and Claude
//! Code left under the home folder and itself writes nothing: everything that changes KesherAI goes through [`Stores`].
//!
//! Where it differs: an address is read by the narrow reader ([`crate::net::url`]), so a marketplace address that could be
//! read two ways is not offered, and a connector whose address it cannot read has no detail line; a plugin list written
//! as an array is read as none; the text of a failed file read is the system's; command and agent files with accented
//! letters are listed after the plain ones.

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use grep_matcher::Matcher;

use crate::agent_files::name_order;
use crate::chat_schedule::js_string;
use crate::js_coerce::as_parsed;
use crate::json::Value;
use crate::mcp_import::{find_mcp_servers, import_mcp_server, mcp_sources, store_app_sources, McpSource};
use crate::net::url::Url;
use kesher_base::js;

const MAX_FILE: u64 = 100 * 1024 * 1024;
const MAX_MARKDOWN: usize = 256 * 1024;
const DESKTOP: &str = "Claude Desktop";

/// The folders the import looks in. An unset or empty variable is `None`.
#[derive(Debug, Clone)]
pub struct Places {
    pub home: PathBuf,
    /// `APPDATA`.
    pub appdata: Option<PathBuf>,
    /// `LOCALAPPDATA`.
    pub local_appdata: Option<PathBuf>,
    /// `XDG_CONFIG_HOME`.
    pub xdg_config: Option<PathBuf>,
    /// KesherAI's skills folder.
    pub skills_dir: PathBuf,
}

/// An installed extension as the store reports it.
#[derive(Debug, Clone, Copy)]
pub struct Installed {
    pub approved: bool,
    pub ready: bool,
}

/// KesherAI's stores. An `Err` is the reason the page shows.
pub trait Stores {
    /// The MCP server settings there are.
    fn mcp_servers(&mut self) -> Vec<Value>;
    fn add_mcp_server(&mut self, config: Value) -> Result<(), String>;
    fn extension_ids(&mut self) -> Vec<String>;
    /// Installs an extension from its files; nothing of it runs before the person approves it.
    fn install_extension(&mut self, files: Vec<(String, Vec<u8>)>, settings: Value) -> Result<Installed, String>;
    fn plugin_names(&mut self) -> Vec<String>;
    fn marketplace_names(&mut self) -> Vec<String>;
    fn add_marketplace(&mut self, source: &str) -> Result<(), String>;
    /// Installs a plugin folder; `true` when its hooks or servers wait for approval.
    fn install_plugin(&mut self, folder: &Path) -> Result<bool, String>;
    /// Copies a skill's folder into the skills folder, under the same name.
    fn copy_skill(&mut self, from: &Path, name: &str) -> Result<(), String>;
    fn prompt_commands(&mut self) -> Vec<String>;
    fn save_prompt(&mut self, command: &str, title: &str, text: &str) -> Result<(), String>;
    /// The personas' names; `None` when there are no personas, and then agents are not listed.
    fn persona_names(&mut self) -> Option<Vec<String>>;
    fn save_persona(&mut self, persona: Value) -> Result<(), String>;
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(n @ Value::Num(_)) => n.as_f64().is_some_and(|x| x != 0.0),
        Some(_) => true,
    }
}

/// An object's members, or an array's under their indexes.
fn entries(v: Option<&Value>) -> Vec<(String, Value)> {
    match v {
        Some(Value::Obj(members)) => members.clone(),
        Some(Value::Arr(items)) => items.iter().enumerate().map(|(i, v)| (i.to_string(), v.clone())).collect(),
        _ => Vec::new(),
    }
}

/// A JSON file that holds an object.
fn read_object(file: &Path) -> Option<Value> {
    Value::parse(&String::from_utf8_lossy(&fs::read(file).ok()?)).filter(|v| matches!(v, Value::Obj(_))).map(as_parsed)
}

/// A folder's entries that are not links: name and whether it is a folder.
fn listed(dir: &Path) -> Vec<(String, bool)> {
    let Ok(read) = fs::read_dir(dir) else { return Vec::new() };
    read.filter_map(Result::ok)
        .filter_map(|e| {
            let kind = e.file_type().ok()?;
            (kind.is_dir() || kind.is_file()).then(|| (e.file_name().to_string_lossy().into_owned(), kind.is_dir()))
        })
        .collect()
}

/// The folders in a folder (not links), in JavaScript's order of strings.
fn subdirs(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = listed(dir).into_iter().filter(|(_, is_dir)| *is_dir).map(|(n, _)| n).collect();
    names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    names
}

fn sources(p: &Places) -> Vec<McpSource> {
    mcp_sources(&p.home, p.appdata.as_deref())
}

/// The Claude Desktop data folders that exist.
fn desktop_dirs(p: &Places) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = sources(p).into_iter().filter(|s| s.app == DESKTOP).chain(store_app_sources(&p.home, p.local_appdata.as_deref())).filter_map(|s| s.file.parent().map(Path::to_path_buf)).collect();
    let config = p.xdg_config.clone().filter(|d| !d.as_os_str().is_empty()).unwrap_or_else(|| p.home.join(".config"));
    found.push(config.join("Claude"));
    let mut out: Vec<PathBuf> = Vec::new();
    for dir in found {
        if !out.contains(&dir) && fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir()) {
            out.push(dir);
        }
    }
    out
}

struct Extension {
    id: String,
    dir: PathBuf,
    manifest: Value,
    settings: Vec<(String, Value)>,
}

fn desktop_extensions(p: &Places) -> Vec<Extension> {
    let mut out = Vec::new();
    for base in desktop_dirs(p) {
        for id in subdirs(&base.join("Claude Extensions")) {
            let dir = base.join("Claude Extensions").join(&id);
            let Some(manifest) = read_object(&dir.join("manifest.json")) else { continue };
            let saved = read_object(&base.join("Claude Extensions Settings").join(format!("{id}.json")));
            let settings = entries(saved.as_ref().and_then(|s| s.get("userConfig")));
            out.push(Extension { id, dir, manifest, settings });
        }
    }
    out
}

/// The first member that is there and not `null`, else `otherwise`, as a string.
fn first_string(v: &Value, keys: &[&str], otherwise: &str) -> String {
    keys.iter().find_map(|k| v.get(k).filter(|v| **v != Value::Null)).map_or_else(|| otherwise.to_string(), |v| js_string(Some(v)))
}

/// Runs of other characters as one `-`, none at either end.
fn slug(name: &str, keep: impl Fn(char) -> bool) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in name.chars() {
        if keep(c) {
            if gap {
                out.push('-');
                gap = false;
            }
            out.push(c);
        } else {
            gap = true;
        }
    }
    if gap {
        out.push('-');
    }
    out.trim_matches('-').to_string()
}

/// `ExtensionStore.idOf`.
pub fn extension_id(name: &str) -> String {
    let base = slug(&name.to_lowercase(), |c| c.is_ascii_lowercase() || c.is_ascii_digit());
    let id = format!("ext-{}", if base.is_empty() { "x" } else { &base });
    js::head(&id, 31).trim_end_matches('-').to_string()
}

/// The command name the saved prompts accept.
pub fn command_id(name: &str) -> String {
    static WORD: std::sync::OnceLock<grep_regex::RegexMatcher> = std::sync::OnceLock::new();
    let word = WORD.get_or_init(|| js::pattern(r"^[\p{L}\p{N}_-]$", false));
    let keep = |c: char| word.is_match(c.encode_utf8(&mut [0; 4]).as_bytes()).unwrap_or(false);
    js::head(&slug(&js::trim(name).to_lowercase(), keep), 40).to_string()
}

/// `gitAddress`: a GitHub `owner/repo`, or an https address.
pub fn git_address(input: &str) -> Option<String> {
    let t = js::trim(input);
    let part = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b));
    if let Some((owner, repo)) = t.split_once('/').filter(|(o, r)| part(o) && part(r)) {
        return Some(format!("https://github.com/{owner}/{}.git", repo.strip_suffix(".git").unwrap_or(repo)));
    }
    let plain = !t.starts_with('-') && !t.contains(js::js_space);
    (plain && Url::parse(t).is_some_and(|u| u.protocol == "https:")).then(|| t.to_string())
}

/// `new URL(address).host`, without any user name in the address.
fn host_shown(address: &str) -> Option<String> {
    let (scheme, rest) = address.split_once("://")?;
    let end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..end];
    let url = Url::parse(&format!("{scheme}://{}", authority.rsplit('@').next().unwrap_or(authority)))?;
    Some(url.port.map_or_else(|| url.host.clone(), |port| format!("{}:{port}", url.host)))
}

struct Plugin {
    name: String,
    market: Option<String>,
    dir: String,
    version: Option<String>,
}

/// The plugins and marketplaces of `~/.claude/plugins`.
fn code_plugins(p: &Places) -> (Vec<Plugin>, Vec<(String, String)>) {
    let root = p.home.join(".claude").join("plugins");
    let installed = read_object(&root.join("installed_plugins.json"));
    let mut plugins = Vec::new();
    if let Some(Value::Obj(members)) = installed.as_ref().and_then(|i| i.get("plugins")) {
        for (key, v) in members {
            let first = match v {
                Value::Arr(items) => items.first(),
                other => Some(other),
            };
            let mut parts = key.split('@');
            let name = parts.next().unwrap_or_default();
            let market = parts.next().filter(|m| !m.is_empty()).map(str::to_string);
            let Some(dir) = first.and_then(|f| text(f, "installPath")) else { continue };
            if name.is_empty() {
                continue;
            }
            let version = first.and_then(|f| text(f, "version")).map(str::to_string);
            plugins.push(Plugin { name: name.to_string(), market, dir: dir.to_string(), version });
        }
    }
    let mut markets = Vec::new();
    for (name, v) in entries(read_object(&root.join("known_marketplaces.json")).as_ref()) {
        let Some(source) = v.get("source") else { continue };
        let repo = text(source, "repo").filter(|r| !r.is_empty()).filter(|_| text(source, "source") == Some("github"));
        let Some(address) = repo.or_else(|| text(source, "url")).filter(|a| !a.is_empty()) else { continue };
        if git_address(address).is_some() {
            markets.push((name, address.to_string()));
        }
    }
    (plugins, markets)
}

/// The `.md` files of a folder as name and text (small files only).
fn markdown_files(dir: &Path) -> Vec<(String, String)> {
    let mut names: Vec<String> = listed(dir).into_iter().filter(|(n, is_dir)| !is_dir && n.ends_with(".md")).map(|(n, _)| n).collect();
    names.sort_by(|a, b| name_order(a, b));
    let mut out = Vec::new();
    for name in names {
        let file = dir.join(&name);
        // Under the limit in UTF-16 units, a file is at most three times as many bytes.
        if fs::metadata(&file).map_or(true, |m| m.len() > 3 * MAX_MARKDOWN as u64) {
            continue;
        }
        let Ok(bytes) = fs::read(&file) else { continue };
        let body = String::from_utf8_lossy(&bytes).into_owned();
        if !body.is_empty() && js::len(&body) < MAX_MARKDOWN {
            out.push((name.strip_suffix(".md").unwrap_or(&name).to_string(), body));
        }
    }
    out.truncate(200);
    out
}

/// The text between the `---` fences, and what follows them; `None` without frontmatter.
fn fenced(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix("---\r\n").or_else(|| text.strip_prefix("---\n"))?;
    let end = rest.find("\n---")?;
    let body = &rest[end + 4..];
    let body = body.strip_prefix('\r').unwrap_or(body);
    Some((rest[..end].strip_suffix('\r').unwrap_or(&rest[..end]), body.strip_prefix('\n').unwrap_or(body)))
}

/// `key: value` lines; the key's characters are those of `key_ok`.
fn fields(block: &str, key_ok: impl Fn(u8) -> bool, spaced_colon: bool) -> Vec<(&str, &str)> {
    block
        .split('\n')
        .filter_map(|line| {
            let line = line.strip_suffix('\r').unwrap_or(line);
            let (key, value) = line.split_once(':')?;
            let key = if spaced_colon { key.trim_end_matches(js::js_space) } else { key };
            let value = value.trim_start_matches(js::js_space);
            let good = !key.is_empty() && key.bytes().all(&key_ok) && !value.contains(['\r', '\u{2028}', '\u{2029}']);
            good.then(|| (key, js::trim(value)))
        })
        .collect()
}

/// `parseSkillMarkdown`: the description (when the frontmatter has one) and the body.
fn skill_markdown(source: &str) -> (Option<String>, String) {
    let Some((block, body)) = fenced(source) else { return (None, source.to_string()) };
    let all = fields(block, |b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-', false);
    let description = all.iter().rev().find(|(k, _)| *k == "description").map(|(_, v)| {
        let unquoted = ['"', '\''].into_iter().find_map(|q| v.strip_prefix(q)?.strip_suffix(q));
        unquoted.unwrap_or(v).to_string()
    });
    (description, js::trim(body).to_string())
}

/// What a persona keeps of a Claude Code agent file, and what it does not.
struct Agent {
    name: String,
    description: String,
    instructions: String,
    write: bool,
    /// Why it works only in part.
    loss: Option<String>,
}

fn quote_off(v: &str) -> &str {
    let v = v.strip_prefix(['"', '\'']).unwrap_or(v);
    v.strip_suffix(['"', '\'']).unwrap_or(v)
}

/// `parseAgentFile` with `agentLoss`; `None` when the file is not an agent.
fn agent_file(source: &str, fallback: &str) -> Option<Agent> {
    let (block, body) = fenced(source)?;
    let all: Vec<(String, &str)> = fields(block, |b| b.is_ascii_alphabetic() || b == b'_' || b == b'-', true).into_iter().map(|(k, v)| (k.to_ascii_lowercase(), quote_off(v))).collect();
    let field = |key: &str| all.iter().rev().find(|(k, _)| k == key).map(|(_, v)| *v);
    let or = |key: &str| field(key).unwrap_or("");
    let name = js::head(js::trim(if or("name").is_empty() { fallback } else { or("name") }), 60).to_string();
    let description = js::head(or("description"), 500).to_string();
    let instructions = js::head(js::trim(body), 20_000).to_string();
    if name.is_empty() || description.is_empty() || instructions.is_empty() {
        return None;
    }
    let model = or("model");
    let tiered = ["haiku", "opus", "small", "strong", "auto"].contains(&model.to_lowercase().as_str());
    let tools = or("tools").strip_prefix('[').unwrap_or(or("tools"));
    let tools: Vec<&str> = tools.strip_suffix(']').unwrap_or(tools).split(',').map(|x| quote_off(js::trim(x))).filter(|x| !x.is_empty()).collect();
    let write = tools.iter().any(|t| ["edit", "write", "multiedit", "edit_file", "write_file"].contains(&t.to_ascii_lowercase().as_str()));
    // Only whether a limit counts matters here: a number under half a step rounds to none.
    let limit = |v: Option<&str>| v.and_then(|v| v.parse::<f64>().ok()).is_some_and(|n| n.is_finite() && n >= 0.5);
    let lost: Vec<&str> = [
        (!tools.is_empty(), "its tool list"),
        (model.contains('/') || tiered, "its model choice"),
        (or("background").eq_ignore_ascii_case("true"), "running in the background"),
        (limit(field("maxturns").or_else(|| field("steps"))) || limit(field("maxminutes")), "its step and time limits"),
    ]
    .into_iter()
    .filter_map(|(is, what)| is.then_some(what))
    .collect();
    let loss = lost.split_last().map(|(last, rest)| {
        let (list, verb) = if rest.is_empty() { ((*last).to_string(), "is") } else { (format!("{} and {last}", rest.join(", ")), "are") };
        let how = if write { "works in its own copy of the project" } else { "read-only tools" };
        format!("Saved as a persona agent; {list} {verb} not kept (it uses the chat's model and {how}).")
    });
    Some(Agent { name, description, instructions, write, loss })
}

/// The user sub-agents by file name; a broken file has no agent.
fn user_agents(p: &Places) -> Vec<(String, Option<Agent>)> {
    markdown_files(&p.home.join(".claude").join("agents")).into_iter().take(50).map(|(file, body)| {
        let agent = agent_file(&body, &file);
        (file, agent)
    })
    .collect()
}

const BROKEN_AGENT: &str = "It has no frontmatter with a name and description, or no instructions.";

fn sensitive(fields: &[(String, Value)], key: &str) -> bool {
    fields.iter().find(|(k, _)| k == key).is_some_and(|(_, f)| truthy(f.get("sensitive")))
}

#[derive(Default)]
struct Item<'a> {
    id: String,
    kind: &'a str,
    name: String,
    detail: Option<String>,
    have: bool,
    why: Option<String>,
}

impl Item<'_> {
    fn value(self) -> Value {
        let mut out = vec![("id".to_string(), Value::Str(self.id)), ("kind".to_string(), Value::text(self.kind)), ("name".to_string(), Value::Str(self.name))];
        if let Some(detail) = self.detail {
            out.push(("detail".to_string(), Value::Str(detail)));
        }
        out.push(("have".to_string(), Value::Bool(self.have)));
        out.push(("expect".to_string(), Value::text(if self.why.is_some() { "partly" } else { "works" })));
        if let Some(why) = self.why {
            out.push(("why".to_string(), Value::Str(why)));
        }
        Value::Obj(out)
    }
}

fn needs_keys(found: &Value) -> bool {
    ["envNames", "headerNames"].iter().any(|k| matches!(found.get(k), Some(Value::Arr(names)) if !names.is_empty()))
}

fn desktop_servers(p: &Places) -> Vec<Value> {
    find_mcp_servers(&sources(p)).into_iter().filter(|f| text(f, "app") == Some(DESKTOP)).collect()
}

/// `scanClaude`: what can be imported, each as the page reads it. Reads only.
pub fn scan(p: &Places, stores: &mut dyn Stores) -> Vec<Value> {
    let mut items: Vec<Item<'static>> = Vec::new();
    let mine = stores.mcp_servers();
    let args = |v: &Value| v.get("args").filter(|a| **a != Value::Null).map_or_else(|| "[]".to_string(), Value::write);
    for f in desktop_servers(p) {
        let name = text(&f, "name").unwrap_or_default().to_string();
        let url = text(&f, "url").filter(|u| !u.is_empty());
        let have = mine.iter().any(|m| match url {
            Some(url) => text(m, "url") == Some(url),
            None => m.get("command") == f.get("command") && args(m) == args(&f),
        });
        let detail = match url {
            Some(url) => host_shown(url),
            None => text(&f, "command").map(str::to_string),
        };
        let why = needs_keys(&f).then(|| "Keys are not copied: add them in the connector's settings.".to_string());
        items.push(Item { id: format!("connector:{name}"), kind: "connector", name, detail, have, why });
    }
    let have_extensions: HashSet<String> = stores.extension_ids().into_iter().collect();
    for e in desktop_extensions(p) {
        let name = js::head(&first_string(&e.manifest, &["display_name", "name"], &e.id), 80).to_string();
        let secret = entries(e.manifest.get("user_config")).iter().any(|(_, f)| truthy(f.get("sensitive")));
        let why = secret.then(|| "Its secret settings are in the system keychain: enter them again.".to_string());
        let have = have_extensions.contains(&extension_id(&first_string(&e.manifest, &["name"], &e.id)));
        items.push(Item { id: format!("extension:{}", e.id), kind: "extension", name, detail: text(&e.manifest, "version").map(str::to_string), have, why });
    }
    let (plugins, markets) = code_plugins(p);
    let have_plugins: HashSet<String> = stores.plugin_names().into_iter().collect();
    let have_markets: HashSet<String> = stores.marketplace_names().into_iter().collect();
    for (name, source) in markets {
        let detail = Some(source.strip_prefix("https://").unwrap_or(&source).to_string());
        items.push(Item { id: format!("marketplace:{name}"), kind: "marketplace", have: have_markets.contains(&name), name, detail, why: None });
    }
    for plugin in plugins {
        let parts: Vec<&str> = [plugin.version.as_deref(), plugin.market.as_deref()].into_iter().flatten().filter(|s| !s.is_empty()).collect();
        let detail = (!parts.is_empty()).then(|| parts.join(" · "));
        let have = have_plugins.contains(&plugin.name.to_lowercase());
        items.push(Item { id: format!("plugin:{}", plugin.name), kind: "plugin", name: plugin.name, detail, have, why: None });
    }
    let have_skills: HashSet<String> = subdirs(&p.skills_dir).into_iter().collect();
    for s in subdirs(&p.home.join(".claude").join("skills")) {
        items.push(Item { id: format!("skill:{s}"), kind: "skill", have: have_skills.contains(&s), name: s, detail: None, why: None });
    }
    let have_commands: HashSet<String> = stores.prompt_commands().into_iter().collect();
    for (file, _) in markdown_files(&p.home.join(".claude").join("commands")) {
        let n = command_id(&file);
        items.push(Item { id: format!("command:{file}"), kind: "command", name: format!("/{n}"), detail: None, have: have_commands.contains(&n), why: None });
    }
    if let Some(personas) = stores.persona_names() {
        let have: HashSet<String> = personas.iter().map(|n| n.to_lowercase()).collect();
        for (file, agent) in user_agents(p) {
            let id = format!("agent:{file}");
            items.push(match agent {
                Some(a) => Item { id, kind: "agent", have: have.contains(&a.name.to_lowercase()), detail: Some(js::head(&a.description, 80).to_string()), name: a.name, why: a.loss },
                None => Item { id, kind: "agent", name: file, detail: None, have: false, why: Some(BROKEN_AGENT.to_string()) },
            });
        }
    }
    items.into_iter().map(Item::value).collect()
}

/// An extension's files: no links, within the size limits.
fn read_folder(dir: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    fn walk(dir: &Path, rel: &str, out: &mut Vec<(String, Vec<u8>)>, total: &mut u64) -> Result<(), String> {
        let mut found: Vec<(String, bool)> = Vec::new();
        for entry in fs::read_dir(dir.join(rel)).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            if kind.is_dir() || kind.is_file() {
                found.push((entry.file_name().to_string_lossy().into_owned(), kind.is_dir()));
            }
        }
        found.sort();
        for (name, is_dir) in found {
            let path = if rel.is_empty() { name } else { format!("{rel}/{name}") };
            if is_dir {
                walk(dir, &path, out, total)?;
                continue;
            }
            let file = dir.join(&path);
            let size = fs::metadata(&file).map_err(|e| e.to_string())?.len();
            *total += size;
            if size > MAX_FILE || *total > 5 * MAX_FILE || out.len() > 20_000 {
                return Err("The extension is too big.".to_string());
            }
            out.push((path, fs::read(&file).map_err(|e| e.to_string())?));
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(dir, "", &mut out, &mut 0)?;
    Ok(out)
}

/// How one item went: `works` or `partly` with its reason, or the reason it was not imported.
type Outcome = Result<Option<String>, String>;

fn result(id: &str, outcome: Outcome) -> Value {
    let (status, why) = match outcome {
        Ok(None) => ("works", None),
        Ok(Some(why)) => ("partly", Some(why)),
        Err(why) => ("not", Some(why)),
    };
    let mut out = vec![("id".to_string(), Value::text(id)), ("status".to_string(), Value::text(status))];
    if let Some(why) = why.filter(|w| !w.is_empty()) {
        out.push(("why".to_string(), Value::Str(why)));
    }
    Value::Obj(out)
}

/// `importFromClaude`: imports the chosen items of [`scan`] and gives one result per id.
pub fn import(p: &Places, stores: &mut dyn Stores, ids: &[String]) -> Vec<Value> {
    let mut seen = BTreeSet::new();
    let want: Vec<&String> = ids.iter().take(500).filter(|id| seen.insert(id.as_str())).collect();
    let found: HashSet<String> = scan(p, stores).iter().filter_map(|i| text(i, "id").map(str::to_string)).collect();
    let mut results: Vec<Value> = want.iter().filter(|id| !found.contains(id.as_str())).map(|id| result(id, Err("Not found on this computer any more.".to_string()))).collect();
    let has = |id: &str| seen.contains(id) && found.contains(id);

    for f in desktop_servers(p) {
        let name = text(&f, "name").unwrap_or_default();
        let id = format!("connector:{name}");
        if !has(&id) {
            continue;
        }
        let taken: HashSet<String> = stores.mcp_servers().iter().filter_map(|m| text(m, "id").map(str::to_string)).collect();
        let outcome = match import_mcp_server(DESKTOP, name, false, &taken, &sources(p)) {
            None => Err("KesherAI could not read this server's settings.".to_string()),
            Some(config) => stores.add_mcp_server(config).map(|()| needs_keys(&f).then(|| "Added turned off; add its keys, then turn it on.".to_string())),
        };
        results.push(result(&id, outcome));
    }

    for e in desktop_extensions(p) {
        let id = format!("extension:{}", e.id);
        if !has(&id) {
            continue;
        }
        let secret = entries(e.manifest.get("user_config"));
        let plain = Value::Obj(e.settings.iter().filter(|(k, _)| !sensitive(&secret, k)).cloned().collect());
        let outcome = read_folder(&e.dir).and_then(|files| stores.install_extension(files, plain)).map(|info| {
            let todo: Vec<&str> = [(!info.approved, "approve what it runs"), (!info.ready, "fill in its settings (secret ones are not copied)")].into_iter().filter_map(|(is, what)| is.then_some(what)).collect();
            (!todo.is_empty()).then(|| format!("Installed, but it stays off until you {} on the Extensions page.", todo.join(" and ")))
        });
        results.push(result(&id, outcome));
    }

    let (plugins, markets) = code_plugins(p);
    for (name, source) in markets {
        let id = format!("marketplace:{name}");
        if has(&id) {
            results.push(result(&id, stores.add_marketplace(&source).map(|()| None)));
        }
    }
    for plugin in plugins {
        let id = format!("plugin:{}", plugin.name);
        if has(&id) {
            let outcome = stores.install_plugin(Path::new(&plugin.dir)).map(|waits| waits.then(|| "Installed. Its hooks and MCP servers do not run until you approve them.".to_string()));
            results.push(result(&id, outcome));
        }
    }

    let skills = p.home.join(".claude").join("skills");
    for s in subdirs(&skills) {
        let id = format!("skill:{s}");
        if !has(&id) {
            continue;
        }
        let described = fs::read(skills.join(&s).join("SKILL.md")).is_ok_and(|b| skill_markdown(&String::from_utf8_lossy(&b)).0.is_some_and(|d| !d.is_empty()));
        let outcome = if !described {
            Err("It has no SKILL.md with a description.".to_string())
        } else if subdirs(&p.skills_dir).contains(&s) {
            Err("KesherAI already has a skill with this name.".to_string())
        } else {
            stores.copy_skill(&skills.join(&s), &s).map(|()| None)
        };
        results.push(result(&id, outcome));
    }

    for (file, source) in markdown_files(&p.home.join(".claude").join("commands")) {
        let id = format!("command:{file}");
        if !has(&id) {
            continue;
        }
        let (description, body) = skill_markdown(&source);
        let body = js::trim(&body);
        let outcome = stores.save_prompt(&file, description.as_deref().unwrap_or(&file), if body.is_empty() { &source } else { body });
        results.push(result(&id, outcome.map(|()| None)));
    }

    if stores.persona_names().is_some() {
        for (file, agent) in user_agents(p) {
            let id = format!("agent:{file}");
            if !has(&id) {
                continue;
            }
            let outcome = match agent {
                None => Err(BROKEN_AGENT.to_string()),
                Some(a) if stores.persona_names().unwrap_or_default().iter().any(|n| n.to_lowercase() == a.name.to_lowercase()) => Err("KesherAI already has a persona with this name.".to_string()),
                Some(a) => {
                    let mut persona = vec![("name".to_string(), Value::Str(a.name)), ("icon".to_string(), Value::text("🤖")), ("instructions".to_string(), Value::Str(a.instructions)), ("agentWhen".to_string(), Value::Str(a.description))];
                    if a.write {
                        persona.push(("agentWrite".to_string(), Value::Bool(true)));
                    }
                    stores.save_persona(Value::Obj(persona)).map(|()| a.loss)
                }
            };
            results.push(result(&id, outcome));
        }
    }
    results
}
