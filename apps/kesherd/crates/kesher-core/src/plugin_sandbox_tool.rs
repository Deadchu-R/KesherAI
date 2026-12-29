//! The `plugin_sandbox_status` chat tool (packages/core/src/plugin-sandbox-tool.ts) and the OS sandbox plan of the
//! programs a plugin brings (packages/core/src/sandbox-plan.ts). Library only: nothing calls it and nothing runs.
//! Paths are POSIX paths as text on every system, as the TypeScript's `posix` module.

use std::fmt;
use std::time::{SystemTime, UNIX_EPOCH};

use kesher_base::js;
use kesher_base::json::Value;

use crate::js_coerce;

fn text(s: &str) -> Value {
    Value::text(s)
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn texts(all: &[String]) -> Value {
    Value::Arr(all.iter().map(|s| text(s)).collect())
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|x| x != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(Value::Arr(_) | Value::Obj(_)) => true,
    }
}

/// A member as a template literal writes it.
fn shown(v: Option<&Value>, key: &str) -> String {
    v.and_then(|v| v.get(key)).map_or_else(|| "undefined".to_string(), js_coerce::string)
}

fn line(who: &str, sandbox: Option<&Value>) -> String {
    let state = if sandbox.and_then(|s| s.get("state")).and_then(Value::as_str) == Some("on") {
        "sandboxed".to_string()
    } else {
        format!("not sandboxed ({})", shown(sandbox, "state"))
    };
    let network = if truthy(sandbox.and_then(|s| s.get("network"))) { "allowed" } else { "blocked" };
    format!("- {who}: {state}, network {network}")
}

/// The state as short English text for the model. `status` is the `SandboxStatus` (`None`: unknown), `plugins` the
/// `PluginInfo`s and `extensions` the `ExtensionInfo`s, as JSON.
pub fn plugin_sandbox_text(status: Option<&Value>, plugins: &[Value], extensions: &[Value]) -> String {
    let head = match status {
        Some(s) if truthy(status) => {
            if truthy(s.get("active")) {
                format!("Plugin and extension programs run in the OS sandbox ({}).", shown(status, "tool"))
            } else {
                format!("Plugin and extension programs are NOT sandboxed ({}).", shown(status, "reason"))
            }
        }
        _ => "The sandbox state is unknown.".to_string(),
    };
    let mut out = vec![head];
    let mut rows: Vec<String> = plugins
        .iter()
        .filter(|p| p.get("sandbox").and_then(|s| s.get("state")).and_then(Value::as_str) != Some("none"))
        .map(|p| line(&shown(Some(p), "name"), p.get("sandbox")))
        .collect();
    if rows.is_empty() {
        rows.push("No installed plugin brings a program.".to_string());
    }
    out.extend(rows);
    out.extend(extensions.iter().map(|x| line(&format!("extension {}", shown(Some(x), "displayName")), x.get("sandbox"))));
    out.join("\n")
}

/// Where the tool reads from. A lookup that fails counts as nothing found.
pub trait PluginSandboxDeps {
    /// The installed plugins.
    fn plugins(&self) -> Result<Vec<Value>, String>;
    /// The installed `.mcpb` extensions.
    fn extensions(&self) -> Result<Vec<Value>, String> {
        Ok(Vec::new())
    }
    /// What this computer can do.
    fn status(&self) -> Result<Option<Value>, String>;
    /// The clock (ms).
    fn now(&self) -> f64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0.0, |d| d.as_millis() as f64)
    }
}

/// The tool without its `run`: `{ risk, spec }`.
pub fn plugin_sandbox_tools() -> Vec<Value> {
    let spec = obj(vec![
        ("name", text("plugin_sandbox_status")),
        ("description", text("Shows whether the programs that Claude Code plugins bring (their MCP servers and hooks) and the servers of .mcpb extensions run in the operating system's sandbox, which are not sandboxed and why, and which may use the network. The card has the setting and a network switch per plugin and extension.")),
        ("inputSchema", obj(vec![("type", text("object")), ("properties", obj(Vec::new()))])),
    ]);
    vec![obj(vec![("risk", text("read")), ("spec", spec)])]
}

/// The tool's `run`: `{ output, surface }`.
pub fn run_plugin_sandbox_status(deps: &dyn PluginSandboxDeps) -> Value {
    let at = deps.now();
    let status = deps.status().unwrap_or(None);
    let plugins = deps.plugins().unwrap_or_default();
    let extensions = deps.extensions().unwrap_or_default();
    obj(vec![
        ("output", Value::Str(plugin_sandbox_text(status.as_ref(), &plugins, &extensions))),
        ("surface", obj(vec![("kind", text("plugin-sandbox")), ("data", obj(vec![("at", Value::number(at))]))])),
    ])
}

/// What a plugin's programs may reach. The folders are JSON values because the TypeScript refuses what is not text.
#[derive(Debug, Clone, Default)]
pub struct SandboxPolicy {
    /// Folders (or files) the program may read.
    pub read_dirs: Vec<Value>,
    /// Folders the program may read and write.
    pub write_dirs: Vec<Value>,
    /// The network is open only when this is `true`.
    pub network: Option<Value>,
    /// Where the program starts.
    pub cwd: Option<Value>,
    /// Folders inside KesherAI's data folder that the caller vouches for.
    pub trusted: Vec<String>,
}

/// Where the person's folders are.
#[derive(Debug, Clone, Default)]
pub struct SandboxEnv {
    /// The user's home folder.
    pub home: String,
    /// KesherAI's data folder.
    pub data_root: String,
    /// More folders to keep out.
    pub extra_forbidden: Vec<String>,
}

/// The program that does the sandboxing on this computer.
#[derive(Debug, Clone)]
pub struct SandboxTool {
    /// `bwrap` or `sandbox-exec`.
    pub kind: String,
    /// Its full path.
    pub path: String,
}

/// A folder the plan left out, and why.
#[derive(Debug, Clone, PartialEq)]
pub struct RefusedDir {
    /// The folder.
    pub dir: String,
    /// `forbidden`, `contains-forbidden` or `not-absolute`.
    pub why: &'static str,
}

impl RefusedDir {
    /// As the TypeScript's object.
    pub fn to_value(&self) -> Value {
        obj(vec![("dir", text(&self.dir)), ("why", text(self.why))])
    }
}

/// What to run: the sandbox wrapper, or the plain command when there is none.
#[derive(Debug, Clone)]
pub struct SandboxPlan {
    /// `bwrap`, `sandbox-exec` or `none`.
    pub kind: &'static str,
    /// Why it is `none`.
    pub reason: Option<&'static str>,
    /// The program to start.
    pub command: String,
    /// Its arguments.
    pub args: Vec<String>,
    /// The sandbox-exec profile.
    pub profile: Option<String>,
    /// Whether the network is open.
    pub network: bool,
    /// Folders of the policy that were left out.
    pub refused: Vec<RefusedDir>,
}

impl SandboxPlan {
    /// As the TypeScript's object, members in its order.
    pub fn to_value(&self) -> Value {
        let mut out = vec![("kind", text(self.kind))];
        out.extend(self.reason.map(|r| ("reason", text(r))));
        out.push(("command", text(&self.command)));
        out.push(("args", texts(&self.args)));
        out.extend(self.profile.as_deref().map(|p| ("profile", text(p))));
        out.push(("network", Value::Bool(self.network)));
        out.push(("refused", Value::Arr(self.refused.iter().map(RefusedDir::to_value).collect())));
        obj(out)
    }
}

/// Thrown for a command the wrapper cannot take safely.
#[derive(Debug, Clone, PartialEq)]
pub struct SandboxError(pub String);

impl fmt::Display for SandboxError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SandboxError {}

/// Folders under the home folder that hold keys, tokens or other programs' sessions.
const HOME_SECRETS: [&str; 15] = [
    ".ssh", ".claude", ".aws", ".gnupg", ".azure", ".kube", ".docker", ".netrc", ".git-credentials", ".npmrc", ".pypirc",
    ".config/gcloud", ".config/gh", ".local/share/keyrings", "Library/Keychains",
];

/// What a program needs to start on Linux.
const LINUX_SYSTEM: [&str; 19] = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/etc/alternatives", "/etc/ssl", "/etc/ca-certificates", "/etc/pki", "/etc/ld.so.cache", "/etc/ld.so.conf", "/etc/ld.so.conf.d", "/etc/passwd", "/etc/group", "/etc/nsswitch.conf", "/etc/localtime", "/etc/hosts", "/etc/resolv.conf"];

/// What a program needs to start on macOS.
const MAC_SYSTEM: [&str; 11] = ["/usr", "/bin", "/sbin", "/System", "/Library", "/dev", "/private/etc", "/etc", "/var/db/timezone", "/opt/homebrew", "/Applications"];

/// Node's `posix.normalize`.
fn normalize(path: &str) -> String {
    if path.is_empty() {
        return ".".to_string();
    }
    let absolute = path.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." if parts.last().is_some_and(|p| *p != "..") => {
                parts.pop();
            }
            ".." if absolute => {}
            _ => parts.push(part),
        }
    }
    let mut out = parts.join("/");
    if out.is_empty() {
        if absolute {
            return "/".to_string();
        }
        out.push('.');
    }
    if path.ends_with('/') {
        out.push('/');
    }
    if absolute {
        out.insert(0, '/');
    }
    out
}

/// Removes a trailing slash (not from the root).
fn trim(mut p: String) -> String {
    if p.len() > 1 && p.ends_with('/') {
        p.pop();
    }
    p
}

/// Whether `a` is `b` or inside it.
fn inside(a: &str, b: &str) -> bool {
    a == b || if b == "/" { a.starts_with('/') } else { a.strip_prefix(b).is_some_and(|rest| rest.starts_with('/')) }
}

/// The folders no program of a plugin may reach.
pub fn forbidden_paths(env: &SandboxEnv) -> Vec<String> {
    let home = normalize(&env.home);
    let mut all: Vec<String> = HOME_SECRETS.iter().map(|p| normalize(&format!("{home}/{p}"))).collect();
    all.push(normalize(&env.data_root));
    all.extend(env.extra_forbidden.iter().map(|p| normalize(p)));
    if home != "/" {
        all.push("/Library/Keychains".to_string());
    }
    let mut out: Vec<String> = Vec::new();
    for p in all.into_iter().map(trim) {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out
}

/// Splits a policy's folders into the ones the plan may use (`ok`) and the ones it refuses.
pub fn check_dirs(dirs: &[Value], env: &SandboxEnv, trusted: &[String]) -> (Vec<String>, Vec<RefusedDir>) {
    let forbidden = forbidden_paths(env);
    let data_root = trim(normalize(&env.data_root));
    let trust: Vec<String> = trusted.iter().map(|t| trim(normalize(t))).collect();
    let mut ok: Vec<String> = Vec::new();
    let mut refused = Vec::new();
    for raw in dirs {
        let Some(path) = raw.as_str().filter(|s| s.starts_with('/') && !s.chars().any(|c| c < ' ')) else {
            refused.push(RefusedDir { dir: js::head(&js_coerce::string(raw), 200).to_string(), why: "not-absolute" });
            continue;
        };
        let d = trim(normalize(path));
        if forbidden.iter().any(|f| *f != d && inside(f, &d)) {
            refused.push(RefusedDir { dir: d, why: "contains-forbidden" });
        } else if forbidden.iter().any(|f| inside(&d, f) && !(*f == data_root && trust.iter().any(|t| inside(&d, t)))) {
            refused.push(RefusedDir { dir: d, why: "forbidden" });
        } else if !ok.contains(&d) {
            ok.push(d);
        }
    }
    (ok, refused)
}

/// Quotes a path for a sandbox-exec profile.
fn sb(p: &str) -> String {
    format!("\"{}\"", p.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The Linux command line.
fn bwrap_args(read: &[String], write: &[String], network: bool, cwd: Option<&str>, command: &str, args: &[String]) -> Vec<String> {
    fn push(a: &mut Vec<String>, all: &[&str]) {
        a.extend(all.iter().map(|s| s.to_string()));
    }
    let mut a = Vec::new();
    push(&mut a, &["--die-with-parent", "--new-session", "--unshare-all"]);
    if network {
        push(&mut a, &["--share-net"]);
    }
    push(&mut a, &["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--setenv", "HOME", "/tmp"]);
    for p in LINUX_SYSTEM {
        push(&mut a, &["--ro-bind-try", p, p]);
    }
    // A systemd-resolved machine keeps the real resolv.conf here.
    if network {
        push(&mut a, &["--ro-bind-try", "/run/systemd/resolve", "/run/systemd/resolve"]);
    }
    for p in read.iter().filter(|p| !write.contains(p)) {
        push(&mut a, &["--ro-bind-try", p, p]);
    }
    for p in write {
        push(&mut a, &["--bind-try", p, p]);
    }
    if let Some(cwd) = cwd {
        push(&mut a, &["--chdir", cwd]);
    }
    push(&mut a, &[command]);
    a.extend_from_slice(args);
    a
}

/// The macOS profile: deny everything, then allow what is listed; the forbidden folders are denied last so they win.
fn seatbelt_profile(read: &[String], write: &[String], network: bool, forbidden: &[String]) -> String {
    let subpaths = |ps: &[&str]| {
        let mut real: Vec<String> = Vec::new();
        for p in ps {
            let mut both = vec![p.to_string()];
            if ["/tmp", "/var", "/etc"].iter().any(|start| p.starts_with(start)) {
                both.push(format!("/private{p}"));
            }
            for p in both {
                if !real.contains(&p) {
                    real.push(p);
                }
            }
        }
        real.iter().map(|p| format!("(subpath {})", sb(p))).collect::<Vec<_>>().join(" ")
    };
    let readable: Vec<&str> = MAC_SYSTEM.iter().copied().chain(read.iter().chain(write).map(String::as_str)).collect();
    let writable: Vec<&str> = ["/tmp", "/var/tmp"].into_iter().chain(write.iter().map(String::as_str)).collect();
    let denied: Vec<&str> = forbidden.iter().map(String::as_str).collect();
    let mut lines: Vec<String> = [
        "(version 1)",
        "(deny default)",
        "(allow process-exec)",
        "(allow process-fork)",
        "(allow signal (target self))",
        "(allow sysctl-read)",
        "(allow mach-lookup)",
        "(allow ipc-posix-shm)",
        "(allow file-read-metadata)",
    ]
    .map(String::from)
    .to_vec();
    lines.push(format!("(allow file-read* {})", subpaths(&readable)));
    lines.push(format!("(allow file-write* (literal \"/dev/null\") {})", subpaths(&writable)));
    if network {
        lines.push("(allow network*)".to_string());
    }
    lines.push(format!("(deny file-read* file-write* {})", subpaths(&denied)));
    lines.join("\n")
}

/// The input of [`plan_sandbox`].
#[derive(Debug, Clone, Copy)]
pub struct PlanInput<'a> {
    /// `process.platform`.
    pub platform: &'a str,
    /// The sandbox program found on this computer.
    pub tool: Option<&'a SandboxTool>,
    /// The "run plugin programs in a sandbox" setting.
    pub enabled: bool,
    /// What the program may reach.
    pub policy: &'a SandboxPolicy,
    /// The home and data folders.
    pub env: &'a SandboxEnv,
    /// The program.
    pub command: &'a str,
    /// Its arguments.
    pub args: &'a [String],
}

/// Builds the command that starts a program inside the OS sandbox. An error when the wrapper would read the program's
/// name as its own option.
pub fn plan_sandbox(i: PlanInput<'_>) -> Result<SandboxPlan, SandboxError> {
    let none = |reason| SandboxPlan { kind: "none", reason: Some(reason), command: i.command.to_string(), args: i.args.to_vec(), profile: None, network: true, refused: Vec::new() };
    if !i.enabled {
        return Ok(none("off"));
    }
    let want = match i.platform {
        "linux" => "bwrap",
        "darwin" => "sandbox-exec",
        _ => return Ok(none("unsupported-os")),
    };
    let Some(tool) = i.tool.filter(|t| t.kind == want) else { return Ok(none("no-tool")) };
    if i.command.is_empty() || i.command.starts_with('-') || i.command.contains('\0') {
        return Err(SandboxError("This program name cannot be sandboxed.".to_string()));
    }

    let trusted = &i.policy.trusted;
    let (mut read, mut refused) = check_dirs(&i.policy.read_dirs, i.env, trusted);
    let (write, write_refused) = check_dirs(&i.policy.write_dirs, i.env, trusted);
    let (cwd_ok, cwd_refused) = match &i.policy.cwd {
        Some(cwd) if truthy(Some(cwd)) => check_dirs(std::slice::from_ref(cwd), i.env, trusted),
        _ => (Vec::new(), Vec::new()),
    };
    // A start folder the plan refuses is not mounted either, so the program starts at the sandbox's root.
    let cwd = cwd_ok.first().map(String::as_str);
    read.extend(cwd.map(String::from));
    refused.extend(write_refused);
    refused.extend(cwd_refused);
    let network = i.policy.network == Some(Value::Bool(true));

    let (kind, args, profile) = if want == "bwrap" {
        ("bwrap", bwrap_args(&read, &write, network, cwd, i.command, i.args), None)
    } else {
        let profile = seatbelt_profile(&read, &write, network, &forbidden_paths(i.env));
        let mut args = vec!["-p".to_string(), profile.clone(), i.command.to_string()];
        args.extend_from_slice(i.args);
        ("sandbox-exec", args, Some(profile))
    };
    Ok(SandboxPlan { kind, reason: None, command: tool.path.clone(), args, profile, network, refused })
}
