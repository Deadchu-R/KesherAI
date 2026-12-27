//! `POST /v1/runs`: starts a run of one of the fixed kinds ([`crate::runs`]).

use std::path::Path;

use crate::big_folders;
use crate::calibrate_bench;
use crate::clean_spots;
use crate::disk_index;
use crate::drive_walk;
use crate::download::{self, Curl};
use crate::dupes;
use crate::games_api::Games;
use crate::json::Value;
use crate::{media_export, media_prep};
use crate::model_files;
use crate::model_scan::{parse_folders, scan};
use crate::part_seg;
use crate::protocol::{error_body, Request};
use crate::routing::{error_json, Endpoint, Reply};
use crate::runs::RUNS;
use crate::storage_walk;
use crate::train_runs;
use crate::voice_runs;

pub(super) static ENDPOINT: Endpoint = Endpoint::post("/v1/runs", accept);

/// The largest request body.
const MAX_BODY: usize = 256 * 1024;

fn accept(req: &Request) -> Reply {
    match req.header("content-length").and_then(|l| l.parse::<usize>().ok()) {
        Some(length) if length <= MAX_BODY => Reply::body(length, |body, status| start(body, status.app.as_deref(), status.games.as_deref())),
        _ => error_json(400, "a Content-Length of at most 256 KiB is required"),
    }
}

fn start(body: &[u8], app: Option<&Path>, games: Option<&dyn Games>) -> (u16, String) {
    let Some(body) = std::str::from_utf8(body).ok().and_then(Value::parse) else {
        return (400, error_body("the body is JSON"));
    };
    // The list of kinds: a new one is a new arm here.
    let run = match body.get("kind").and_then(Value::as_str) {
        Some("model-scan") => match parse_folders(&body) {
            Ok(folders) => RUNS.start("model-scan", move |control| scan(&folders, control)),
            Err(message) => return (400, error_body(message)),
        },
        Some("disk-index") => match disk_index::parse_root(&body) {
            Ok(root) => RUNS.start("disk-index", move |control| disk_index::scan(&root, disk_index::LIMITS, control)),
            Err(message) => return (400, error_body(message)),
        },
        Some("big-folders") => match big_folders::parse(&body) {
            Ok((roots, max_ms)) => RUNS.start("big-folders", move |control| big_folders::scan(&roots, max_ms, big_folders::MAX_ENTRIES, control)),
            Err(message) => return (400, error_body(message)),
        },
        Some("dupes") => match dupes::parse(&body) {
            Ok(folders) => RUNS.start("dupes", move |control| dupes::scan(&folders, dupes::LIMITS, control)),
            Err(message) => return (400, error_body(message)),
        },
        Some("storage-walk") => match storage_walk::parse(&body) {
            Ok(folders) => RUNS.start("storage-walk", move |control| storage_walk::scan(&folders, storage_walk::LIMITS, control)),
            Err(message) => return (400, error_body(message)),
        },
        Some("drive-walk") => match drive_walk::parse(&body) {
            Ok(request) => RUNS.start("drive-walk", move |control| drive_walk::scan(&request, drive_walk::LIMITS, control)),
            Err(message) => return (400, error_body(message)),
        },
        // FFmpeg, found and called by kesherd itself (docs/KESHERD.md, "The media prep run").
        Some("media-prep") => match media_prep::parse(&body, app) {
            Ok(job) => match media_prep::take_place() {
                Some(place) => RUNS.start("media-prep", move |control| media_prep::run(&job, place, control)),
                None => return (429, error_body("a media prep is at work")),
            },
            Err(message) => return (400, error_body(message)),
        },
        // The export render, the card encoders' test and one encoder's speed (docs/KESHERD.md, "The media export run").
        Some("media-export") => match media_export::parse_export(&body, app) {
            Ok(job) => match media_prep::take_place() {
                Some(place) => RUNS.start("media-export", move |control| media_export::run_export(&job, place, control)),
                None => return (429, error_body("a media job is at work")),
            },
            Err(message) => return (400, error_body(message)),
        },
        Some("encoder-test") => match media_export::parse_test(app) {
            Ok(job) => match media_prep::take_place() {
                Some(place) => RUNS.start("encoder-test", move |control| media_export::run_test(&job, place, control)),
                None => return (429, error_body("a media job is at work")),
            },
            Err(message) => return (400, error_body(message)),
        },
        Some("encoder-bench") => match media_export::parse_bench(&body, app) {
            Ok(job) => match media_prep::take_place() {
                Some(place) => RUNS.start("encoder-bench", move |control| media_export::run_bench(&job, place, control)),
                None => return (429, error_body("a media job is at work")),
            },
            Err(message) => return (400, error_body(message)),
        },
        // The system's curl (docs/KESHERD.md, "The download run").
        Some("download") => match (download::parse(&body, app), Curl::system()) {
            (Ok(job), Some(curl)) => RUNS.start("download", move |control| download::run(&job, &curl, control)),
            (Err(message), _) => return (400, error_body(message)),
            (_, None) => return (503, error_body("this system has no curl")),
        },
        Some("calibrate-bench") => match calibrate_bench::parse(&body, app) {
            Ok(job) => match calibrate_bench::claim() {
                Some(turn) => RUNS.start("calibrate-bench", move |control| {
                    let _turn = turn;
                    calibrate_bench::measure(&job, control)
                }),
                None => return (429, error_body("a measurement is already at work")),
            },
            Err(message) => return (400, error_body(message)),
        },
        // The app's delete and move of model files, after the user confirmed (docs/KESHERD.md, "Model files").
        Some("models-delete") => match model_files::parse_delete(&body, app) {
            Ok(job) => RUNS.start("models-delete", move |_| model_files::delete(&job)),
            Err(message) => return (400, error_body(message)),
        },
        Some("models-move") => match model_files::parse_move(&body, app) {
            Ok(job) => RUNS.start("models-move", move |control| model_files::run_move(&job, control)),
            Err(message) => return (400, error_body(message)),
        },
        // PC Health's cleaner, after the app's own checks (docs/KESHERD.md, "The cleaner's delete").
        Some("clean-spots") => match clean_spots::parse(&body) {
            Ok(job) => RUNS.start("clean-spots", move |control| clean_spots::run(&job, control)),
            Err(message) => return (400, error_body(message)),
        },
        // An engine's editor with no window, found and called by kesherd itself (docs/KESHERD.md, "Game engines").
        Some(kind @ ("godot-script" | "unreal-headless")) => {
            let Some(app) = app.map(Path::to_path_buf) else { return (400, error_body("this kesherd has no app data folder")) };
            let kind = if kind == "godot-script" { "godot-script" } else { "unreal-headless" };
            let Some(games) = games else { return (503, error_body("this kesherd has no game tools")) };
            match games.engine_run(kind, &body, app) {
                Ok(work) => RUNS.start(kind, move |control| Some(work(&|| control.cancelled()))),
                Err(message) => return (400, error_body(message)),
            }
        }
        // A game build: Unity's CLI or Godot's web export (docs/KESHERD.md, "Game builds").
        Some("game-build") => {
            let Some(app) = app.map(Path::to_path_buf) else { return (400, error_body("this kesherd has no app data folder")) };
            let Some(games) = games else { return (503, error_body("this kesherd has no game tools")) };
            let work = match games.game_build(&body, app) {
                Ok(Some(work)) => work,
                Ok(None) => return (409, error_body("this build is already running")),
                Err(message) => return (400, error_body(message)),
            };
            RUNS.start("game-build", move |control| Some(work(&|| control.cancelled())))
        }
        // The chat model's training program, by name only (docs/KESHERD.md, "The voice runs", K101).
        Some("chat-train") => match train_runs::parse(&body, app) {
            Ok(job) => RUNS.start("chat-train", move |control| job.run(control)),
            Err((status, message)) => return (status, error_body(message)),
        },
        // The parts engine's split of one mesh the app has saved (docs/KESHERD.md, "The part split run", K75).
        Some("part-seg") => match part_seg::parse(&body, app) {
            Ok(job) => RUNS.start("part-seg", move |control| job.run(control)),
            Err((status, message)) => return (status, error_body(message)),
        },
        // The voice programs and the voice engine's setup (docs/KESHERD.md, "The voice runs").
        Some(named) => {
            let Some(kind) = ["whisper", "voice-say", "system-voice", "voice-install"].into_iter().find(|k| *k == named) else {
                return (400, error_body("no such kind of run"));
            };
            match voice_runs::parse(kind, &body, app) {
                Ok(job) => RUNS.start(kind, move |control| job.run(control)),
                Err((status, message)) => return (status, error_body(message)),
            }
        }
        None => return (400, error_body("no such kind of run")),
    };
    match run {
        Some(id) => (200, Value::Obj(vec![("run".into(), Value::number(id as f64))]).write()),
        None => (429, error_body("too many runs are at work")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_refused() {
        for bad in ["", "[]", "{}", r#"{"kind":"run","program":"sh"}"#, r#"{"kind":"disk-index"}"#, r#"{"kind":"disk-index","root":"."}"#, r#"{"kind":"model-scan","folders":["/"]}"#, r#"{"kind":"big-folders","roots":[]}"#, r#"{"kind":"dupes","folders":["x"]}"#, r#"{"kind":"storage-walk","folders":[]}"#, r#"{"kind":"drive-walk","drives":[],"kesherDirs":[]}"#, r#"{"kind":"media-prep","source":"/etc/hostname"}"#, r#"{"kind":"download","url":"https://huggingface.co/a/resolve/m","root":"models","path":"m"}"#] {
            assert_eq!(start(bad.as_bytes(), None, None).0, 400, "{bad}");
        }
    }
}
