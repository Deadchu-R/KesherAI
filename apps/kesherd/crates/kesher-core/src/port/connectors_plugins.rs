//! `POST /api/connectors/plugins` (CX2.5, RUST_DECISIONS 7): the app's commands to the plugin host
//! ([`PluginLink`]; the app's side is packages/core/src/kesherd-plugins.ts).
//!
//! For the app alone, as the sign-ins route is: kesherd's own token over loopback, never a browser (`server.rs` refuses
//! an `Origin`), never a request that says it was forwarded, and the app must not forward it (`RUST_FORWARDS`).
//! Approving, starting and calling also need this process to hold `connectors.owner`; cancelling and stopping only end
//! things, so they need no lock.
//!
//! The request names no program: Node and the plugin runner are those of kesherd's own environment, set by the app that
//! started it. A plugin's folder must sit directly in the data folder's `plugins`, and its data folder is kesherd's
//! choice (`plugin-data/<id>`), whatever the command says.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, PoisonError};

use crate::api::{Host, Json, Request, Response};
use crate::plugin_sandbox_tool::SandboxEnv;
use crate::plugins::host::{Limits, PluginProcesses};
use crate::plugins::link::PluginLink;
use crate::plugins::sandbox::{permission_model_works, NodeSetup, OsSandbox};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/connectors/plugins", handle: command }];

/// The Node the app runs its own plugins with.
const NODE: &str = "KESHER_PLUGIN_NODE";
/// The app's `plugin-runner`.
const RUNNER: &str = "KESHER_PLUGIN_RUNNER";

/// What a relay, a proxy or a tunnel adds: the app asks directly and sends none.
const FORWARDED: [&str; 10] = [
    "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "cf-connecting-ip", "cf-ray",
    "tailscale-user-login", "tailscale-headers-info", "tailscale-funnel-request",
];

type Links = HashMap<PathBuf, Arc<PluginLink>>;

/// The plugins this process runs, by data folder.
static HELD: Mutex<Option<Links>> = Mutex::new(None);

/// How often each plugin (`""`: all of them) of a data folder was ended. A start that an end overtook, also before
/// there was a link to tell, does not leave its plugin running.
static ENDS: Mutex<Option<HashMap<(PathBuf, String), u64>>> = Mutex::new(None);

fn end(data: &Path, id: &str) {
    let mut ends = ENDS.lock().unwrap_or_else(PoisonError::into_inner);
    *ends.get_or_insert_with(HashMap::new).entry((data.to_path_buf(), id.to_string())).or_default() += 1;
}

fn ends_of(data: &Path, id: &str) -> [u64; 2] {
    let ends = ENDS.lock().unwrap_or_else(PoisonError::into_inner);
    [id, ""].map(|id| ends.as_ref().and_then(|e| e.get(&(data.to_path_buf(), id.to_string()))).copied().unwrap_or_default())
}

/// One of the app's two programs, from kesherd's environment: a full path to a file.
fn program(name: &str) -> Option<PathBuf> {
    std::env::var_os(name).map(PathBuf::from).filter(|p| p.is_absolute() && p.is_file())
}

/// Node and the runner; `None` when kesherd was not started with them.
fn setup() -> Option<NodeSetup> {
    static SETUP: OnceLock<NodeSetup> = OnceLock::new();
    if let Some(setup) = SETUP.get() {
        return Some(setup.clone());
    }
    let (node, runner) = (program(NODE)?, program(RUNNER)?);
    // The runner's source (the app run from its sources) needs Node to strip its types.
    let flags = if runner.extension().is_some_and(|e| e == "ts") { vec!["--experimental-strip-types".to_string()] } else { Vec::new() };
    let mut setup = NodeSetup { node, runner, flags, permission_model: false };
    setup.permission_model = permission_model_works(&setup, &environment());
    Some(SETUP.get_or_init(|| setup).clone())
}

/// What the plugins' environment is taken from. The app's Node is Electron, which runs as Node only when told to.
fn environment() -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).collect();
    env.push(("ELECTRON_RUN_AS_NODE".to_string(), "1".to_string()));
    env
}

fn held(data: &Path) -> Option<Arc<PluginLink>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner).as_ref().and_then(|all| all.get(data).cloned())
}

fn link(data: &Path) -> Option<Arc<PluginLink>> {
    if let Some(link) = held(data) {
        return Some(link);
    }
    // Made outside the lock: the setup starts a process.
    let setup = setup()?;
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).unwrap_or_default();
    let platform = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };
    // The app gives its own plugins no sandbox of the computer's; Node's permission model closes the files here as there.
    let os = OsSandbox { platform: platform.to_string(), tool: None, enabled: true, env: SandboxEnv { home, data_root: data.to_string_lossy().into_owned(), extra_forbidden: Vec::new() } };
    let log = Arc::new(|id: &str, level: &str, text: &str| eprintln!("[plugin:{id}] {level}: {text}"));
    let made = Arc::new(PluginLink::new(PluginProcesses::new(Limits::default(), log), setup, os, environment()));
    Some(HELD.lock().unwrap_or_else(PoisonError::into_inner).get_or_insert_with(HashMap::new).entry(data.to_path_buf()).or_insert(made).clone())
}

/// Ends every plugin of this data folder: the group went back to the app.
pub(super) fn stop_all(data: &Path) {
    end(data, "");
    if let Some(link) = held(data) {
        let _ = link.handle(r#"{"op":"stopAll"}"#);
    }
}

fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A folder directly in the data folder's `plugins`, where the plugins the owner installed are.
fn installed(data: &Path, dir: &str) -> bool {
    let Ok(plugins) = fs::canonicalize(data.join("plugins")) else { return false };
    fs::canonicalize(dir).is_ok_and(|d| d.is_dir() && d.parent() == Some(plugins.as_path()))
}

fn command(request: &Request<'_>, host: &dyn Host) -> Response {
    if FORWARDED.iter().any(|h| request.head.header(h).is_some()) {
        return Response::error(403, "only KesherAI on this computer");
    }
    let Some(data) = super::connectors_owner::folder(host) else { return Response::declined() };
    let bad = || Response::error(400, "not a plugin command");
    let Some(Json::Obj(mut body)) = std::str::from_utf8(&request.body).ok().and_then(Json::parse) else { return bad() };
    let text = |body: &[(String, Json)], key: &str| body.iter().find(|(k, _)| k == key).and_then(|(_, v)| v.as_str()).unwrap_or_default().to_string();
    // A name twice would be checked once and read again.
    if body.iter().enumerate().any(|(i, (k, _))| body[..i].iter().any(|(seen, _)| seen == k)) {
        return bad();
    }
    let op = text(&body, "op");
    let ends = matches!(op.as_str(), "cancel" | "stop" | "stopAll");
    if !ends && !super::connectors_owner::holds(&data) {
        return Response::declined();
    }
    if matches!(op.as_str(), "approve" | "start") && !installed(&data, &text(&body, "dir")) {
        return Response::error(400, "not an installed plugin's folder");
    }
    if op == "start" {
        let id = text(&body, "id");
        if !plain_id(&id) {
            return bad();
        }
        body.retain(|(k, _)| k != "dataDir");
        body.push(("dataDir".to_string(), Json::text(data.join("plugin-data").join(id).to_string_lossy())));
    }
    let id = text(&body, "id");
    match op.as_str() {
        "stop" => end(&data, &id),
        "stopAll" => end(&data, ""),
        _ => {}
    }
    let before = ends_of(&data, &id);
    let link = match if ends { held(&data) } else { link(&data) } {
        Some(link) => link,
        // Nothing runs here, so there is nothing to end.
        None if ends => return Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])),
        None => return Response::declined(),
    };
    // A call waits for the plugin; no lock is held meanwhile.
    let answer = link.handle(&Json::Obj(body).write());
    // The group may have gone back, or the app given up on this start, while it was on its way.
    if op == "start" && (ends_of(&data, &id) != before || !super::connectors_owner::holds(&data)) {
        let _ = link.handle(&Json::Obj(vec![("op".into(), Json::text("stop")), ("id".into(), Json::text(id))]).write());
        let why = Json::text("The plugin was stopped while it started.");
        return Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(false)), ("error".into(), why)]));
    }
    match answer {
        Ok(answer) => Json::parse(&answer).map_or_else(Response::declined, |a| Response::ok(&a)),
        Err(why) => Response::error(400, why),
    }
}
