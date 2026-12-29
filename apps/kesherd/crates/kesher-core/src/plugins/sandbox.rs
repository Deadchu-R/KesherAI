//! JSH-03: the sandbox around a plugin's process. Two layers:
//! Node's permission model, with the flags of `plugin-process.ts` (files outside the plugin's folders closed, programs
//! only with "shell"), and the computer's own sandbox ([`plan_sandbox`], as desktop extensions are started) when the
//! setting is on and the plugin asked for neither "filesystem" nor "shell": both of those mean reaching beyond its
//! folders, which the app allows them today.
//!
//! Without a sandbox a plugin runs as it does in the app, with the runner's own refusals. Those are not a boundary
//! against a hostile plugin (docs/security/plugin-host.md).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::hub::{random, to_b64url};
use crate::json::Value;
use crate::plugin_sandbox_tool::{plan_sandbox, PlanInput, SandboxEnv, SandboxPolicy, SandboxTool};
use crate::plugins::host::{node_launch, Launch, Limits, PluginProcesses, PluginSpec};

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

/// Whether this Node runs the runner under the permission model: asked once, by starting an empty plugin of kesherd's own.
/// A plugin whose start fails is never started again without the model: what it says is its own to choose.
pub fn permission_model_works(setup: &NodeSetup, env: &[(String, String)]) -> bool {
    let Ok(name) = random::<12>() else { return false };
    let dir = std::env::temp_dir().join(format!("kesher-probe-{}", to_b64url(&name)));
    // Only Unix sets the folder's mode.
    #[cfg_attr(not(unix), allow(unused_mut))]
    let mut folder = fs::DirBuilder::new();
    // A folder that was not there, for this user alone.
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut folder, 0o700);
    if folder.create(&dir).is_err() {
        return false;
    }
    let works = probe(setup, &dir, env);
    // Only what was made here.
    let _ = fs::remove_file(dir.join("main.mjs"));
    let _ = fs::remove_dir(dir.join("data"));
    let _ = fs::remove_dir(&dir);
    works
}

fn probe(setup: &NodeSetup, dir: &Path, env: &[(String, String)]) -> bool {
    let data_dir = dir.join("data");
    if fs::create_dir(&data_dir).is_err() || fs::write(dir.join("main.mjs"), "export default { activate() {} };").is_err() {
        return false;
    }
    let spec = PluginSpec { id: "probe".into(), dir: dir.into(), main: "main.mjs".into(), data_dir, settings: Value::Obj(vec![]), permissions: vec![], node_sandbox: true };
    let mut flags = setup.flags.clone();
    flags.extend(node_flags(&spec, &setup.runner));
    let host = PluginProcesses::new(Limits::default(), Arc::new(|_, _, _| ()));
    host.start("probe", &node_launch(&setup.node, &flags, &setup.runner, &spec, env)).is_ok()
}

/// The start of a plugin inside its sandbox.
///
/// # Errors
/// A folder name Node would read as more than one folder, or the program cannot be put in the computer's sandbox
/// safely (`SandboxError`'s text).
pub fn sandboxed_launch(setup: &NodeSetup, spec: &PluginSpec, parent_env: &[(String, String)], os: &OsSandbox) -> Result<Sandboxed, String> {
    let model = setup.permission_model;
    // Node reads `*` in an allowed path as "anything" (and older ones a comma as a second path).
    let paths = [&spec.dir, &spec.data_dir, &setup.runner].map(|p| real(p));
    if model && paths.iter().any(|p| p.contains(['*', ','])) {
        return Err(format!("The plugin {} is in a folder whose name has \"*\" or \",\"; move or rename it.", spec.id));
    }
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
