//! A run's changes (slice 3.7, docs/KESHERD.md): `GET /api/conversations/:id/runs/:run/diff`, as `runDiff` of
//! packages/agent/src/session.ts answers it from the run's record ([`FileUndoStore`]) and the files now. The app has
//! checked that the chat is there, and names its folder in `x-kesher-folder`. Change both sides together. Anything the
//! session could answer otherwise (no record on disk, a file outside the allowed folders) is declined.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use crate::agent::api::UndoStore;
use crate::agent::undo::Changes;
use crate::api::{Host, Json, Request, Response};
use crate::guard;
use crate::store::undo_files::{is_run, FileUndoStore};

use super::{header_path, Route};

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/conversations/:id/runs/:run/diff",
    handle: |req, host| diff(req, host).unwrap_or_else(Response::declined),
}];

/// The largest file of a run that is read here.
const MAX_FILE: u64 = 16 * 1024 * 1024;

/// A run of one chat, with each of its files checked and named as the chat shows it.
struct Run {
    id: String,
    store: FileUndoStore,
    names: HashMap<String, String>,
}

/// `None` when the app must do the work.
fn run(req: &Request<'_>, host: &dyn Host, workspace: Option<&Path>) -> Option<Run> {
    let data = host.data_dir()?;
    let id = req.param("run").filter(|run| is_run(run))?.to_string();
    let store = FileUndoStore::new(data, req.param("id")?)?;
    let files = store.load(&id).ok().flatten()?;
    let mut names = HashMap::new();
    for file in &files.files {
        let path = Path::new(&file.path);
        if !path.is_absolute() || !guard::readable(Some(data), path) || !plain_file(path) {
            return None;
        }
        names.insert(file.path.clone(), shown(workspace, &file.path)?);
    }
    Some(Run { id, store, names })
}

/// A file that can be read whole, or nothing there.
pub(super) fn plain_file(path: &Path) -> bool {
    match fs::metadata(path) {
        Ok(meta) => meta.is_file() && meta.len() <= MAX_FILE,
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
    }
}

/// `displayPath` of packages/agent/src/workspace.ts; `None` where Windows would compare the letters' case.
pub(super) fn shown(workspace: Option<&Path>, file: &str) -> Option<String> {
    let Some(root) = workspace else { return Some(file.to_string()) };
    let path = Path::new(file);
    let real = || fs::canonicalize(root).ok().map(|r| PathBuf::from(r.to_string_lossy().trim_start_matches(r"\\?\")));
    let under = path.strip_prefix(root).map(Path::to_path_buf).ok().or_else(|| path.strip_prefix(real()?).map(Path::to_path_buf).ok());
    let Some(rel) = under else {
        let small = |s: &str| s.to_lowercase().replace('\\', "/");
        let near = cfg!(windows) && small(file).starts_with(&small(&root.to_string_lossy()));
        return (!near).then(|| file.to_string());
    };
    let parts: Vec<_> = rel.components().map(|c| c.as_os_str().to_string_lossy()).collect();
    let rel = parts.join("/");
    Some(match rel.as_str() {
        "" => ".".to_string(),
        r if r.starts_with("..") => file.to_string(),
        _ => rel,
    })
}

/// Whether a diff was cut inside a surrogate pair: the app keeps the half, which cannot be written here, so the kept
/// text is one unit short of the room that was left.
fn cut_in_pair(files: &[Json]) -> bool {
    let units = |s: &str| s.encode_utf16().count();
    let mut room = 400_000usize;
    files.iter().any(|file| {
        let Json::Obj(members) = file else { return false };
        let Some(diff) = members.iter().find(|(name, _)| name == "diff").and_then(|(_, v)| v.as_str()) else { return false };
        let split = diff.strip_suffix("\n… (cut: the diff is too long to show here)").is_some_and(|kept| units(kept) + 1 == room);
        room = room.saturating_sub(units(diff));
        split
    })
}

/// An answer, unless it holds U+FFFD, which may stand for half a surrogate pair.
fn answer(members: Vec<(&str, Json)>) -> Option<Response> {
    let response = Response::ok(&Json::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect()));
    (!response.body.contains('\u{fffd}')).then_some(response)
}

fn diff(req: &Request<'_>, host: &dyn Host) -> Option<Response> {
    // A folder that is gone still names the files, as in the app.
    let workspace = header_path(req.head, "x-kesher-folder");
    let mut run = run(req, host, workspace.as_deref())?;
    let names = std::mem::take(&mut run.names);
    let show = |path: &str| names.get(path).cloned().unwrap_or_else(|| path.to_string());
    let files = Changes::new(&mut run.store, &show).run_diff(&run.id).ok()?;
    if cut_in_pair(&files) {
        return None;
    }
    answer(vec![("files", Json::Arr(files))])
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A file whose `diff` is `kept` plus the cut marker.
    fn cut_file(kept: &str) -> Json {
        Json::Obj(vec![("diff".to_string(), Json::text(format!("{kept}\n… (cut: the diff is too long to show here)")))])
    }

    #[test]
    fn cut_in_pair_empty_list() {
        assert!(!cut_in_pair(&[]));
    }

    #[test]
    fn cut_in_pair_short_diff_without_marker() {
        let files = vec![Json::Obj(vec![("diff".to_string(), Json::text("a short diff"))])];
        assert!(!cut_in_pair(&files));
    }

    #[test]
    fn cut_in_pair_marker_but_room_not_reached() {
        // The kept text is far short of the 400_000-unit room.
        assert!(!cut_in_pair(&[cut_file("ab")]));
    }

    #[test]
    fn cut_in_pair_at_full_room() {
        // Kept text of 399_999 units plus the marker: units(kept) + 1 == 400_000.
        let kept = "a".repeat(399_999);
        assert!(cut_in_pair(&[cut_file(&kept)]));
    }

    #[test]
    fn cut_in_pair_room_shrinks_after_each_file() {
        // The first file spends one unit of room, so the second file's kept text
        // needs only 399_998 units to reach the remaining room.
        let first = Json::Obj(vec![("diff".to_string(), Json::text("x"))]);
        let second = cut_file(&"b".repeat(399_998));
        assert!(cut_in_pair(&[first, second]));
    }

    #[test]
    fn cut_in_pair_ignores_non_objects_and_missing_diff() {
        let files = vec![
            Json::text("not an object"),
            Json::Obj(vec![("path".to_string(), Json::text("a.rs"))]),
            Json::Obj(vec![("diff".to_string(), Json::Bool(true))]),
        ];
        assert!(!cut_in_pair(&files));
    }

    #[test]
    fn answer_ok_status_and_body() {
        let response = answer(vec![("files", Json::Arr(vec![]))]).expect("a plain answer");
        assert_eq!(response.status, 200);
        assert_eq!(response.body, r#"{"files":[]}"#);
    }

    #[test]
    fn answer_writes_members_as_json() {
        let response = answer(vec![("k", Json::text("v"))]).expect("a plain answer");
        assert_eq!(response.status, 200);
        assert_eq!(response.body, r#"{"k":"v"}"#);
    }

    #[test]
    fn answer_declines_when_body_holds_replacement_char() {
        assert!(answer(vec![("k", Json::text("\u{fffd}"))]).is_none());
    }
}
