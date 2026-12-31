//! The second part of `mcpb.ts` (R195): filling the `${…}` placeholders, the start command, the bundle's hash and the
//! store of installed extensions (`<dir>/<id>/app`, `data`, `extension.json`, the TypeScript's layout). Library only,
//! nothing calls it. `tests/mcpb_2.rs` compares with the TypeScript.
//!
//! The saved manifest is kept as the JSON that is there, so a file the app wrote reads and writes unchanged.
//! Stricter than the TypeScript: every name of a bundle goes through [`safe_entry_name`], and a secret that cannot be
//! sealed is not saved at all.

use std::path::{Path, PathBuf};

use crate::extension_sandbox::{extension_command, extension_env, runtime_dirs, SandboxParts, SandboxPolicy, SandboxRuntime, SandboxStatus};
use crate::hash::sha256;
use crate::json::Value;
use crate::mcpb::{check_user_config, parse_manifest, parse_user_config, user_config_value, McpbError, McpbField, McpbPaths};
use crate::mcpb_signature::{check_mcpb_signature, Certificate};
use crate::settings_store::SecretBox;
use crate::speeds::pretty_json;
use crate::travel_watches::write_private;
use crate::zip::{read_zip, safe_entry_name, MCPB_LIMITS};

const MASK: &str = "••••";
const GONE: &str = "No such extension.";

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

/// Sets a member where it is, or adds it at the end.
fn put(v: &mut Value, key: &str, value: Value) {
    if let Value::Obj(m) = v {
        match m.iter_mut().find(|(k, _)| k == key) {
            Some(slot) => slot.1 = value,
            None => m.push((key.to_string(), value)),
        }
    }
}

fn refuse<T>(message: impl Into<String>) -> Result<T, McpbError> {
    Err(McpbError::new(message, None))
}

fn failed(e: impl std::fmt::Display) -> McpbError {
    McpbError::new(e.to_string(), None)
}

/// `String(v)`; a list joined by commas.
fn string(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Arr(a) => a.iter().map(string).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
        other => other.write(),
    }
}

/// What the placeholders stand for.
pub struct Context<'a> {
    /// The bundle's folder (`__dirname`).
    pub dir: &'a str,
    /// The settings' values.
    pub values: &'a Value,
    /// The user's folders.
    pub paths: &'a McpbPaths,
    /// `path.sep`.
    pub sep: &'a str,
}

/// `expandTemplate`: `${…}` placeholders; an unknown one stays.
pub fn expand_template(input: &str, ctx: &Context<'_>) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some(at) = rest.find("${") {
        let Some(end) = rest[at + 2..].find('}').filter(|n| *n > 0) else {
            // No name here: one character on, as the regular expression does.
            out.push_str(&rest[..=at]);
            rest = &rest[at + 1..];
            continue;
        };
        let name = &rest[at + 2..at + 2 + end];
        out.push_str(&rest[..at]);
        match name {
            "__dirname" => out.push_str(ctx.dir),
            "HOME" => out.push_str(&ctx.paths.home),
            "DESKTOP" => out.push_str(&ctx.paths.desktop),
            "DOCUMENTS" => out.push_str(&ctx.paths.documents),
            "DOWNLOADS" => out.push_str(&ctx.paths.downloads),
            "pathSeparator" | "/" => out.push_str(ctx.sep),
            _ => match name.strip_prefix("user_config.") {
                Some(key) => out.push_str(&ctx.values.get(key).map(string).unwrap_or_default()),
                None => out.push_str(&rest[at..at + 3 + end]),
            },
        }
        rest = &rest[at + 3 + end..];
    }
    out.push_str(rest);
    out
}

fn texts(v: Option<&Value>) -> Vec<String> {
    items(v).iter().map(string).collect()
}

/// A platform's override of a command field, else the manifest's own.
fn field_for<'a>(manifest: &'a Value, platform: &str, key: &str) -> Option<&'a Value> {
    let over = manifest.get("overrides").and_then(|o| o.get(platform)).and_then(|o| o.get(key));
    over.filter(|v| **v != Value::Null).or_else(|| manifest.get("config").and_then(|c| c.get(key)))
}

/// `startCommand`: the command, arguments and variables of a saved manifest, filled in.
pub fn start_command(manifest: &Value, ctx: &Context<'_>, platform: &str) -> (String, Vec<String>, Vec<(String, String)>) {
    let mut args = Vec::new();
    for a in texts(field_for(manifest, platform, "args")) {
        let single = a.strip_prefix("${user_config.").and_then(|r| r.strip_suffix('}')).filter(|k| !k.is_empty() && !k.contains('}'));
        match single {
            Some(key) => match ctx.values.get(key) {
                None => {}
                Some(Value::Arr(list)) => args.extend(list.iter().map(string)),
                Some(v) => args.push(string(v)),
            },
            None => args.push(expand_template(&a, ctx)),
        }
    }
    let mut env = members(manifest.get("config").and_then(|c| c.get("env"))).to_vec();
    for (k, v) in members(manifest.get("overrides").and_then(|o| o.get(platform)).and_then(|o| o.get("env"))) {
        match env.iter_mut().find(|(name, _)| name == k) {
            Some(slot) => slot.1 = v.clone(),
            None => env.push((k.clone(), v.clone())),
        }
    }
    let env = env.iter().map(|(k, v)| (k.clone(), expand_template(&string(v), ctx))).filter(|(_, v)| !v.is_empty()).collect();
    let command = field_for(manifest, platform, "command").map(string).unwrap_or_default();
    (expand_template(&command, ctx), args, env)
}

/// `bundleHash`: the hash of all the bundle's files by name.
pub fn bundle_hash(files: &[(String, Vec<u8>)]) -> String {
    let mut sorted: Vec<&(String, Vec<u8>)> = files.iter().collect();
    sorted.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let lines: String = sorted.iter().map(|(name, data)| format!("{name}\0{}\n", sha256(data))).collect();
    sha256(lines.as_bytes())
}

/// The hash the user approves: what runs and every file of the bundle.
fn run_hash(saved: &Value) -> String {
    let manifest = saved.get("manifest");
    let mut fields: Vec<(&str, Value)> = ["name", "version", "type", "entryPoint", "config", "overrides"].into_iter().filter_map(|k| Some((k, manifest?.get(k)?.clone()))).collect();
    fields.push(("bundle", Value::text(text(saved, "bundleHash"))));
    sha256(object(fields).write().as_bytes())
}

fn fields_of(saved: &Value) -> Vec<(String, McpbField)> {
    parse_user_config(saved.get("manifest").and_then(|m| m.get("userConfig"))).unwrap_or_default()
}

/// `ExtensionStore.idOf`.
pub fn id_of(name: &str) -> String {
    let mut slug = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    let mut id = format!("ext-{}", if slug.is_empty() { "x" } else { slug });
    id.truncate(31);
    id.trim_end_matches('-').to_string()
}

/// The server list the extensions are put into.
pub trait ExtensionHost {
    /// Adds or changes a server.
    ///
    /// # Errors
    /// The list's own refusal.
    fn upsert(&self, config: &Value) -> Result<(), String>;
    /// Removes a server.
    ///
    /// # Errors
    /// The list's own refusal.
    fn remove(&self, id: &str) -> Result<(), String>;
}

/// `ExtensionStore`.
pub struct ExtensionStore<'a> {
    /// The extensions' folder, absolute.
    pub dir: PathBuf,
    /// The server list.
    pub host: &'a dyn ExtensionHost,
    /// Seals the sensitive settings.
    pub seal: &'a dyn SecretBox,
    /// The user's folders.
    pub paths: McpbPaths,
    /// `process.platform`.
    pub platform: String,
    /// The app's own binary, when it can run as Node.
    pub electron: Option<String>,
    /// The sandbox, when there is one.
    pub sandbox: Option<&'a SandboxRuntime<'a>>,
    /// The environment and the sandbox's plan.
    pub parts: &'a dyn SandboxParts,
    /// The roots a signature may lead to.
    pub roots: &'a [Certificate],
    /// The time, in milliseconds and as an ISO string.
    pub now: &'a dyn Fn() -> (f64, String),
}

impl ExtensionStore<'_> {
    fn folder(&self, id: &str) -> Result<PathBuf, McpbError> {
        let b = id.as_bytes();
        let fits = (1..=31).contains(&b.len()) && b[0] != b'-' && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-');
        if fits {
            Ok(self.dir.join(id))
        } else {
            refuse(GONE)
        }
    }

    fn app(&self, id: &str) -> Result<String, McpbError> {
        Ok(self.folder(id)?.join("app").to_string_lossy().into_owned())
    }

    fn sep(&self) -> &'static str {
        if self.platform == "win32" {
            "\\"
        } else {
            "/"
        }
    }

    fn read(&self, id: &str) -> Option<Value> {
        let bytes = std::fs::read(self.folder(id).ok()?.join("extension.json")).ok()?;
        Value::parse(&String::from_utf8_lossy(&bytes)).filter(|v| v.get("manifest").is_some())
    }

    fn have(&self, id: &str) -> Result<Value, McpbError> {
        self.read(id).map_or_else(|| refuse(GONE), Ok)
    }

    fn write(&self, id: &str, saved: &Value) -> Result<(), McpbError> {
        let folder = self.folder(id)?;
        std::fs::create_dir_all(&folder).map_err(failed)?;
        write_private(&folder.join("extension.json"), pretty_json(saved).as_bytes()).map_err(failed)
    }

    fn values_of(&self, saved: &Value) -> Value {
        let mut out = Value::Obj(members(saved.get("values")).to_vec());
        for (key, sealed) in members(saved.get("sealed")) {
            // Unreadable counts as empty.
            if let Some(value) = sealed.as_str().and_then(|s| self.seal.unseal(s)).and_then(|open| Value::parse(&open)) {
                put(&mut out, key, value);
            }
        }
        out
    }

    fn checked(&self, id: &str, saved: &Value, given: &Value) -> Result<crate::mcpb::Checked, McpbError> {
        let dir = self.app(id)?;
        let values = Value::Obj(Vec::new());
        let ctx = Context { dir: &dir, values: &values, paths: &self.paths, sep: self.sep() };
        Ok(check_user_config(&fields_of(saved), given, &|t| expand_template(t, &ctx)))
    }

    fn info(&self, id: &str, saved: &Value, status: Option<&SandboxStatus>) -> Result<Value, McpbError> {
        let have = self.values_of(saved);
        let checked = self.checked(id, saved, &have)?;
        let empty = Value::Null;
        let manifest = saved.get("manifest").unwrap_or(&empty);
        let take = |k: &str| manifest.get(k).cloned().unwrap_or(Value::Null);
        let shown = user_config_value(&fields_of(saved));
        let fields = fields_of(saved).into_iter().map(|(key, f)| {
            let mut out = vec![("key".to_string(), Value::text(key.as_str()))];
            out.extend(members(shown.get(&key)).to_vec());
            let mine = have.get(&key);
            out.push(("has".to_string(), Value::Bool(mine.is_some())));
            if let (false, Some(mine)) = (f.sensitive, mine) {
                let checked = checked.values.iter().find(|(k, _)| *k == key).map(|(_, v)| v).filter(|v| **v != Value::Null);
                out.push(("value".to_string(), checked.unwrap_or(mine).clone()));
            }
            Value::Obj(out)
        });
        let hash = run_hash(saved);
        let runs = object(vec![
            ("command", field_for(manifest, &self.platform, "command").cloned().unwrap_or(Value::Null)),
            ("args", field_for(manifest, &self.platform, "args").cloned().unwrap_or(Value::Null)),
        ]);
        let active = status.is_some_and(|s| s.active);
        let state = if active { "on" } else { status.and_then(|s| s.reason).map_or("no-tool", |r| r.as_str()) };
        let mut sandbox = vec![("state", Value::text(state))];
        if let Some(tool) = status.filter(|_| active).and_then(|s| s.tool) {
            sandbox.push(("tool", Value::text(tool.as_str())));
        }
        sandbox.push(("network", Value::Bool(saved.get("network") != Some(&Value::Bool(false)))));
        let mut out = vec![("id", Value::text(id)), ("name", take("name")), ("displayName", take("displayName")), ("version", take("version")), ("description", take("description"))];
        if !text(manifest, "author").is_empty() {
            out.push(("author", take("author")));
        }
        out.extend([
            ("type", take("type")),
            ("runtimes", take("runtimes")),
            ("tools", take("tools")),
            ("fields", Value::Arr(fields.collect())),
            ("ready", Value::Bool(checked.errors.is_empty())),
            ("runs", runs),
            ("runHash", Value::text(hash.as_str())),
            ("approved", Value::Bool(text(saved, "approved") == hash)),
            ("sandbox", object(sandbox)),
        ]);
        if let Some(signature) = saved.get("signature") {
            out.push(("signature", signature.clone()));
        }
        out.push(("installedAt", saved.get("installedAt").cloned().unwrap_or(Value::Null)));
        Ok(object(out))
    }

    fn status(&self) -> Option<SandboxStatus> {
        self.sandbox.map(SandboxRuntime::status)
    }

    fn publish(&self, id: &str, saved: &Value) -> Result<Value, McpbError> {
        let info = self.info(id, saved, self.status().as_ref())?;
        let on = |k| info.get(k) == Some(&Value::Bool(true));
        let server = object(vec![
            ("id", Value::text(id)),
            ("name", info.get("displayName").cloned().unwrap_or(Value::Null)),
            ("transport", Value::text("stdio")),
            ("command", Value::text("mcpb")),
            ("args", Value::Arr(Vec::new())),
            ("env", Value::Obj(Vec::new())),
            ("enabled", Value::Bool(on("ready") && on("approved"))),
            ("managed", object(vec![("kind", Value::text("extension")), ("id", Value::text(id))])),
        ]);
        self.host.upsert(&server).map_err(failed)?;
        Ok(info)
    }

    /// `setNetwork`: whether the extension's server may use the network.
    ///
    /// # Errors
    /// When there is no such extension or it cannot be saved.
    pub fn set_network(&self, id: &str, on: bool) -> Result<Value, McpbError> {
        let mut next = self.have(id)?;
        put(&mut next, "network", Value::Bool(on));
        self.write(id, &next)?;
        self.publish(id, &next)
    }

    /// `sandboxServer`: the launch wrapped in the sandbox; any other server is returned as it came.
    ///
    /// # Errors
    /// When the sandbox cannot be planned.
    pub fn sandbox_server(&self, config: &Value, env: &[(String, String)]) -> Result<Value, McpbError> {
        let managed = config.get("managed").filter(|m| text(m, "kind") == "extension").map(|m| text(m, "id")).unwrap_or("");
        let command = text(config, "command");
        let (Some(sandbox), Some(saved)) = (self.sandbox, self.read(managed)) else { return Ok(config.clone()) };
        if text(config, "transport") != "stdio" || command.is_empty() {
            return Ok(config.clone());
        }
        let app = self.app(managed)?;
        let data = self.folder(managed)?.join("data");
        std::fs::create_dir_all(&data).map_err(failed)?;
        let data = data.to_string_lossy().into_owned();
        let path = ["PATH", "Path"].iter().find_map(|name| env.iter().find(|(k, _)| k == name)).map(|(_, v)| v.as_str());
        let mut read = vec![app.clone()];
        read.extend(runtime_dirs(path, if self.platform == "win32" { ';' } else { ':' }));
        if command.starts_with('/') && command != app && !command.starts_with(&format!("{app}/")) {
            read.extend(Path::new(command).parent().map(|p| p.to_string_lossy().into_owned()));
        }
        let mut write = vec![data.clone()];
        let fields = user_config_value(&fields_of(&saved));
        for (key, value) in members(Some(&self.values_of(&saved))) {
            let kind = fields.get(key).map(|f| text(f, "type")).unwrap_or("");
            let all = match value {
                Value::Arr(a) => a.clone(),
                one => vec![one.clone()],
            };
            for one in all.iter().filter_map(Value::as_str).filter(|s| s.starts_with('/')) {
                match kind {
                    "directory" => write.push(one.to_string()),
                    "file" => read.push(one.to_string()),
                    _ => {}
                }
            }
        }
        let policy = SandboxPolicy { read_dirs: read, write_dirs: write, network: saved.get("network") != Some(&Value::Bool(false)), cwd: Some(app.clone()), trusted: Some(vec![app, data]) };
        let plan = sandbox.plan(self.parts, command, &texts(config.get("args")), policy).map_err(failed)?;
        let mut out = config.clone();
        if plan.kind.is_some() {
            put(&mut out, "command", Value::Str(plan.command));
            put(&mut out, "args", Value::Arr(plan.args.into_iter().map(Value::Str).collect()));
        }
        Ok(out)
    }

    /// `install`: a `.mcpb` file's bytes.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn install(&self, bytes: &[u8]) -> Result<Value, McpbError> {
        let (content, signature) = check_mcpb_signature(bytes, self.roots, (self.now)().0);
        if signature.status == "invalid" {
            return Err(McpbError::new(
                "Not installed: the file's signature does not match it. It was changed after it was signed, or it is damaged. Download it again from its publisher.",
                Some("ההתקנה נדחתה: החתימה של הקובץ לא מתאימה לו. הוא שונה אחרי שנחתם, או שהוא פגום. הורידו אותו שוב מהמפרסם."),
            ));
        }
        let files = read_zip(content, &MCPB_LIMITS).map_err(failed)?;
        self.install_files(&files, &Value::Obj(Vec::new()), Some(signature.to_value()))
    }

    /// `installFiles`: the bundle's files by name; `keep` is settings to fill in.
    ///
    /// # Errors
    /// The text the TypeScript throws.
    pub fn install_files(&self, files: &[(String, Vec<u8>)], keep: &Value, signature: Option<Value>) -> Result<Value, McpbError> {
        let Some((_, manifest)) = files.iter().find(|(n, _)| n == "manifest.json") else { return refuse("The file has no manifest.json at its top.") };
        let manifest = parse_manifest(&String::from_utf8_lossy(manifest), &self.platform)?;
        if !files.iter().any(|(n, _)| *n == manifest.entry_point) {
            return refuse(format!("The entry point {} is not in the bundle.", manifest.entry_point));
        }
        // Every name is checked before anything is removed or written.
        let names: Option<Vec<&str>> = files.iter().map(|(n, _)| safe_entry_name(n)).collect();
        let Some(names) = names else { return refuse("The bundle has a file outside its folder.") };
        let id = id_of(&manifest.name);
        let app = self.folder(&id)?.join("app");
        let old = self.read(&id);
        if std::fs::symlink_metadata(&app).is_ok() {
            std::fs::remove_dir_all(&app).map_err(failed)?;
        }
        for (name, (_, data)) in names.iter().zip(files) {
            let target = name.split('/').fold(app.clone(), |p, part| p.join(part));
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent).map_err(failed)?;
            }
            std::fs::write(target, data).map_err(failed)?;
        }
        #[cfg(unix)]
        if manifest.kind == "binary" {
            if let Some(entry) = safe_entry_name(&manifest.entry_point) {
                let _ = std::fs::set_permissions(app.join(entry), std::os::unix::fs::PermissionsExt::from_mode(0o755));
            }
        }
        let manifest_value = manifest.to_value();
        let fields = parse_user_config(manifest_value.get("userConfig")).unwrap_or_default();
        let kept = |part: &str, sensitive: bool| {
            let had = members(old.as_ref().and_then(|o| o.get(part)));
            Value::Obj(had.iter().filter(|(k, _)| fields.iter().any(|(name, f)| name == k && f.sensitive == sensitive)).cloned().collect())
        };
        let mut saved = object(vec![
            ("manifest", manifest_value.clone()),
            ("installedAt", Value::Str((self.now)().1)),
            ("bundleHash", Value::Str(bundle_hash(files))),
            ("values", kept("values", false)),
            ("sealed", kept("sealed", true)),
        ]);
        // A new extension starts without the network.
        match &old {
            Some(old) => {
                if let Some(network) = old.get("network") {
                    put(&mut saved, "network", network.clone());
                }
            }
            None => put(&mut saved, "network", Value::Bool(false)),
        }
        if let Some(signature) = signature {
            put(&mut saved, "signature", signature);
        }
        let approved = old.as_ref().map(|o| text(o, "approved")).unwrap_or("");
        if !approved.is_empty() && approved == run_hash(&saved) {
            put(&mut saved, "approved", Value::text(approved));
        }
        self.write(&id, &saved)?;
        if !members(Some(keep)).is_empty() {
            let mut given = self.values_of(&saved);
            for (k, v) in members(Some(keep)) {
                put(&mut given, k, v.clone());
            }
            let checked = check_user_config(&fields, &given, &|t| t.to_string());
            let (info, _) = self.configure(&id, &Value::Obj(checked.values))?;
            return Ok(info);
        }
        self.publish(&id, &saved)
    }

    /// `list`: the installed extensions by id.
    pub fn list(&self) -> Vec<Value> {
        let mut ids: Vec<String> = std::fs::read_dir(&self.dir).map(|d| d.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default();
        ids.sort();
        let status = self.status();
        ids.iter().filter_map(|id| self.info(id, &self.read(id)?, status.as_ref()).ok()).collect()
    }

    /// `configure`: the info and what is wrong with the given values (then nothing is saved).
    ///
    /// # Errors
    /// When there is no such extension, or a secret cannot be sealed or saved.
    pub fn configure(&self, id: &str, given: &Value) -> Result<(Value, Value), McpbError> {
        let saved = self.have(id)?;
        let have = self.values_of(&saved);
        let fields = fields_of(&saved);
        let mut merged = Value::Obj(members(Some(given)).to_vec());
        for (key, _) in fields.iter().filter(|(_, f)| f.sensitive) {
            if given.get(key).is_none() || given.get(key).and_then(Value::as_str) == Some(MASK) {
                match have.get(key) {
                    Some(value) => put(&mut merged, key, value.clone()),
                    None => {
                        if let Value::Obj(m) = &mut merged {
                            m.retain(|(k, _)| k != key);
                        }
                    }
                }
            }
        }
        let checked = self.checked(id, &saved, &merged)?;
        let hard: Vec<(String, Value)> = checked.errors.iter().filter(|(_, e)| *e != "required").map(|(k, e)| (k.clone(), Value::text(*e))).collect();
        if !hard.is_empty() {
            return Ok((self.info(id, &saved, self.status().as_ref())?, Value::Obj(hard)));
        }
        let (mut values, mut sealed) = (Vec::new(), Vec::new());
        for (key, value) in checked.values {
            if fields.iter().any(|(k, f)| *k == key && f.sensitive) {
                let Some(secret) = self.seal.seal(&value.write()) else { return refuse("The secret cannot be saved safely on this computer.") };
                sealed.push((key, Value::Str(secret)));
            } else {
                values.push((key, value));
            }
        }
        let mut next = saved;
        put(&mut next, "values", Value::Obj(values));
        put(&mut next, "sealed", Value::Obj(sealed));
        self.write(id, &next)?;
        Ok((self.publish(id, &next)?, Value::Obj(Vec::new())))
    }

    /// `resolve`: how to start an approved, filled-in extension.
    ///
    /// # Errors
    /// When it is gone, not approved or not filled in.
    pub fn resolve(&self, config: &Value) -> Result<Value, McpbError> {
        let id = config.get("managed").map(|m| text(m, "id")).unwrap_or("");
        let Some(saved) = self.read(id) else { return refuse("This extension is not installed any more.") };
        if text(&saved, "approved") != run_hash(&saved) {
            return refuse("Approve what this extension runs first (Settings › Connections › Extensions).");
        }
        let checked = self.checked(id, &saved, &self.values_of(&saved))?;
        if !checked.errors.is_empty() {
            let fields = fields_of(&saved);
            let titles: Vec<&str> = checked.errors.iter().map(|(k, _)| fields.iter().find(|(name, _)| name == k).map_or(k.as_str(), |(_, f)| f.title.as_str())).collect();
            return refuse(format!("Fill in the settings first: {}.", titles.join(", ")));
        }
        let dir = self.app(id)?;
        let values = Value::Obj(checked.values);
        let ctx = Context { dir: &dir, values: &values, paths: &self.paths, sep: self.sep() };
        let empty = Value::Null;
        let manifest = saved.get("manifest").unwrap_or(&empty);
        let (command, args, declared) = start_command(manifest, &ctx, &self.platform);
        let runtime = text(manifest, "type");
        let (command, built_in_node) = extension_command(runtime, &command, self.electron.as_deref());
        let (env, _) = extension_env(self.parts, &[], runtime, &declared, built_in_node);
        let mut out = config.clone();
        put(&mut out, "command", Value::Str(command));
        put(&mut out, "args", Value::Arr(args.into_iter().map(Value::Str).collect()));
        put(&mut out, "env", Value::Obj(env.into_iter().map(|(k, v)| (k, Value::Str(v))).collect()));
        put(&mut out, "cwd", Value::Str(dir));
        Ok(out)
    }

    /// `approve`: the hash the user saw, or `None` to take the approval back.
    ///
    /// # Errors
    /// When the extension is gone or changed.
    pub fn approve(&self, id: &str, hash: Option<&str>) -> Result<Value, McpbError> {
        let mut next = self.have(id)?;
        match hash {
            Some(hash) if hash != run_hash(&next) => return refuse("The extension changed. Look at it again."),
            Some(hash) => put(&mut next, "approved", Value::text(hash)),
            None => {
                if let Value::Obj(m) = &mut next {
                    m.retain(|(k, _)| k != "approved");
                }
            }
        }
        self.write(id, &next)?;
        self.publish(id, &next)
    }

    /// `uninstall`: the server leaves the list and the folder is removed.
    ///
    /// # Errors
    /// When the id is not valid, or either removal fails.
    pub fn uninstall(&self, id: &str) -> Result<(), McpbError> {
        let folder = self.folder(id)?;
        self.host.remove(id).map_err(failed)?;
        if std::fs::symlink_metadata(&folder).is_ok() {
            std::fs::remove_dir_all(folder).map_err(failed)?;
        }
        Ok(())
    }
}
