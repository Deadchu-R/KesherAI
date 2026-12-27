//! `GET /v1/runs?run=&wait=`: where a run stands, waiting up to `wait` seconds for its end ([`crate::runs`]).

use std::time::Duration;

use crate::json::Value;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::runs::{State, RUNS};

pub(super) static ENDPOINT: Endpoint = Endpoint::get("/v1/runs", accept);

/// The longest wait of one request, which holds one of the server's connections.
const MAX_WAIT: u64 = 10;

fn accept(req: &Request) -> Reply {
    let Some(id) = req.query_value("run").and_then(|v| v.parse::<u64>().ok()) else {
        return error_json(400, "run is the run's number");
    };
    let wait = req.query_value("wait").and_then(|v| v.parse::<u64>().ok()).unwrap_or(0).min(MAX_WAIT);
    Reply::work(move |_| {
        let Some(run) = RUNS.follow(id, Duration::from_secs(wait)) else { return (404, error_body("no such run")) };
        let result = match &run.state {
            State::Done(result) => Some((**result).clone()),
            _ => None,
        };
        // `models` is the model-scan's result; the other kinds name theirs.
        let (models, other) = match run.kind {
            "disk-index" => (None, result.map(|r| ("index", r))),
            "big-folders" => (None, result.map(|r| ("scan", r))),
            "dupes" => (None, result.map(|r| ("dupes", r))),
            "storage-walk" => (None, result.map(|r| ("walk", r))),
            "drive-walk" => (None, result.map(|r| ("drives", r))),
            "download" => (None, result.map(|r| ("file", r))),
            "whisper" | "voice-say" | "system-voice" | "voice-install" | "chat-train" => (None, result.map(|r| ("voice", r))),
            "calibrate-bench" => (None, result.map(|r| ("bench", r))),
            "media-prep" => (None, result.map(|r| ("prep", r))),
            "media-export" => (None, result.map(|r| ("export", r))),
            "encoder-test" => (None, result.map(|r| ("encoders", r))),
            "encoder-bench" => (None, result.map(|r| ("timing", r))),
            "models-delete" | "models-move" | "clean-spots" => (None, result.map(|r| ("files", r))),
            "part-seg" => (None, result.map(|r| ("split", r))),
            "godot-script" | "unreal-headless" | "game-build" => (None, result.map(|r| ("engine", r))),
            _ => (result, None),
        };
        let mut answer = vec![
            ("run".into(), Value::number(run.id as f64)),
            ("kind".into(), Value::text(run.kind)),
            ("state".into(), Value::text(run.state.as_str())),
            ("folders".into(), Value::number(run.progress.folders as f64)),
            ("bytes".into(), Value::number(run.progress.bytes as f64)),
            ("models".into(), models.unwrap_or_else(|| Value::Arr(Vec::new()))),
        ];
        answer.extend(other.map(|(key, value)| (key.into(), value)));
        if !run.progress.step.is_empty() {
            answer.push(("step".into(), Value::text(run.progress.step)));
        }
        (200, Value::Obj(answer).write())
    })
}
