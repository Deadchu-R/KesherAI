//! The run records, `<data>/undo/<chat>/<run>.json` (slice 3.7.2), for packages/core/src/kesherd-undo.ts, which is
//! `fileUndoStore` (undo-store.ts) asked of kesherd. The body of a write is the app's own `JSON.stringify` text and is
//! written as it is; the newest 30 runs of a chat are kept. Each record has one lane (see [`ChatOwner`]), so a write
//! that arrives after a later one is refused. Every answer but 200 and 409 means nothing was written.

use std::fs;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::SystemTime;

use crate::agent::api::RunFiles;
use crate::api::{Host, Json, Request, Response};
use crate::json::Wire;
use crate::store::chats::{patiently, write_atomic};
use crate::store::owner::{ChatOwner, Order, SystemClock};

use super::{header_text, Route};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/run-record", handle: here },
    Route { method: "POST", pattern: "/store/run-record/:chat/:run", handle: save },
    Route { method: "DELETE", pattern: "/store/run-record/:chat/:run", handle: remove },
];

/// How many runs of a chat are kept.
const KEEP: usize = 30;

/// The lanes of the records.
pub(super) fn lanes() -> &'static ChatOwner<SystemClock> {
    static LANES: OnceLock<ChatOwner<SystemClock>> = OnceLock::new();
    LANES.get_or_init(|| ChatOwner::new(SystemClock))
}

/// One record a request names.
pub(super) struct Record {
    /// The chat's folder of records.
    pub folder: PathBuf,
    /// The record's file.
    pub file: PathBuf,
}

/// The record of the `:chat` and `:run` of a request; `None` for no data folder or a name the app does not make.
pub(super) fn record(request: &Request<'_>, host: &dyn Host) -> Option<Record> {
    let data = host.data_dir().filter(|d| d.is_dir())?;
    let (chat, run) = (request.param("chat")?, request.param("run")?);
    let chat_ok = !chat.is_empty() && chat.len() <= 200 && chat.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let run_ok = (1..=40).contains(&run.len()) && run.bytes().all(|b| matches!(b, b'a'..=b'f' | b'0'..=b'9' | b'-'));
    let folder = data.join("undo").join(chat);
    (chat_ok && run_ok).then(|| Record { file: folder.join(format!("{run}.json")), folder })
}

/// Runs a change of a record in its lane: `Ok(false)` when a later command of it was already done.
pub(super) fn in_order(request: &Request<'_>, record: &Record, job: impl FnOnce() -> Result<(), String>) -> Option<Result<bool, String>> {
    let writer = header_text(request.head, "x-kesher-writer").unwrap_or_default();
    let seq = header_text(request.head, "x-kesher-seq")?.parse().ok()?;
    Some(lanes().in_order(&record.file.to_string_lossy(), Order { writer: &writer, seq }, job))
}

/// Writes a record, then drops the chat's oldest beyond [`KEEP`].
pub(super) fn write(record: &Record, bytes: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(&record.folder)?;
    write_atomic(&record.file, bytes)?;
    // As in the app: a prune that fails leaves old runs, and the record is written.
    let mut all: Vec<(SystemTime, PathBuf)> = fs::read_dir(&record.folder)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().ends_with(".json"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    all.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
    for (_, old) in all.into_iter().skip(KEEP) {
        let _ = fs::remove_file(old);
    }
    Ok(())
}

/// Removes a record; one that is not there is removed.
pub(super) fn delete(record: &Record) -> std::io::Result<()> {
    match patiently(|| fs::remove_file(&record.file)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

fn ok() -> Response {
    Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))]))
}

fn here(_: &Request<'_>, host: &dyn Host) -> Response {
    if host.data_dir().is_some_and(|d| d.is_dir()) { ok() } else { Response::declined() }
}

fn answer(done: Option<Result<bool, String>>) -> Response {
    match done {
        Some(Ok(true)) => ok(),
        Some(Ok(false)) => Response { status: 409, ..Response::declined() },
        _ => Response::declined(),
    }
}

fn save(request: &Request<'_>, host: &dyn Host) -> Response {
    let text = std::str::from_utf8(&request.body).ok().filter(|t| Json::parse(t).is_some_and(|v| RunFiles::from_value(&v).is_some()));
    let (Some(record), Some(text)) = (record(request, host), text) else { return Response::declined() };
    answer(in_order(request, &record, || write(&record, text.as_bytes()).map_err(|e| e.to_string())))
}

fn remove(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some(record) = record(request, host) else { return Response::declined() };
    answer(in_order(request, &record, || delete(&record).map_err(|e| e.to_string())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_newest_thirty_stay_and_a_late_command_is_refused() {
        let folder = std::env::temp_dir().join(format!("kesherd-records-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        let at = |n: usize| Record { folder: folder.clone(), file: folder.join(format!("{n:08}.json")) };
        for n in 0..32 {
            write(&at(n), b"{\"files\":[]}").unwrap();
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert_eq!(fs::read_dir(&folder).unwrap().count(), KEEP);
        assert!(!at(0).file.exists() && !at(1).file.exists() && at(31).file.exists());
        let order = |seq| Order { writer: "a", seq };
        let id = at(31).file.to_string_lossy().into_owned();
        assert_eq!(lanes().in_order(&id, order(2), || delete(&at(31)).map_err(|e| e.to_string())), Ok(true));
        assert_eq!(lanes().in_order(&id, order(1), || write(&at(31), b"{}").map_err(|e| e.to_string())), Ok(false));
        assert!(!at(31).file.exists());
        fs::remove_dir_all(&folder).unwrap();
    }
}
