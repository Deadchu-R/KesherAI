//! JSH-03: the sandbox around a plugin's process. Two layers:
//! Node's permission model, with the flags of `plugin-process.ts` (files outside the plugin's folders closed, programs
//! only with "shell"), and the computer's own sandbox ([`plan_sandbox`], as desktop extensions are started) when the
//! setting is on and the plugin asked for neither "filesystem" nor "shell": both of those mean reaching beyond its
//! folders, which the app allows them today.
//!
//! Without a sandbox a plugin runs as it does in the app: with the runner's own refusals, and a warning when Node's
//! model could not be used.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::json::Value;
use crate::plugin_sandbox_tool::{plan_sandbox, PlanInput, SandboxEnv, SandboxPolicy, SandboxTool};
use crate::plugins::host::{child_env, node_launch, Launch, PluginProcesses, PluginSpec, Registered};

/// The programs a plugin runs under.
#[derive(Debug, Clone)]
pub struct NodeSetup {
    /// Node's full path.
    pub node: PathBuf,
    /// The built `plugin-runner`.
    pub runner: PathBuf,
    /// Flags before the runner (tests run its source).
    pub flags: Vec<String>,
    /// What [`permission_model_works`] said.
    pub permission_model: bool,
}

/// The computer's sandbox, as the app knows it.
#[derive(Debug, Clone)]
pub struct OsSandbox {
    /// `linux`, `darwin` or `win32`.
    pub platform: String,
    /// The working tool, if any.
    pub tool: Option<SandboxTool>,
    /// The setting.
    pub enabled: bool,
    /// The home and data folders.
    pub env: SandboxEnv,
}

/// A start with its sandbox.
#[derive(Debug, Clone)]
pub struct Sandboxed {
    /// What the host starts.
    pub launch: Launch,
    /// Whether files outside its folders are closed by Node or the computer's sandbox (not only by the runner).
    pub files_closed: bool,
    /// `bwrap`, `sandbox-exec` or `none`.
    pub kind: &'static str,
    /// What the computer's sandbox left out, or why there is none.
    pub note: String,
}

fn has(spec: &PluginSpec, permission: &str) -> bool {
    spec.permissions.iter().any(|p| p == permission)
}

/// The path with links followed, as Node checks it.
fn real(path: &Path) -> String {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()).to_string_lossy().into_owned()
}

/// Node's permission flags for this plugin. One flag per path: newer Node takes no list.
pub fn node_flags(spec: &PluginSpec, runner: &Path) -> Vec<String> {
    let mut flags = vec!["--experimental-permission".to_string()];
    if has(spec, "filesystem") {
        flags.extend(["--allow-fs-read=*".to_string(), "--allow-fs-write=*".to_string()]);
    } else {
        flags.extend([&spec.dir, &spec.data_dir].map(|p| format!("--allow-fs-read={}", real(p))));
        flags.push(format!("--allow-fs-read={}", real(runner)));
        flags.push(format!("--allow-fs-write={}", real(&spec.data_dir)));
    }
    if has(spec, "shell") {
        flags.extend(["--allow-child-process".to_string(), "--allow-worker".to_string()]);
    }
    flags
}

/// Whether this Node accepts the permission model: asked by starting a tiny process.
pub fn permission_model_works(node: &Path, env: &[(String, String)]) -> bool {
    let mut command = Command::new(node);
    command.args(["--experimental-permission", "--allow-fs-read=*", "-e", "process.exit(process.permission && process.permission.has('fs.read') ? 0 : 3)"]);
    command.env_clear().envs(child_env(env)).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    // CREATE_NO_WINDOW
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000);
    let Ok(mut child) = command.spawn() else { return false };
    let until = Instant::now() + Duration::from_secs(10);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < until => thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

/// The start of a plugin inside its sandbox.
///
/// # Errors
/// The program cannot be put in the computer's sandbox safely (`SandboxError`'s text).
pub fn sandboxed_launch(setup: &NodeSetup, spec: &PluginSpec, parent_env: &[(String, String)], os: &OsSandbox) -> Result<Sandboxed, String> {
    let model = setup.permission_model;
    let mut flags = setup.flags.clone();
    if model {
        flags.extend(node_flags(spec, &setup.runner));
    }
    let closed = model && !has(spec, "filesystem");
    let spec = PluginSpec { node_sandbox: closed, ..spec.clone() };
    let mut launch = node_launch(&setup.node, &flags, &setup.runner, &spec, parent_env);
    let open = |note: &str, launch| Ok(Sandboxed { launch, files_closed: closed, kind: "none", note: note.to_string() });
    if has(&spec, "filesystem") || has(&spec, "shell") {
        return open("The plugin asked to reach beyond its folders, so the computer's sandbox is not used.", launch);
    }

    let (dir, data) = (real(&spec.dir), real(&spec.data_dir));
    let read = [&dir, &data, &real(&setup.runner), &real(&setup.node)].map(Value::text).to_vec();
    let policy = SandboxPolicy {
        read_dirs: read,
        write_dirs: vec![Value::text(&data)],
        network: Some(Value::Bool(has(&spec, "network"))),
        cwd: Some(Value::text(&dir)),
        // A plugin and its data live inside KesherAI's data folder, which is otherwise closed.
        trusted: vec![dir.clone(), data.clone()],
    };
    let program = launch.program.to_string_lossy().into_owned();
    let input = PlanInput { platform: &os.platform, tool: os.tool.as_ref(), enabled: os.enabled, policy: &policy, env: &os.env, command: &program, args: &launch.args };
    let plan = plan_sandbox(input).map_err(|e| e.0)?;
    if plan.kind == "none" {
        let why = match plan.reason {
            Some("off") => "The sandbox setting is off.",
            Some("unsupported-os") => "This system has no sandbox for programs.",
            _ => "The sandbox program is missing or does not work here.",
        };
        return open(why, launch);
    }
    let refused: Vec<String> = plan.refused.iter().map(|r| r.dir.clone()).collect();
    launch.program = PathBuf::from(plan.command);
    launch.args = plan.args;
    let note = if refused.is_empty() { String::new() } else { format!("Left out of the sandbox: {}", refused.join(", ")) };
    Ok(Sandboxed { launch, files_closed: true, kind: plan.kind, note })
}

/// Starts a plugin in its sandbox, as `PluginProcess.start` does: when Node's model refuses something the runner itself
/// needs, once more without it, and `warn` says so. The computer's sandbox is never dropped that way.
///
/// # Errors
/// Those of [`sandboxed_launch`] and [`PluginProcesses::start`].
pub fn start_sandboxed(
    host: &PluginProcesses,
    setup: &NodeSetup,
    spec: &PluginSpec,
    parent_env: &[(String, String)],
    os: &OsSandbox,
    warn: &mut dyn FnMut(&str),
) -> Result<(Registered, Sandboxed), String> {
    let first = sandboxed_launch(setup, spec, parent_env, os)?;
    match host.start(&spec.id, &first.launch) {
        Ok(parts) => Ok((parts, first)),
        Err(why) if setup.permission_model && !has(spec, "filesystem") && model_refused(&why) => {
            let cut: String = why.chars().take(200).collect();
            warn(&format!("Node's file sandbox could not start this plugin ({cut}); it runs in its own process without it."));
            let plain = NodeSetup { permission_model: false, ..setup.clone() };
            let again = sandboxed_launch(&plain, spec, parent_env, os)?;
            host.start(&spec.id, &again.launch).map(|parts| (parts, again))
        }
        Err(why) => Err(why),
    }
}

/// Whether a start failed on Node's own refusal. A plugin's own "did not ask for the permission" is not one.
fn model_refused(why: &str) -> bool {
    why.contains("ERR_ACCESS_DENIED") || why.contains("Access to this API has been restricted")
}
