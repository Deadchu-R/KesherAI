//! Plays the `cluster` group of `llama-routes.jsonl` (MD2.1) against the routes, with a host holding the fixture's
//! made-up computers (`tools/identity/fixtures/llama-routes.ts`).

use std::cell::{Cell, RefCell};

use std::path::PathBuf;

use super::program::rpc_server_path;
use super::*;

const RECORDING: &str = include_str!("../../tests/fixtures/llama-routes.jsonl");

fn parse(text: &str) -> Value {
    Value::parse(text).unwrap_or_else(|| panic!("not JSON: {text}"))
}

struct Fake {
    share: Cell<bool>,
    binary: RefCell<Option<String>>,
    /// Programs that are there.
    programs: RefCell<Vec<PathBuf>>,
    calls: RefCell<Vec<String>>,
    running: Cell<bool>,
    probes: LinkProbes,
}

impl Fake {
    fn new() -> Self {
        Fake { share: Cell::new(true), binary: RefCell::new(Some("/made-up/llama/llama-server".into())), programs: RefCell::default(), calls: RefCell::default(), running: Cell::new(false), probes: LinkProbes::new(|| 0.0, 60_000.0) }
    }
}

impl ClusterHost for Fake {
    fn config(&self) -> Value {
        parse(&format!(r#"{{"devices":{{"share":{}}},"engines":{{"llamaVersion":"b1000"}}}}"#, self.share.get()))
    }
    fn engine_binary(&self) -> Option<String> {
        self.binary.borrow().clone()
    }
    fn file_exists(&self, path: &Path) -> bool {
        self.programs.borrow().iter().any(|p| p == path)
    }
    fn gpus(&self) -> Vec<Value> {
        // The fixture's `nvidia-smi`: 20000 and 11000 MiB free.
        vec![parse(r#"{"vramFree":20971520000}"#), parse(r#"{"vramFree":11534336000}"#)]
    }
    fn free_memory(&self) -> f64 {
        48.0 * GB
    }
    fn devices(&self) -> Vec<Value> {
        vec![parse(r#"{"id":"me","me":true,"name":"Example PC","online":true,"profile":{"battery":true}}"#), parse(r#"{"id":"peer","name":"Example laptop","online":false}"#)]
    }
    fn ping(&self, _id: &str) -> Option<Ping> {
        None
    }
    fn link_probes(&self) -> &LinkProbes {
        &self.probes
    }
    fn game_active(&self) -> bool {
        false
    }
    fn run_on(&self, conversation: &str) -> Option<String> {
        (conversation == "c1").then(|| "this".to_string())
    }
    fn rpc_status(&self) -> Value {
        parse(&format!(r#"{{"running":{}}}"#, self.running.get()))
    }
    fn rpc_start(&self, program: &Path, build: &str, allow_ips: Option<&[String]>) -> Result<Value, String> {
        self.calls.borrow_mut().push(format!("start {} {build} {allow_ips:?}", program.display()));
        self.running.set(true);
        Ok(parse(r#"{"host":"127.0.0.1","port":50052,"token":"made-up","build":"b1000"}"#))
    }
    fn rpc_stop(&self) {
        self.running.set(false);
    }
}

fn call(method: &str, url: &str, body: Value) -> Call {
    let (path, query) = url.split_once('?').unwrap_or((url, ""));
    let query = query.split('&').filter_map(|pair| pair.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect();
    Call { method: method.into(), path: path.into(), query, body, local: true }
}

#[test]
fn the_cluster_routes_answer_as_recorded() {
    let line = RECORDING.lines().map(parse).find(|l| l.get("part").and_then(Value::as_str) == Some("cluster")).expect("no cluster group");
    let Some(Value::Arr(cases)) = line.get("cases") else { panic!("no cases") };
    let host = Fake::new();
    let mut played = 0;
    for case in cases {
        let text = |key: &str| case.get(key).and_then(Value::as_str).unwrap_or_default();
        let why = text("why");
        // The fixture's own changes to the computer between the questions.
        host.share.set(why != "no helping without sharing");
        *host.binary.borrow_mut() = (why != "no helping without the engine").then(|| "/made-up/llama/llama-server".to_string());
        let body = case.get("body").cloned().unwrap_or(Value::Null);
        let (status, got) = answer(&host, &call(text("method"), text("url"), body)).unwrap_or_else(|| panic!("{why}: not answered"));
        assert_eq!(f64::from(status), case.get("status").and_then(Value::as_f64).unwrap(), "{why}");
        assert_eq!(got.write(), case.get("answer").unwrap().write(), "{why}");
        played += 1;
    }
    assert_eq!(played, 8);
    assert!(host.calls.borrow().is_empty(), "nothing was started");
}

#[test]
fn the_helper_starts_only_when_every_check_passes() {
    let host = Fake::new();
    let start = |body: &str| answer(&host, &call("POST", "/api/cluster/rpc/start", parse(body))).unwrap();
    host.programs.borrow_mut().push(PathBuf::from("/made-up/llama/rpc-server"));
    host.share.set(false);
    assert_eq!(start("{}").0, 403);
    host.share.set(true);
    assert_eq!(start(r#"{"peerBuild":""}"#).1.write(), r#"{"error":"unknown-build"}"#);
    assert!(host.calls.borrow().is_empty());
    assert_eq!(start(r#"{"allowIps":["192.168.7.20"]}"#).0, 200);
    // A list that is too long or holds other things is not used, as in the app.
    assert_eq!(start(r#"{"allowIps":[1]}"#).0, 200);
    assert_eq!(*host.calls.borrow(), [r#"start /made-up/llama/rpc-server b1000 Some(["192.168.7.20"])"#, "start /made-up/llama/rpc-server b1000 None"]);
    assert_eq!(answer(&host, &call("POST", "/api/cluster/rpc/stop", Value::Null)).unwrap().1.write(), r#"{"running":false}"#);
    assert!(answer(&host, &call("GET", "/api/model-router/router", Value::Null)).is_none());
}

#[test]
fn rpc_server_is_beside_the_engine_whatever_the_separator() {
    assert_eq!(rpc_server_path("C:\\made-up\\llama-server.exe"), PathBuf::from("C:\\made-up\\rpc-server.exe"));
    assert_eq!(rpc_server_path("/made-up/llama-server"), PathBuf::from("/made-up/rpc-server"));
}

#[test]
fn a_model_that_fits_nowhere_alone_splits_over_a_cable_only() {
    let node = |id: &str, gb: f64, link: &str| ClusterNode { id: id.into(), name: None, online: true, free_vram_gb: gb, free_ram_gb: 0.0, light: false, busy: false, link: link.into(), rtt_ms: Some(1.0) };
    let job = plan::ClusterJob { model_gb: 30.0, heavy: true };
    assert_eq!(plan::plan_placement(&[node("this", 16.0, "self"), node("b", 16.0, "wired")], &job), plan::Placement::Split(vec!["b".into(), "this".into()]));
    assert_eq!(plan::plan_placement(&[node("this", 16.0, "self"), node("b", 16.0, "wifi")], &job), plan::Placement::None("split-needs-wired-link"));
    assert_eq!(plan::plan_placement(&[node("this", 8.0, "self"), node("b", 32.0, "wifi")], &job), plan::Placement::Single("b".into(), "only-fit"));
}
