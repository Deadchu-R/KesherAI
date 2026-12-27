//! Two reads of the update screens (K42), as packages/core answers them; read-only. Change both sides together.
//!
//! `GET /api/jobs`: the long builds still running, as `JobStore.running()` of jobs.ts and the route in routes/library.ts
//! answer it, from the records and logs in the data folder's `jobs`. A log whose end has the exit marker is done; else
//! the process is looked up (on Windows that runs `tasklist`, so only then).
//!
//! `GET /api/updates/progress`, for a copy that runs from a git checkout: the file the detached update script writes, as
//! `Updater.status()` of updates.ts answers it. The app names the file in `x-kesher-update-status` (read only inside the
//! folders the app allows, so only when that checkout is one of the user's projects) and says in `x-kesher-from-source`
//! (`1` or `0`) what its own `fromSource` is.
//!
//! Anything the app would answer another way is declined: a broken, half-written or odd file, a packaged install (its
//! progress lives in the app's memory). Left to the app (docs/KESHERD.md, "Update reads"): `/api/version`,
//! `/api/updates`, `/api/updates/history`, and whatever downloads, installs or applies an update.

use std::fs;
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;

use crate::agent_rules::js_space;
use crate::api::{Host, Json, Request, Response};
use crate::engines::supervise::SystemEngines;
use crate::tasks::api::EngineSupervisor;

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/jobs", handle: |_, host| jobs(host, &|pid| SystemEngines.alive(pid)).unwrap_or_else(Response::declined) },
    Route { method: "GET", pattern: "/api/updates/progress", handle: |req, host| progress(req, host).unwrap_or_else(Response::declined) },
];

/// `TAIL_BYTES` of jobs.ts.
const TAIL_BYTES: u64 = 4096;
/// `EXIT` of jobs.ts, up to the exit code.
const EXIT_MARK: &str = "__KESHER_EXIT__ ";
/// A bigger job record is left to the app.
const MAX_RECORD: u64 = 1024 * 1024;

/// `{ running: [{ id, key, startedAt }] }`, newest first; `alive` says whether a process id is there.
fn jobs(host: &dyn Host, alive: &dyn Fn(u32) -> bool) -> Option<Response> {
    let dir = host.data_dir()?.join("jobs");
    let mut names: Vec<String> = Vec::new();
    match fs::read_dir(&dir) {
        Ok(entries) => {
            for entry in entries {
                let name = entry.ok()?.file_name().into_string().ok()?;
                if name.ends_with(".json") {
                    names.push(name);
                }
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    // Node lists a folder by name; the sort by start below keeps that order for equal times.
    names.sort();
    let mut records = Vec::new();
    for name in names {
        records.push(record(&dir.join(name))?);
    }
    records.sort_by(|a, b| b.started.cmp(&a.started));
    let mut running = Vec::new();
    for r in records {
        let Some(pid) = r.pid else { continue };
        // Only a log beside the records is opened: that is where the app puts it.
        if Path::new(&r.log).parent() != Some(dir.as_path()) {
            return None;
        }
        if !exited(&tail(Path::new(&r.log))?) && alive(pid) {
            running.push(Json::Obj(vec![("id".into(), Json::Str(r.id)), ("key".into(), Json::Str(r.key)), ("startedAt".into(), Json::Str(r.started))]));
        }
    }
    Some(Response::ok(&Json::Obj(vec![("running".into(), Json::Arr(running))])))
}

/// What the list needs of a job record.
struct Record {
    id: String,
    key: String,
    started: String,
    log: String,
    /// `None` where the app's `!pid` holds.
    pid: Option<u32>,
}

fn record(file: &Path) -> Option<Record> {
    let meta = fs::metadata(file).ok()?;
    if !meta.is_file() || meta.len() > MAX_RECORD {
        return None;
    }
    let Json::Obj(fields) = Json::parse(&String::from_utf8(fs::read(file).ok()?).ok()?)? else { return None };
    // A repeated key: JavaScript keeps the last one.
    if fields.iter().enumerate().any(|(n, (k, _))| fields[..n].iter().any(|(other, _)| other == k)) {
        return None;
    }
    let get = |name: &str| fields.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    let text = |name: &str| get(name).and_then(Json::as_str).map(str::to_string);
    let started = text("startedAt")?;
    // `toISOString`'s form, where comparing bytes is the app's `localeCompare`.
    let iso = "0000-00-00T00:00:00.000Z";
    if started.len() != iso.len() || !started.bytes().zip(iso.bytes()).all(|(c, want)| if want == b'0' { c.is_ascii_digit() } else { c == want }) {
        return None;
    }
    let pid = match get("pid") {
        None | Some(Json::Null) => None,
        Some(value) => Some(value.as_f64().filter(|n| n.fract() == 0.0 && (0.0..=f64::from(i32::MAX)).contains(n))? as u32).filter(|p| *p > 0),
    };
    Some(Record { id: text("id")?, key: text("key")?, started, log: text("log")?, pid })
}

/// `tailOf`: the log's last bytes, empty when it cannot be opened; `None` for something that is not a file.
fn tail(log: &Path) -> Option<String> {
    match fs::metadata(log) {
        Ok(meta) if !meta.is_file() => return None,
        Ok(_) => {}
        Err(_) => return Some(String::new()),
    }
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = fs::File::open(log)?;
        let size = file.metadata()?.len();
        file.seek(SeekFrom::Start(size.saturating_sub(TAIL_BYTES)))?;
        let mut buf = Vec::new();
        file.take(TAIL_BYTES).read_to_end(&mut buf)?;
        Ok(buf)
    };
    Some(read().map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default())
}

/// `/__KESHER_EXIT__ (-?\d+)\s*$/m` finds a match.
fn exited(text: &str) -> bool {
    text.match_indices(EXIT_MARK).any(|(at, _)| {
        let rest = &text[at + EXIT_MARK.len()..];
        let rest = rest.strip_prefix('-').unwrap_or(rest);
        let after = rest.trim_start_matches(|c: char| c.is_ascii_digit());
        if after.len() == rest.len() {
            return false;
        }
        // White space up to the end or a line's end.
        for c in after.chars() {
            if matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}') {
                return true;
            }
            if !js_space(c) {
                return false;
            }
        }
        true
    })
}

/// `p.log.slice(-200)`.
const LOG_LINES: usize = 200;
/// A bigger file is left to the app.
const MAX_STATUS: u64 = 1024 * 1024;

fn progress(req: &Request<'_>, _: &dyn Host) -> Option<Response> {
    let file = super::header_path(req.head, "x-kesher-update-status")?;
    let from_source = match super::header_text(req.head, "x-kesher-from-source")?.as_str() {
        "1" => true,
        "0" => false,
        _ => return None,
    };
    if fs::metadata(&file).ok()?.len() > MAX_STATUS {
        return None;
    }
    let raw = fs::read(&file).ok()?;
    shape(&String::from_utf8(raw).ok()?, from_source).map(|v| Response::ok(&v))
}

/// The app's `{ ...p, log: p.log.slice(-200), fromSource, ...(done ? { restartRequired: !fromSource } : {}) }`.
/// `None` when the app's own `try` would fail or the shape is not the plain one the script writes.
fn shape(raw: &str, from_source: bool) -> Option<Json> {
    // The app reads a half-written file a second time; a file that still does not end in `}` is its fallback.
    if !raw.trim().ends_with('}') {
        return None;
    }
    let Json::Obj(fields) = Json::parse(raw)? else { return None };
    let mut seen: Vec<&str> = Vec::new();
    for (key, value) in &fields {
        // A number is written its own way, and a key of digits moves to the front in JavaScript.
        let plain = key == "log" || matches!(value, Json::Str(_) | Json::Bool(_) | Json::Null);
        if seen.contains(&key.as_str()) || !plain || key.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        seen.push(key);
    }
    let get = |name: &str| fields.iter().find(|(k, _)| k == name).map(|(_, v)| v);
    let Some(Json::Bool(running)) = get("running") else { return None };
    let Some(Json::Arr(log)) = get("log") else { return None };
    if !log.iter().all(|l| l.as_str().is_some()) {
        return None;
    }
    let failed = match get("error") {
        None => false,
        Some(e) => !e.as_str()?.is_empty(),
    };
    let done = !running && !failed && get("step").and_then(Json::as_str) == Some("Done");
    let kept = Json::Arr(log[log.len().saturating_sub(LOG_LINES)..].to_vec());
    let mut out: Vec<(String, Json)> = Vec::new();
    for (key, value) in &fields {
        out.push(match key.as_str() {
            "log" => (key.clone(), kept.clone()),
            "fromSource" => (key.clone(), Json::Bool(from_source)),
            // The script never writes it; the place it would keep in the app's spread is not reproduced.
            "restartRequired" => return None,
            _ => (key.clone(), value.clone()),
        });
    }
    if get("fromSource").is_none() {
        out.push(("fromSource".into(), Json::Bool(from_source)));
    }
    if done {
        out.push(("restartRequired".into(), Json::Bool(!from_source)));
    }
    Some(Json::Obj(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::FakeHost;
    use std::path::PathBuf;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kesher-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("jobs")).unwrap();
        dir
    }

    fn listed(data: &Path) -> Option<String> {
        let host = FakeHost { data: Some(data.to_path_buf()), ..FakeHost::default() };
        jobs(&host, &|pid| pid != 7).map(|r| r.body)
    }

    fn add(data: &Path, id: &str, pid: u32, day: u32, log: &str) {
        let file = data.join("jobs").join(format!("{id}.log"));
        fs::write(&file, log).unwrap();
        let rec = Json::Obj(vec![
            ("id".into(), Json::text(id)),
            ("key".into(), Json::text(format!("k:{id}"))),
            ("log".into(), Json::text(file.to_string_lossy().into_owned())),
            ("pid".into(), Json::number(f64::from(pid))),
            ("startedAt".into(), Json::text(format!("2026-01-0{day}T00:00:00.000Z"))),
        ]);
        fs::write(data.join("jobs").join(format!("{id}.json")), rec.write()).unwrap();
    }

    #[test]
    fn the_running_jobs_are_listed_newest_first() {
        let data = temp("jobs");
        add(&data, "a", 5, 1, "> build\n");
        add(&data, "b", 5, 2, "> build\n");
        add(&data, "done", 5, 3, "x\n__KESHER_EXIT__ 0\n");
        add(&data, "gone", 7, 4, "> build\n");
        add(&data, "none", 0, 5, "> build\n");
        fs::write(data.join("jobs").join("note.txt"), "x").unwrap();
        let one = |id: &str, day: u32| format!(r#"{{"id":"{id}","key":"k:{id}","startedAt":"2026-01-0{day}T00:00:00.000Z"}}"#);
        assert_eq!(listed(&data).unwrap(), format!(r#"{{"running":[{},{}]}}"#, one("b", 2), one("a", 1)));
        fs::write(data.join("jobs").join("broken.json"), "{").unwrap();
        assert!(listed(&data).is_none());
        let _ = fs::remove_dir_all(&data);
        assert_eq!(listed(&data).unwrap(), r#"{"running":[]}"#);
        assert!(jobs(&FakeHost::default(), &|_| true).is_none());
    }

    #[test]
    fn a_log_outside_the_jobs_folder_is_left_to_the_app() {
        let data = temp("jobs-out");
        add(&data, "a", 5, 1, "");
        let rec = data.join("jobs").join("a.json");
        let moved = fs::read_to_string(&rec).unwrap().replace("a.log", "../a.log");
        fs::write(&rec, moved).unwrap();
        assert!(listed(&data).is_none());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn the_exit_marker_counts_at_a_lines_end_only() {
        for yes in ["__KESHER_EXIT__ 0", "a\n__KESHER_EXIT__ -1 \r\nmore", "__KESHER_EXIT__ 3\u{a0}\n"] {
            assert!(exited(yes), "{yes:?}");
        }
        for no in ["__KESHER_EXIT__ ", "__KESHER_EXIT__ !ERRORLEVEL!", "__KESHER_EXIT__ 0 x", "__KESHER_EXIT__ -\n", "__KESHER_EXIT__ 1\u{85}"] {
            assert!(!exited(no), "{no:?}");
        }
    }

    fn said(raw: &str, from_source: bool) -> Option<String> {
        shape(raw, from_source).map(|v| v.write())
    }

    #[test]
    fn a_finished_update_asks_for_a_restart_unless_it_runs_from_source() {
        let raw = r#"{"running":false,"step":"Done","log":["a","b"]}"#;
        assert_eq!(said(raw, false).unwrap(), r#"{"running":false,"step":"Done","log":["a","b"],"fromSource":false,"restartRequired":true}"#);
        assert_eq!(said(raw, true).unwrap(), r#"{"running":false,"step":"Done","log":["a","b"],"fromSource":true,"restartRequired":false}"#);
    }

    #[test]
    fn a_running_or_failed_update_has_no_restart_flag_and_the_log_keeps_its_last_200() {
        let log: Vec<String> = (0..250).map(|n| format!("\"l{n}\"")).collect();
        let raw = format!(r#"{{"running":true,"step":"Done","log":[{}]}}"#, log.join(","));
        let out = Json::parse(&said(&raw, true).unwrap()).unwrap();
        let Some(Json::Arr(kept)) = out.get("log") else { panic!("log") };
        assert!(kept.len() == 200 && kept[0].as_str() == Some("l50") && out.get("restartRequired").is_none());
        assert!(said(r#"{"running":false,"step":"Done","error":"x","log":[]}"#, false).unwrap().find("restartRequired").is_none());
        assert!(said(r#"{"running":false,"step":"Done","error":"","log":[]}"#, false).unwrap().ends_with(r#""restartRequired":true}"#));
    }

    #[test]
    fn an_odd_file_is_the_apps_to_answer() {
        for odd in [r#"{"running":false,"step":"Done","log":[]"#, "[]", r#"{"running":false}"#, r#"{"running":"no","log":[]}"#, r#"{"running":false,"log":[1]}"#, r#"{"running":false,"log":[],"log":[]}"#, r#"{"running":false,"log":[],"n":1}"#, r#"{"running":false,"log":[],"n":[]}"#, r#"{"running":false,"log":[],"2":"x"}"#] {
            assert!(said(odd, false).is_none(), "{odd}");
        }
    }

    #[test]
    fn the_route_reads_the_named_file() {
        let dir = std::env::temp_dir().join(format!("kesher-updprog-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("status.json");
        fs::write(&file, r#"{"running":false,"step":"Done","log":["x"],"finishedAt":"t"}"#).unwrap();
        let ask = |path: &std::path::Path, source: &str| {
            let enc: String = path.to_string_lossy().bytes().map(|b| if b.is_ascii_alphanumeric() { char::from(b).to_string() } else { format!("%{b:02X}") }).collect();
            let head = crate::protocol::parse_request(format!("GET /api/updates/progress HTTP/1.1\r\nx-kesher-update-status: {enc}\r\nx-kesher-from-source: {source}").as_bytes()).unwrap();
            let req = Request { head: &head, params: Vec::new(), body: Vec::new() };
            progress(&req, &FakeHost::default()).map(|r| r.body)
        };
        assert_eq!(ask(&file, "0").unwrap(), r#"{"running":false,"step":"Done","log":["x"],"finishedAt":"t","fromSource":false,"restartRequired":true}"#);
        assert!(ask(&dir.join("gone.json"), "0").is_none() && ask(&file, "2").is_none());
        let _ = fs::remove_dir_all(&dir);
    }
}
