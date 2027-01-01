//! Stores kesherd owns as one whole file (docs/KESHERD.md, "D2"): `GET` and `POST /store/file/:name`. The app changes the
//! content (its own rules); this reads the file and replaces it, under its lock, only while it is still what the app
//! changed from. So there are no rules to keep identical and no save is lost. Every answer but 200 and 409 means nothing
//! was written. A file that cannot be read exactly (not JSON, not UTF-8, a link, too big) is declined.

use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use crate::hash::sha256;
use crate::api::{Host, Json, Request, Response};
use crate::owned::FileLock;
use crate::store::chats::patiently;

use super::{Route, MAX_BODY};

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/store/file/:name", handle: read },
    Route { method: "POST", pattern: "/store/file/:name", handle: write },
];

/// The largest file of an item (a canvas, a deck with pictures): the app writes none of a store kesherd owns (SD-44).
pub(super) const MAX_ITEM: usize = 64 * 1024 * 1024;

/// The stores: name, path in the data folder, and whether only its user may read it. Nothing else can be reached.
const FILES: [(&str, &str, bool); 22] = [
    ("memory", "memory.json", false),
    ("personas", "personas.json", false),
    ("timers", "timers.json", false),
    ("scheduled-runs", "scheduled-runs.json", false),
    ("coach", "coach.json", false),
    ("study-goal", "study/_goal.json", false),
    ("study-prefs", "study/_prefs.json", false),
    ("study-grades", "study/_grades.json", true),
    ("study-timetable", "study/_timetable.json", true),
    ("study-energy", "study/_energy.json", false),
    ("study-activity", "study/_activity.json", false),
    ("study-recordings", "study/_recordings.json", false),
    ("study-removed", "study/_removed.json", false),
    ("study-plans", "study/plans.json", false),
    ("stremio", "stremio/stremio.json", true),
    ("travel-saved", "travel-saved.json", true),
    ("travel-places", "travel-places.json", false),
    ("travel-geocode", "travel-geocode.json", false),
    ("travel-watches", "travel-watches.json", true),
    ("travel-rates", "travel-rates.json", true),
    ("travel-ecb-rates", "travel-ecb-rates.json", true),
    ("travel-flight-prices", "travel-flight-prices.json", true),
];

/// The largest file of a store: study files and travel caches can grow past the usual body, and kesherd must write what
/// it owns (SD-44).
fn max_of(name: &str) -> usize {
    if name.starts_with("study-") || name.starts_with("travel-") { MAX_ITEM } else { MAX_BODY }
}

fn store(request: &Request<'_>, host: &dyn Host) -> Option<(PathBuf, bool)> {
    let name = request.param("name")?;
    let (_, path, private) = FILES.iter().find(|f| f.0 == name)?;
    Some((host.data_dir().filter(|d| d.is_dir())?.join(path), *private))
}

/// Deletes a store file under its lock; no file is a success. A link or anything but a file is left to the app.
pub(super) fn remove_at(file: &Path) -> Response {
    let Some(_lock) = FileLock::take(file) else { return Response::declined() };
    let gone = match std::fs::symlink_metadata(file) {
        Err(e) => e.kind() == ErrorKind::NotFound,
        Ok(meta) => meta.is_file() && patiently(|| std::fs::remove_file(file)).is_ok(),
    };
    if gone { Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])) } else { Response::declined() }
}

/// The file's text: `Some(None)` when it is not there, `None` when it must be left to the app.
fn current(file: &Path, max: usize) -> Option<Option<String>> {
    match std::fs::symlink_metadata(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => Some(None),
        Ok(meta) if meta.is_file() => {
            let mut text = String::new();
            std::fs::File::open(file).ok()?.take(max as u64 + 1).read_to_string(&mut text).ok()?;
            (text.len() <= max && Json::parse(&text).is_some()).then_some(Some(text))
        }
        _ => None,
    }
}

fn read(request: &Request<'_>, host: &dyn Host) -> Response {
    let Some((file, _)) = store(request, host) else { return Response::declined() };
    read_at(&file, max_of(request.param("name").unwrap_or_default()))
}

/// `{"text": the file's text, or null for no file}`; a file over `max` bytes is left to the app.
pub(super) fn read_at(file: &Path, max: usize) -> Response {
    match current(file, max) {
        Some(text) => Response::ok(&Json::Obj(vec![("text".into(), text.map_or(Json::Null, |t| Json::text(&t)))])),
        None => Response::declined(),
    }
}

/// The app starts chat turns from these, so only the app writes them.
const APP_WRITES: [&str; 2] = ["timers", "scheduled-runs"];

fn write(request: &Request<'_>, host: &dyn Host) -> Response {
    if request.param("name").is_some_and(|name| APP_WRITES.contains(&name)) {
        return Response::declined();
    }
    let Some((file, private)) = store(request, host) else { return Response::declined() };
    let max = max_of(request.param("name").unwrap_or_default());
    // The route takes a large body for the large stores only.
    if request.body.len() > max {
        return Response::declined();
    }
    write_at(request, &file, private, max)
}

/// `{"was": the SHA-256 of the text the change was made from, or null for no file, "text": the new content}`.
/// 409 when the file is something else by now. The caller has checked that `file` is one of the app's store files.
pub(super) fn write_at(request: &Request<'_>, file: &Path, private: bool, max: usize) -> Response {
    let body = request.json();
    let Some(body) = body.as_ref() else { return Response::declined() };
    let was = match body.get("was") {
        Some(Json::Null) => None,
        Some(v) if v.as_str().is_some() => v.as_str(),
        _ => return Response::declined(),
    };
    // U+FFFD may stand for half a surrogate pair: the app writes that one itself.
    let Some(text) = body.get("text").and_then(Json::as_str).filter(|t| !t.contains('\u{fffd}') && Json::parse(t).is_some()) else { return Response::declined() };
    let Some(lock) = FileLock::take(file) else { return Response::declined() };
    let Some(now) = current(file, max) else { return Response::declined() };
    if now.map(|t| sha256(t.as_bytes())).as_deref() != was {
        return Response::error(409, "changed");
    }
    match lock.replace_as(text.as_bytes(), private) {
        Ok(()) => Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])),
        Err(_) => Response::declined(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use crate::protocol;

    fn call(host: &FakeHost, method: &str, name: &str, body: &str) -> Response {
        let head = protocol::parse_request(format!("{method} /store/file/{name} HTTP/1.1").as_bytes()).unwrap();
        let request = Request { head: &head, params: vec![("name", name.to_string())], body: body.into() };
        if method == "GET" { read(&request, host) } else { write(&request, host) }
    }

    fn change(was: Option<&str>, text: &str) -> String {
        let was = was.map_or(Json::Null, |w| Json::text(sha256(w.as_bytes())));
        Json::Obj(vec![("was".into(), was), ("text".into(), Json::text(text))]).write()
    }

    #[test]
    fn what_starts_a_chat_turn_is_read_and_never_written() {
        let dir = std::env::temp_dir().join(format!("kesherd-store-app-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        for name in APP_WRITES {
            let file = dir.join(format!("{name}.json"));
            assert_eq!(call(&host, "POST", name, &change(None, "[]")).status, 503);
            assert!(!file.exists(), "{name}");
            std::fs::write(&file, "[]").unwrap();
            assert_eq!(call(&host, "POST", name, &change(Some("[]"), "[1]")).status, 503);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "[]", "{name}");
            assert_eq!(call(&host, "GET", name, "").body, r#"{"text":"[]"}"#);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_change_is_written_only_over_what_it_was_made_from() {
        let dir = std::env::temp_dir().join(format!("kesherd-store-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let host = FakeHost { data: Some(dir.clone()), ..FakeHost::default() };
        assert_eq!(call(&host, "GET", "memory", "").body, r#"{"text":null}"#);
        let first = "{\n \"a\": \"שלום 😀\"\n}";
        assert_eq!(call(&host, "POST", "memory", &change(None, first)).status, 200);
        assert_eq!(std::fs::read_to_string(dir.join("memory.json")).unwrap(), first, "byte for byte");
        assert_eq!(call(&host, "POST", "memory", &change(None, "{}")).status, 409);
        assert_eq!(call(&host, "POST", "memory", &change(Some("{}"), "{}")).status, 409);
        assert_eq!(call(&host, "POST", "memory", &change(Some(first), "not json")).status, 503);
        assert_eq!(call(&host, "POST", "memory", &change(Some(first), "[1]")).status, 200);
        for name in ["..", "prompts", "memory.json"] {
            assert_eq!(call(&host, "POST", name, &change(None, "[]")).status, 503);
        }
        assert_eq!(call(&host, "POST", "study-goal", &change(None, "{}")).status, 503, "no study folder");
        std::fs::write(dir.join("memory.json"), "{\"damaged").unwrap();
        assert_eq!(call(&host, "GET", "memory", "").status, 503);
        assert_eq!(call(&host, "POST", "memory", &change(Some("{\"damaged"), "{}")).status, 503);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "no lock or temporary file left");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
