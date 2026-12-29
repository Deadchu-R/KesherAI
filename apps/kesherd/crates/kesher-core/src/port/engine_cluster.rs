//! MD-06 (docs/RUST_SPLIT.md, K63): the cluster routes of `packages/core/src/routes/engine.ts` (`/api/cluster/status`
//! and `/api/cluster/rpc*`), answered from what a [`ClusterHost`] holds: what they check, in which order, and their
//! answers. Change both sides together; the tests hold this to the `cluster` group of `llama-routes.jsonl`. The planner
//! is `src/engine_cluster/plan.rs`. No route here takes a path.
//!
//! **Unwired**: `ROUTES` is empty, no guard rule lists `/api/cluster`, and nothing implements [`ClusterHost`] outside
//! the tests. The paired devices, their tokens, the sharing switch and the gate's session token are the app's today.
//! The model router's routes (K72) are MD-05's.

// Nothing outside the tests calls this until the routes are switched on.
#![cfg_attr(not(test), allow(dead_code))]

#[path = "../engine_cluster/plan.rs"]
mod plan;

use std::path::{Path, PathBuf};

use super::engine_llama::{Call, Reply};
use super::Route;
use crate::cluster_nodes::{build_cluster_nodes, ClusterNode, LinkProbes, Ping};
use crate::json::Value;

pub(super) static ROUTES: &[Route] = &[];

const GB: f64 = 1024.0 * 1024.0 * 1024.0;

/// What the cluster routes ask of the program around them.
pub(crate) trait ClusterHost {
    /// The settings (`config.json`): `devices.share`, `engines.llamaVersion`.
    fn config(&self) -> Value;
    /// `engine.status().binaryPath`.
    fn engine_binary(&self) -> Option<String>;
    fn file_exists(&self, path: &Path) -> bool;
    /// `detectHardwareCached().gpus` (`vramFree`, bytes).
    fn gpus(&self) -> Vec<Value>;
    /// Free memory, bytes.
    fn free_memory(&self) -> f64;
    /// `devices.status().devices`.
    fn devices(&self) -> Vec<Value>;
    /// A ping of a paired computer's own health address with its token; `None` when it is not paired.
    fn ping(&self, id: &str) -> Option<Ping>;
    fn link_probes(&self) -> &LinkProbes;
    fn game_active(&self) -> bool;
    /// The conversation's saved `runOn`.
    fn run_on(&self, conversation: &str) -> Option<String>;

    /// `rpcHost.status()`: never the token.
    fn rpc_status(&self) -> Value;
    /// Stops a running helper, starts `program` behind its gate and answers `host`, `port`, `token`, `build`.
    fn rpc_start(&self, program: &Path, build: &str, allow_ips: Option<&[String]>) -> Result<Value, String>;
    fn rpc_stop(&self);
}

/// Answers one request; `None` leaves it to the app.
pub(crate) fn answer(host: &dyn ClusterHost, call: &Call) -> Option<Reply> {
    Some(match (call.method.as_str(), call.path.as_str()) {
        ("GET", "/api/cluster/status") => (200, status(host, call)),
        ("GET", "/api/cluster/rpc") => (200, host.rpc_status()),
        ("POST", "/api/cluster/rpc/start") => start(host, call),
        ("POST", "/api/cluster/rpc/stop") => {
            host.rpc_stop();
            (200, host.rpc_status())
        }
        _ => return None,
    })
}

fn truthy(value: Option<&Value>) -> bool {
    match value {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Str(s)) => !s.is_empty(),
        Some(v @ Value::Num(_)) => v.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

fn status(host: &dyn ClusterHost, call: &Call) -> Value {
    let model_gb = call.query("modelGb").and_then(|t| if t.trim().is_empty() { Some(0.0) } else { t.trim().parse::<f64>().ok() });
    let model_gb = model_gb.filter(|g| g.is_finite()).map_or(0.0, |g| g.clamp(0.0, 2000.0));
    let views = host.devices();
    let own = views.iter().find(|v| truthy(v.get("me"))).and_then(|v| v.get("profile"));
    let own = ClusterNode {
        id: "this".into(),
        name: None,
        online: true,
        free_vram_gb: host.gpus().iter().filter_map(|g| g.get("vramFree").and_then(Value::as_f64)).fold(0.0, |most, free| f64::max(most, free / GB)),
        free_ram_gb: host.free_memory() / GB,
        light: truthy(own.and_then(|p| p.get("battery"))),
        busy: host.game_active(),
        link: "self".into(),
        rtt_ms: None,
    };
    let nodes = build_cluster_nodes(own, &views, |id| host.ping(id), host.link_probes());
    // The chat's own choice, or one to try without saving it (`runOn`).
    let saved = call.query("conversation").filter(|c| !c.is_empty()).and_then(|c| host.run_on(c));
    let pick = call.query("runOn").map(str::to_string).or(saved);
    let job = plan::ClusterJob { model_gb, heavy: call.query("heavy") == Some("1") };
    plan::cluster_status(&nodes, &job, pick.as_deref().and_then(plan::clean_run_choice))
}

/// `b` and one to seven digits.
fn build_tag(tag: &str) -> bool {
    tag.strip_prefix('b').is_some_and(|d| (1..=7).contains(&d.len()) && d.bytes().all(|c| c.is_ascii_digit()))
}

/// `rpcServerPath`: the `rpc-server` beside `llama-server`, whichever separator the path uses.
fn rpc_server_path(server: &str) -> PathBuf {
    let windows = server.starts_with("\\\\") || (server.get(1..2) == Some(":") && matches!(server.as_bytes().get(2), Some(b'\\' | b'/')));
    let exe = if server.to_ascii_lowercase().ends_with(".exe") { ".exe" } else { "" };
    if windows {
        let folder = &server[..server.rfind(['\\', '/']).map_or(0, |at| at + 1)];
        return PathBuf::from(format!("{folder}rpc-server{exe}"));
    }
    Path::new(server).with_file_name(format!("rpc-server{exe}"))
}

fn refuse(status: u16, why: &str) -> Reply {
    (status, Value::Obj(vec![("error".to_string(), Value::text(why))]))
}

fn start(host: &dyn ClusterHost, call: &Call) -> Reply {
    let config = host.config();
    if !truthy(config.get("devices").and_then(|d| d.get("share"))) {
        return refuse(403, "sharing-off");
    }
    let Some(binary) = host.engine_binary().filter(|b| !b.is_empty()) else { return refuse(409, "no-engine") };
    let peer: Option<String> = call.field("peerBuild").and_then(Value::as_str).map(|p| p.chars().take(16).collect());
    let allow: Option<Vec<String>> = match call.field("allowIps") {
        Some(Value::Arr(items)) if items.len() <= 16 => items.iter().map(|x| x.as_str().filter(|s| s.chars().count() <= 45).map(str::to_string)).collect(),
        _ => None,
    };
    // `engineParity`: split inference breaks on mixed builds.
    let local = config.get("engines").and_then(|e| e.get("llamaVersion")).and_then(Value::as_str).unwrap_or("");
    let peer = peer.as_deref().unwrap_or(local);
    if !build_tag(local) || !build_tag(peer) {
        return refuse(409, "unknown-build");
    }
    if local != peer {
        return refuse(409, "build-mismatch");
    }
    let program = rpc_server_path(&binary);
    if !host.file_exists(&program) {
        return refuse(409, "rpc-server-missing");
    }
    match host.rpc_start(&program, local, allow.as_deref()) {
        Ok(started) => (200, started),
        Err(why) => refuse(500, &why),
    }
}

#[cfg(test)]
#[path = "../engine_cluster/replay.rs"]
mod replay;
