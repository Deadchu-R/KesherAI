//! A run's undo (slice 3.7.3), `POST /store/run-undo/:chat/:run`, for packages/core/src/kesherd-undo.ts: the files are
//! put back and the record rewritten by [`Changes`], as `AgentSession.undoRun` and `undoRunHunk` do. The body is
//! `{"record", "paths", "force", "hunk"?}`: the SHA-1 of the record the session holds, and the full paths to put back
//! (all of the run's, or one), which the guard has checked. It is done only when the record on disk is that record; the
//! session adds the event and the note to the chat. 503 and 409 mean nothing was written; a failure after writing began
//! is a 200 with `error`.

use std::collections::HashSet;
use std::fs;

use crate::agent::api::{RunFiles, UndoStore};
use crate::agent::diff::undo_hunk;
use crate::agent::undo::{fingerprint, Changes};
use crate::api::{Host, Json, Request, Response};
use crate::json::Wire;

use super::run_records::{delete, in_order, record, write, Record};
use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/store/run-undo/:chat/:run", handle: |req, host| undo(req, host).unwrap_or_else(Response::declined) }];

/// One record as [`Changes`] reads and rewrites it.
struct OneRecord<'a> {
    record: &'a Record,
    kept: RunFiles,
}

impl UndoStore for OneRecord<'_> {
    fn save(&mut self, _: &str, files: &RunFiles) -> Result<(), String> {
        self.kept = files.clone();
        write(self.record, files.to_value().write().as_bytes()).map_err(|e| e.to_string())
    }
    fn load(&self, _: &str) -> Result<Option<RunFiles>, String> {
        Ok(Some(self.kept.clone()))
    }
    fn remove(&mut self, _: &str) -> Result<(), String> {
        self.kept.files.clear();
        delete(self.record).map_err(|e| e.to_string())
    }
}

/// What a request asks to put back.
struct Asked {
    record: String,
    paths: Vec<String>,
    force: bool,
    hunk: Option<usize>,
}

fn asked(body: &Json) -> Option<Asked> {
    let Some(Json::Arr(items)) = body.get("paths") else { return None };
    let paths: Vec<String> = items.iter().map(|p| p.as_str().map(str::to_string)).collect::<Option<_>>()?;
    let hunk = match body.get("hunk") {
        None => None,
        Some(n) => Some(n.as_f64().filter(|n| *n >= 0.0 && n.fract() == 0.0 && *n < 1e9)? as usize),
    };
    Some(Asked { record: body.get("record")?.as_str()?.to_string(), paths, force: body.get("force") == Some(&Json::Bool(true)), hunk })
}

/// The record on disk, only when it is the one the session holds and writing it again here gives its own text.
fn held(record: &Record, sha1: &str) -> Option<RunFiles> {
    let text = String::from_utf8(fs::read(&record.file).ok()?).ok()?;
    if fingerprint(Some(&text)) != sha1 {
        return None;
    }
    RunFiles::from_value(&Json::parse(&text)?).filter(|kept| kept.to_value().write() == text)
}

/// Puts the files back; `Err` before anything was written, the answer otherwise.
fn put_back(record: &Record, run: &str, asked: &Asked) -> Result<Json, String> {
    let left = || "left to the app".to_string();
    let kept = held(record, &asked.record).ok_or_else(left)?;
    let wanted: HashSet<&str> = asked.paths.iter().map(String::as_str).collect();
    let chosen = kept.files.iter().filter(|f| wanted.contains(f.path.as_str())).count();
    // Each path once, each of the record, and all of them or one (what the app asks).
    if wanted.len() != asked.paths.len() || chosen != wanted.len() || chosen == 0 || (chosen != kept.files.len() && chosen != 1) {
        return Err(left());
    }
    let only = (chosen != kept.files.len()).then(|| asked.paths[0].as_str());
    if asked.hunk.is_some() {
        let f = kept.files.iter().find(|f| asked.paths.len() == 1 && f.path == asked.paths[0]).ok_or_else(left)?;
        // What the change would refuse is refused before it, so the app says why.
        let now = fs::read(&f.path).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default();
        f.before.0.as_deref().and_then(|before| undo_hunk(before, &now, asked.hunk.unwrap_or_default())).ok_or_else(left)?;
    }
    let show = |path: &str| path.to_string();
    let mut store = OneRecord { record, kept };
    let mut changes = Changes::new(&mut store, &show);
    let done = match asked.hunk {
        Some(hunk) => changes.undo_run_hunk(run, &asked.paths[0], hunk),
        None => changes.undo_run(run, asked.force, only),
    };
    let mut answer = Vec::new();
    match done {
        Ok(done) => {
            answer.push(("conflicts".to_string(), Json::Arr(done.conflicts.iter().map(Json::text).collect())));
            // For one change: the file's fingerprint now; none when the file is as it was before the run.
            if let Some(f) = asked.hunk.and_then(|_| store.kept.files.iter().find(|f| f.path == asked.paths[0])) {
                answer.push(("after".to_string(), Json::text(&f.after)));
            }
        }
        Err(error) => answer.push(("error".to_string(), Json::text(&error))),
    }
    Ok(Json::Obj(answer))
}

fn undo(request: &Request<'_>, host: &dyn Host) -> Option<Response> {
    let record = record(request, host)?;
    let asked = asked(&request.json()?)?;
    let run = request.param("run")?;
    let mut answer = None;
    let done = in_order(request, &record, || put_back(&record, run, &asked).map(|a| answer = Some(a)))?;
    Some(match (done, answer) {
        (Ok(true), Some(answer)) => Response::ok(&answer),
        (Ok(false), _) => Response { status: 409, ..Response::declined() },
        _ => Response::declined(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::api::RunFile;
    use crate::json::Nullable;

    fn body(text: &str) -> Json {
        Json::parse(text).unwrap()
    }

    #[test]
    fn asked_refuses_an_empty_body() {
        assert!(asked(&body("{}")).is_none());
    }

    #[test]
    fn asked_refuses_missing_fields() {
        assert!(asked(&body(r#"{"paths":["a.txt"]}"#)).is_none());
        assert!(asked(&body(r#"{"record":"abc"}"#)).is_none());
        assert!(asked(&body(r#"{"record":"abc","paths":"a.txt"}"#)).is_none());
    }

    #[test]
    fn asked_reads_a_valid_body() {
        let got = asked(&body(r#"{"record":"abc","paths":["a.txt","b.txt"],"force":true}"#)).unwrap();
        assert_eq!(got.record, "abc");
        assert_eq!(got.paths, vec!["a.txt".to_string(), "b.txt".to_string()]);
        assert!(got.force);
        assert_eq!(got.hunk, None);
        let with_hunk = asked(&body(r#"{"record":"abc","paths":["a.txt"],"force":false,"hunk":2}"#)).unwrap();
        assert_eq!(with_hunk.hunk, Some(2));
        assert!(!with_hunk.force);
    }

    fn record_file(name: &str, text: &str) -> (Record, std::path::PathBuf) {
        let file = std::env::temp_dir().join(format!("kesherd-run-undo-{name}-{}", std::process::id()));
        fs::write(&file, text).unwrap();
        (Record { folder: file.parent().unwrap().to_path_buf(), file: file.clone() }, file)
    }

    #[test]
    fn held_returns_the_record_for_a_matching_sha1() {
        let kept = RunFiles {
            files: vec![RunFile { path: "a.txt".to_string(), before: Nullable(None), after: "new".to_string() }],
        };
        let text = kept.to_value().write();
        let (record, file) = record_file("held-match", &text);
        assert_eq!(held(&record, &fingerprint(Some(&text))), Some(kept));
        let _ = fs::remove_file(file);
    }

    #[test]
    fn held_refuses_a_non_matching_sha1() {
        let kept = RunFiles {
            files: vec![RunFile { path: "a.txt".to_string(), before: Nullable(None), after: "new".to_string() }],
        };
        let text = kept.to_value().write();
        let (record, file) = record_file("held-mismatch", &text);
        assert_eq!(held(&record, "0000000000000000000000000000000000000000"), None);
        let _ = fs::remove_file(file);
    }

    #[test]
    fn held_reads_an_empty_record() {
        let text = r#"{"files":[]}"#;
        let (record, file) = record_file("held-empty", text);
        assert_eq!(held(&record, &fingerprint(Some(text))), Some(RunFiles { files: vec![] }));
        let _ = fs::remove_file(file);
    }
}
