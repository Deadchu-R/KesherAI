//! `extension-sandbox.ts` and `sandbox-runtime.ts`: how a bundled desktop extension's MCP server is started (program,
//! environment, start folder, OS sandbox) and how the computer's sandbox tool is found. A library nothing calls yet.
//!
//! The parts of `child-env.ts` and `sandbox-plan.ts` are behind [`SandboxParts`], the disk and the programs behind
//! [`ToolHost`] and [`Spawner`].

use std::sync::OnceLock;

use grep_matcher::Matcher;
use kesher_base::js::pattern;

use crate::json::Value;
use crate::plugin_sandbox_tool as sandbox_plan;

/// Environment variables, in the order JavaScript keeps them.
pub type Env = Vec<(String, String)>;

/// `env[key] = value`: a name that is there keeps its place.
fn set(env: &mut Env, key: &str, value: &str) {
    match env.iter_mut().find(|(k, _)| k == key) {
        Some(entry) => value.clone_into(&mut entry.1),
        None => env.push((key.to_string(), value.to_string())),
    }
}

/// Names a bundle may never set.
const NEVER_SET: &str = r"^(?:LD_|DYLD_|ELECTRON_|NODE_OPTIONS$|NODE_PATH$|PYTHONSTARTUP$|PYTHONHOME$|PYTHONINSPECT$)";

/// What a Python server always gets.
const PYTHON_ENV: [(&str, &str); 4] =
    [("PYTHONNOUSERSITE", "1"), ("PYTHONDONTWRITEBYTECODE", "1"), ("PYTHONIOENCODING", "utf-8"), ("PYTHONUNBUFFERED", "1")];

/// `bwrap` or `sandbox-exec`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolKind {
    /// Linux.
    Bwrap,
    /// macOS.
    SandboxExec,
}

impl ToolKind {
    /// The program's name, as the TypeScript writes it.
    pub fn as_str(self) -> &'static str {
        match self {
            ToolKind::Bwrap => "bwrap",
            ToolKind::SandboxExec => "sandbox-exec",
        }
    }
}

/// The sandbox program found on this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxTool {
    /// Which one.
    pub kind: ToolKind,
    /// Its full path.
    pub path: String,
}

/// Why a program is not sandboxed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SandboxReason {
    /// The setting is off.
    Off,
    /// No working tool.
    NoTool,
    /// A system with no way to do it.
    UnsupportedOs,
}

impl SandboxReason {
    /// The TypeScript's word.
    pub fn as_str(self) -> &'static str {
        match self {
            SandboxReason::Off => "off",
            SandboxReason::NoTool => "no-tool",
            SandboxReason::UnsupportedOs => "unsupported-os",
        }
    }
}

/// The home and data folders, from which the never-reachable list is built.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxEnv {
    /// The user's home folder.
    pub home: String,
    /// KesherAI's data folder.
    pub data_root: String,
    /// More folders to keep out.
    pub extra_forbidden: Option<Vec<String>>,
}

/// What a program may reach.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxPolicy {
    /// Folders or files it may read.
    pub read_dirs: Vec<String>,
    /// Folders it may read and write.
    pub write_dirs: Vec<String>,
    /// Whether it may use the network.
    pub network: bool,
    /// Where it starts.
    pub cwd: Option<String>,
    /// Folders inside the data folder the caller vouches for.
    pub trusted: Option<Vec<String>>,
}

/// What `planSandbox` is asked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlanAsk {
    /// `process.platform`.
    pub platform: String,
    /// The working tool, if any.
    pub tool: Option<SandboxTool>,
    /// The setting.
    pub enabled: bool,
    /// What may be reached.
    pub policy: SandboxPolicy,
    /// The home and data folders.
    pub env: SandboxEnv,
    /// The program.
    pub command: String,
    /// Its arguments.
    pub args: Vec<String>,
}

/// What `planSandbox` answers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxPlan {
    /// The wrapper; `None` is the TypeScript's `"none"`.
    pub kind: Option<ToolKind>,
    /// Why there is none.
    pub reason: Option<SandboxReason>,
    /// The program to start.
    pub command: String,
    /// Its arguments.
    pub args: Vec<String>,
    /// Whether the network is open.
    pub network: bool,
    /// The folders of the policy that were left out.
    pub refused_dirs: Vec<String>,
}

impl PlanAsk {
    /// The answer of the port of `planSandbox` ([`crate::plugin_sandbox_tool::plan_sandbox`]) in this module's terms:
    /// what [`SandboxParts::plan_sandbox`] gives outside a replay.
    ///
    /// # Errors
    /// The text of its `SandboxError`.
    pub fn plan(&self) -> Result<SandboxPlan, String> {
        let values = |texts: &[String]| texts.iter().map(Value::text).collect();
        let tool = self.tool.as_ref().map(|t| sandbox_plan::SandboxTool { kind: t.kind.as_str().to_string(), path: t.path.clone() });
        let policy = sandbox_plan::SandboxPolicy {
            read_dirs: values(&self.policy.read_dirs),
            write_dirs: values(&self.policy.write_dirs),
            network: Some(Value::Bool(self.policy.network)),
            cwd: self.policy.cwd.as_ref().map(Value::text),
            trusted: self.policy.trusted.clone().unwrap_or_default(),
        };
        let env = sandbox_plan::SandboxEnv {
            home: self.env.home.clone(),
            data_root: self.env.data_root.clone(),
            extra_forbidden: self.env.extra_forbidden.clone().unwrap_or_default(),
        };
        let input = sandbox_plan::PlanInput {
            platform: &self.platform,
            tool: tool.as_ref(),
            enabled: self.enabled,
            policy: &policy,
            env: &env,
            command: &self.command,
            args: &self.args,
        };
        let plan = sandbox_plan::plan_sandbox(input).map_err(|e| e.0)?;
        Ok(SandboxPlan {
            kind: [ToolKind::Bwrap, ToolKind::SandboxExec].into_iter().find(|k| k.as_str() == plan.kind),
            reason: [SandboxReason::Off, SandboxReason::NoTool, SandboxReason::UnsupportedOs].into_iter().find(|r| Some(r.as_str()) == plan.reason),
            command: plan.command,
            args: plan.args,
            network: plan.network,
            refused_dirs: plan.refused.into_iter().map(|r| r.dir).collect(),
        })
    }
}

/// The neighbours this module is written against: `childEnv` (`child-env.ts`) and `planSandbox` (`sandbox-plan.ts`).
pub trait SandboxParts {
    /// `childEnv(from, extra)`.
    fn child_env(&self, from: &[(String, String)], extra: &[(String, String)]) -> Env;

    /// `planSandbox(ask)`.
    ///
    /// # Errors
    /// The text of its `SandboxError`.
    fn plan_sandbox(&self, ask: &PlanAsk) -> Result<SandboxPlan, String>;
}

/// The environment an extension's server gets, and the declared names that were refused.
pub fn extension_env(
    parts: &dyn SandboxParts,
    parent: &[(String, String)],
    runtime: &str,
    declared: &[(String, String)],
    built_in_node: bool,
) -> (Env, Vec<String>) {
    let never = pattern(NEVER_SET, true);
    let name = pattern(r"^[A-Za-z_][A-Za-z0-9_]*$", false);
    let found = |p: &grep_regex::RegexMatcher, s: &str| p.is_match(s.as_bytes()).unwrap_or(false);
    let mut refused = Vec::new();
    let mut extra = Env::new();
    if runtime == "python" {
        extra.extend(PYTHON_ENV.iter().map(|(k, v)| ((*k).to_string(), (*v).to_string())));
    }
    for (k, v) in declared {
        if found(&never, k) || !found(&name, k) {
            refused.push(k.clone());
        } else if k != "__proto__" {
            // In JavaScript `declared["__proto__"] = text` sets nothing and refuses nothing.
            set(&mut extra, k, v);
        }
    }
    let mut env = parts.child_env(parent, &extra);
    if built_in_node {
        set(&mut env, "ELECTRON_RUN_AS_NODE", "1");
    }
    (env, refused)
}

/// The program that runs a bundle's server, and whether it is the app's own binary as Node.
pub fn extension_command(runtime: &str, command: &str, electron_exec_path: Option<&str>) -> (String, bool) {
    match electron_exec_path {
        Some(electron) if runtime == "node" && command == "node" && !electron.is_empty() => (electron.to_string(), true),
        _ => (command.to_string(), false),
    }
}

/// Everything one launch is built from.
#[derive(Debug, Clone)]
pub struct LaunchInput {
    /// `node`, `python` or `binary`.
    pub runtime: String,
    /// `mcp_config.command`, filled in.
    pub command: String,
    /// `mcp_config.args`, filled in.
    pub args: Vec<String>,
    /// `mcp_config.env`, filled in.
    pub declared_env: Env,
    /// The unpacked bundle.
    pub app_dir: String,
    /// The extension's own writable folder.
    pub data_dir: String,
    /// Chosen in the extension's settings, to read.
    pub user_read_dirs: Vec<String>,
    /// Chosen in the extension's settings, to write.
    pub user_write_dirs: Vec<String>,
    /// Whether it may use the network.
    pub network: bool,
    /// `process.platform`.
    pub platform: String,
    /// The environment the allowed names are taken from.
    pub parent_env: Env,
    /// The app's binary inside Electron.
    pub electron_exec_path: Option<String>,
    /// The sandbox setting.
    pub enabled: bool,
    /// The working tool.
    pub tool: Option<SandboxTool>,
    /// The home and data folders.
    pub sandbox_env: SandboxEnv,
    /// Folders the runtime needs to read, from [`runtime_dirs`].
    pub runtime_dirs: Vec<String>,
}

/// What an extension's server is started with, and how it is isolated.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    /// The program to start.
    pub command: String,
    /// Its arguments.
    pub args: Vec<String>,
    /// Its environment.
    pub env: Env,
    /// Its start folder.
    pub cwd: String,
    /// `isolation.kind`; `None` is `"none"`.
    pub kind: Option<ToolKind>,
    /// `isolation.reason`.
    pub reason: Option<SandboxReason>,
    /// `isolation.network`.
    pub network: bool,
    /// `isolation.note`.
    pub note: String,
    /// Declared names that were refused.
    pub refused_env: Vec<String>,
    /// Folders the sandbox left out.
    pub refused_dirs: Vec<String>,
}

/// `path.replace(/[\\/][^\\/]+$/, "")`.
fn without_last_name(path: &str) -> &str {
    match path.rfind(['/', '\\']) {
        Some(at) if at + 1 < path.len() => &path[..at],
        _ => path,
    }
}

/// Builds how an extension's server starts.
///
/// # Errors
/// When the command cannot be put in the sandbox safely.
pub fn plan_extension_launch(parts: &dyn SandboxParts, i: &LaunchInput) -> Result<Launch, String> {
    let electron = i.electron_exec_path.as_deref().filter(|e| !e.is_empty());
    let (command, built_in_node) = extension_command(&i.runtime, &i.command, electron);
    let (env, refused_env) = extension_env(parts, &i.parent_env, &i.runtime, &i.declared_env, built_in_node);
    let mut read = vec![i.app_dir.clone()];
    read.extend(i.runtime_dirs.iter().chain(&i.user_read_dirs).cloned());
    // The app's own Node (an Electron binary run as Node) lives outside PATH.
    if let (true, Some(electron)) = (built_in_node, electron) {
        read.push(without_last_name(electron).to_string());
    }
    let mut write = vec![i.data_dir.clone()];
    write.extend(i.user_write_dirs.iter().cloned());
    let plan = parts.plan_sandbox(&PlanAsk {
        platform: i.platform.clone(),
        tool: i.tool.clone(),
        enabled: i.enabled,
        policy: SandboxPolicy {
            read_dirs: read,
            write_dirs: write,
            network: i.network,
            cwd: Some(i.app_dir.clone()),
            trusted: Some(vec![i.app_dir.clone(), i.data_dir.clone()]),
        },
        env: i.sandbox_env.clone(),
        command,
        args: i.args.clone(),
    })?;
    let note = match (plan.kind, plan.reason) {
        (Some(kind), _) => format!(
            "Sandboxed with {}: only its own folders and the ones chosen in its settings; network {}.",
            kind.as_str(),
            if plan.network { "on" } else { "off" }
        ),
        (None, Some(SandboxReason::UnsupportedOs)) => "Not sandboxed: Windows has no filesystem sandbox here, so it gets only the allowed environment variables and starts in its own folder.".to_string(),
        (None, Some(SandboxReason::NoTool)) => format!(
            "Not sandboxed: {} is missing or does not work here; it gets only the allowed environment variables and starts in its own folder.",
            if i.platform == "darwin" { "sandbox-exec" } else { "bwrap" }
        ),
        (None, _) => "Not sandboxed: the sandbox setting is off; it gets only the allowed environment variables and starts in its own folder.".to_string(),
    };
    Ok(Launch {
        command: plan.command,
        args: plan.args,
        env,
        cwd: i.app_dir.clone(),
        kind: plan.kind,
        reason: plan.reason,
        network: plan.kind.is_none() || plan.network,
        note,
        refused_env,
        refused_dirs: plan.refused_dirs,
    })
}

/// The disk and the programs [`SandboxRuntime`] needs.
pub trait ToolHost {
    /// The full path of an executable of this name, looked for in [`search_folders`].
    fn find(&self, name: &str) -> Option<String>;

    /// Runs `program` with `args` (no console window) and says whether it ended well within `timeout_ms`.
    fn run(&self, program: &str, args: &[&str], timeout_ms: u64) -> bool;
}

/// Where an executable is looked for: `PATH` (split by the system's `delimiter`) and the usual system folders.
pub fn search_folders(path_value: Option<&str>, delimiter: char) -> Vec<String> {
    path_value
        .unwrap_or("")
        .split(delimiter)
        .chain(["/usr/bin", "/bin", "/usr/local/bin"])
        .filter(|d| !d.is_empty())
        .map(str::to_string)
        .collect()
}

/// The tiny program run inside the sandbox to see that it works.
pub fn smoke_args(kind: ToolKind) -> &'static [&'static str] {
    match kind {
        ToolKind::Bwrap => &["--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"],
        ToolKind::SandboxExec => &["-p", "(version 1)(allow default)", "/usr/bin/true"],
    }
}

/// How long that program may take.
pub const SMOKE_TIMEOUT_MS: u64 = 10_000;

/// What the page shows about the sandbox on this computer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxStatus {
    /// The setting.
    pub enabled: bool,
    /// `process.platform`.
    pub platform: String,
    /// The tool that is found and works.
    pub tool: Option<ToolKind>,
    /// Plugin programs really run sandboxed.
    pub active: bool,
    /// Why not.
    pub reason: Option<SandboxReason>,
}

/// The sandbox for plugin programs.
pub struct SandboxRuntime<'a> {
    enabled: &'a dyn Fn() -> bool,
    env: SandboxEnv,
    platform: String,
    host: &'a dyn ToolHost,
    found: OnceLock<Option<SandboxTool>>,
}

impl<'a> SandboxRuntime<'a> {
    /// `enabled` reads the setting each time.
    pub fn new(enabled: &'a dyn Fn() -> bool, env: SandboxEnv, platform: &str, host: &'a dyn ToolHost) -> Self {
        SandboxRuntime { enabled, env, platform: platform.to_string(), host, found: OnceLock::new() }
    }

    /// The working tool, looked up once.
    pub fn tool(&self) -> Option<SandboxTool> {
        self.found
            .get_or_init(|| {
                let kind = match self.platform.as_str() {
                    "linux" => ToolKind::Bwrap,
                    "darwin" => ToolKind::SandboxExec,
                    _ => return None,
                };
                let path = self.host.find(kind.as_str()).filter(|p| !p.is_empty())?;
                self.host.run(&path, smoke_args(kind), SMOKE_TIMEOUT_MS).then_some(SandboxTool { kind, path })
            })
            .clone()
    }

    /// What the page shows.
    pub fn status(&self) -> SandboxStatus {
        let enabled = (self.enabled)();
        let tool = self.tool().map(|t| t.kind);
        let reason = if !enabled {
            Some(SandboxReason::Off)
        } else if self.platform != "linux" && self.platform != "darwin" {
            Some(SandboxReason::UnsupportedOs)
        } else if tool.is_none() {
            Some(SandboxReason::NoTool)
        } else {
            None
        };
        SandboxStatus { enabled, platform: self.platform.clone(), tool, active: reason.is_none(), reason }
    }

    /// The command that starts a program under the policy, or the plain command with the reason.
    ///
    /// # Errors
    /// The text of the plan's `SandboxError`.
    pub fn plan(&self, parts: &dyn SandboxParts, command: &str, args: &[String], policy: SandboxPolicy) -> Result<SandboxPlan, String> {
        let tool = self.tool();
        parts.plan_sandbox(&PlanAsk {
            platform: self.platform.clone(),
            tool,
            enabled: (self.enabled)(),
            policy,
            env: self.env.clone(),
            command: command.to_string(),
            args: args.to_vec(),
        })
    }
}

/// The folders a program's own tools live in: each `PATH` folder and its parent, without the system folders.
pub fn runtime_dirs(path_value: Option<&str>, delimiter: char) -> Vec<String> {
    let system = pattern(r"^/(usr|bin|sbin|lib|lib32|lib64)(/|$)", false);
    let mut out: Vec<String> = Vec::new();
    let mut add = |d: &str| {
        if !out.iter().any(|o| o == d) {
            out.push(d.to_string());
        }
    };
    for d in path_value.unwrap_or("").split(delimiter) {
        if !d.starts_with('/') || system.is_match(d.as_bytes()).unwrap_or(false) {
            continue;
        }
        add(d);
        // `d.replace(/\/[^/]+\/?$/, "")`
        let bare = d.strip_suffix('/').unwrap_or(d);
        let parent = match bare.rfind('/') {
            Some(at) if at + 1 < bare.len() => &d[..at],
            _ => d,
        };
        if parent.split('/').count() > 3 {
            add(parent);
        }
    }
    out
}

/// Starts a program: no shell, stdin, stdout and stderr as pipes, no console window on Windows.
pub trait Spawner {
    /// The running program.
    type Child;

    /// Starts `launch.command` with its arguments, exactly its environment and its start folder.
    fn spawn(&self, launch: &Launch) -> Self::Child;
}

/// What a caller gives for one extension; the supervisor fills in this computer's parts.
#[derive(Debug, Clone)]
pub struct ExtensionRequest {
    /// `node`, `python` or `binary`.
    pub runtime: String,
    /// `mcp_config.command`.
    pub command: String,
    /// `mcp_config.args`.
    pub args: Vec<String>,
    /// `mcp_config.env`.
    pub declared_env: Env,
    /// The unpacked bundle.
    pub app_dir: String,
    /// The extension's own writable folder.
    pub data_dir: String,
    /// Chosen folders to read.
    pub user_read_dirs: Vec<String>,
    /// Chosen folders to write.
    pub user_write_dirs: Vec<String>,
    /// Whether it may use the network.
    pub network: bool,
    /// From [`runtime_dirs`].
    pub runtime_dirs: Vec<String>,
}

/// Starts bundled extensions' MCP servers with this computer's sandbox tool, if any.
pub struct ExtensionSandboxSupervisor<'a> {
    /// The sandbox runtime; without one the setting reads as off.
    pub runtime: Option<&'a SandboxRuntime<'a>>,
    /// The home and data folders.
    pub env: SandboxEnv,
    /// `process.platform`.
    pub platform: String,
    /// The environment the allowed names are taken from.
    pub parent_env: Env,
    /// The app's binary inside Electron.
    pub electron_exec_path: Option<String>,
}

impl ExtensionSandboxSupervisor<'_> {
    /// The launch for one extension's server on this computer.
    ///
    /// # Errors
    /// The text of the plan's `SandboxError`.
    pub fn plan(&self, parts: &dyn SandboxParts, i: ExtensionRequest) -> Result<Launch, String> {
        let status = self.runtime.map(SandboxRuntime::status);
        let tool = self.runtime.and_then(SandboxRuntime::tool);
        plan_extension_launch(
            parts,
            &LaunchInput {
                runtime: i.runtime,
                command: i.command,
                args: i.args,
                declared_env: i.declared_env,
                app_dir: i.app_dir,
                data_dir: i.data_dir,
                user_read_dirs: i.user_read_dirs,
                user_write_dirs: i.user_write_dirs,
                network: i.network,
                platform: self.platform.clone(),
                parent_env: self.parent_env.clone(),
                electron_exec_path: self.electron_exec_path.clone(),
                enabled: status.is_some_and(|s| s.enabled),
                tool,
                sandbox_env: self.env.clone(),
                runtime_dirs: i.runtime_dirs,
            },
        )
    }

    /// Starts a launch from [`ExtensionSandboxSupervisor::plan`].
    pub fn start<S: Spawner>(&self, spawner: &S, launch: &Launch) -> S::Child {
        spawner.spawn(launch)
    }
}
