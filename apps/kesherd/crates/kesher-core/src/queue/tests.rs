use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::{Duration, Instant};

use super::*;
use crate::hash::Sha256;
use crate::net::https::testing::{answer, serve, serve_by, Server};

const URL: &str = "https://huggingface.co/a/b/resolve/main/m.gguf";
const HOSTS: &[&str] = &["huggingface.co", "cdn.hf.co"];

fn app(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-queue-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(dir.join("kesherd")).unwrap();
    fs::canonicalize(dir).unwrap()
}

fn queue(server: &Server, lease: Duration) -> Queue {
    let https = Box::leak(Box::new(server.client()));
    Queue::new(Net { https, parts_min: 8, scan_block: 8, backoff: Duration::from_millis(5), lease })
}

fn json(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn take(q: &Queue, app: &std::path::Path) -> Value {
    q.take(app, &app.join("kesherd"), &json(r#"{"parts":1,"hfToken":"hf_secret"}"#)).unwrap()
}

fn add(q: &Queue, id: &str, url: &str, dest: &std::path::Path, extra: &str) {
    let body = format!(r#"{{"id":"{id}","req":{{"url":{},"dest":{}{extra}}}}}"#, Value::text(url).write(), Value::text(dest.to_str().unwrap()).write());
    q.add(&json(&body)).unwrap();
}

fn job(view: &Value, id: &str) -> Value {
    let Some(Value::Arr(jobs)) = view.get("jobs") else { panic!("no jobs") };
    jobs.iter().find(|j| j.get("id").and_then(Value::as_str) == Some(id)).unwrap_or_else(|| panic!("no {id}")).clone()
}

fn until(q: &Queue, id: &str, status: &str) -> Value {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let found = job(&q.follow(&json("{}")).unwrap(), id);
        if found.get("status").and_then(Value::as_str) == Some(status) {
            return found;
        }
        assert!(Instant::now() < end, "never {status}: {}", found.write());
        thread::sleep(Duration::from_millis(10));
    }
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn sha(bytes: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(bytes);
    hash.hex()
}

#[test]
fn a_model_is_fetched_checked_and_leaves_the_saved_list() {
    let app = app("whole");
    let server = serve(HOSTS, vec![answer("302 Found", "Location: https://cdn.hf.co/x\r\n", b""), answer("200 OK", "", b"weights")]);
    let q = queue(&server, LEASE);
    take(&q, &app);
    let dest = app.join("models/chat/a/m.gguf");
    add(&q, "one", URL, &dest, &format!(r#","size":7,"sha256":"{}","hub":{{"repo":"a/b","path":"m.gguf"}}"#, sha(b"weights")));
    let done = until(&q, "one", "done");
    assert_eq!((text(&done, "by"), text(&done, "integrity"), fs::read(&dest).unwrap()), (Some("kesherd"), Some("ok"), b"weights".to_vec()));
    let seen = server.seen.lock().unwrap().clone();
    assert!(seen[0].contains("Authorization: Bearer hf_secret"), "{}", seen[0]);
    assert!(!seen[1].contains("hf_secret"), "the token stays with huggingface.co: {}", seen[1]);
    let saved = fs::read_to_string(app.join("downloads.json")).unwrap();
    assert_eq!(saved, r#"{"version":1,"jobs":[]}"#);
}

#[test]
fn a_part_file_is_resumed_and_a_wrong_hash_removes_it() {
    let app = app("resume");
    let server = serve(HOSTS, vec![answer("206 Partial Content", "Content-Range: bytes 3-6/7\r\n", b"ghts"), answer("200 OK", "", b"other")]);
    let q = queue(&server, LEASE);
    take(&q, &app);
    let dest = app.join("models/chat/m.gguf");
    fs::create_dir_all(dest.parent().unwrap()).unwrap();
    fs::write(with_part(&dest), b"wei").unwrap();
    add(&q, "one", URL, &dest, "");
    until(&q, "one", "done");
    assert_eq!(fs::read(&dest).unwrap(), b"weights");
    assert!(server.seen.lock().unwrap()[0].contains("Range: bytes=3-\r\n"));
    let bad = app.join("models/chat/bad.gguf");
    add(&q, "two", URL, &bad, &format!(r#","sha256":"{}""#, sha(b"weights")));
    let failed = until(&q, "two", "failed");
    assert!(text(&failed, "error").unwrap().starts_with("SHA-256 mismatch"));
    assert!(!bad.exists() && !with_part(&bad).exists());
}

#[test]
fn a_big_file_comes_in_parts() {
    let app = app("parts");
    let whole = b"0123456789abcdef";
    let server = serve_by(HOSTS, 3, move |request| {
        let range = request.lines().find_map(|l| l.strip_prefix("Range: bytes=")).unwrap();
        let (from, to) = range.trim().split_once('-').unwrap();
        let (from, to): (usize, usize) = (from.parse().unwrap(), to.parse().unwrap());
        answer("206 Partial Content", &format!("Content-Range: bytes {from}-{to}/16\r\n"), &whole[from..=to])
    });
    let q = queue(&server, LEASE);
    q.take(&app, &app.join("kesherd"), &json(r#"{"parts":2}"#)).unwrap();
    let dest = app.join("models/m.gguf");
    add(&q, "one", URL, &dest, "");
    until(&q, "one", "done");
    assert_eq!(fs::read(&dest).unwrap(), whole);
    assert!(!fetch::parts_file(&with_part(&dest)).exists());
}

#[test]
fn what_kesherd_may_not_write_stays_in_the_list_for_the_app() {
    let app = app("app");
    let server = serve(HOSTS, vec![]);
    let q = queue(&server, LEASE);
    take(&q, &app);
    let program = app.join("engines/yt-dlp.exe");
    fs::create_dir_all(app.join("models")).unwrap();
    fs::write(app.join("models/there.gguf"), b"mine").unwrap();
    for (id, url, dest) in [
        ("engine", "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe", program.clone()),
        ("outside", URL, app.join("elsewhere/m.gguf")),
        ("exists", URL, app.join("models/there.gguf")),
    ] {
        add(&q, id, url, &dest, "");
        // Concurrency is 1: one at a time is the app's to fetch.
        let found = job(&q.follow(&json("{}")).unwrap(), id);
        if id == "exists" {
            // Seen only when the thread looks: the file is there, so the app takes it over.
            let end = Instant::now() + Duration::from_secs(10);
            while text(&job(&q.follow(&json("{}")).unwrap(), id), "by") != Some("app") {
                assert!(Instant::now() < end, "kesherd kept it");
                thread::sleep(Duration::from_millis(10));
            }
        } else {
            assert_eq!(text(&found, "by"), Some("app"));
        }
        let fetch = q.follow(&json("{}")).unwrap().get("fetch").unwrap().write();
        assert!(fetch.contains(id), "{fetch}");
        q.follow(&json(&format!(r#"{{"reports":[{{"id":"{id}","status":"done","received":4,"total":4}}]}}"#))).unwrap();
        assert_eq!(text(&until(&q, id, "done"), "by"), Some("app"));
    }
    assert!(!program.exists() && !app.join("elsewhere").exists());
    assert_eq!(fs::read(app.join("models/there.gguf")).unwrap(), b"mine");
}

#[test]
fn one_owner_and_the_list_comes_back() {
    let app = app("owner");
    let server = serve(HOSTS, vec![]);
    let (first, second) = (queue(&server, LEASE), queue(&server, LEASE));
    take(&first, &app);
    assert_eq!(second.take(&app, &app.join("kesherd"), &json("{}")).unwrap_err().0, 409);
    assert_eq!(second.follow(&json("{}")).unwrap_err().0, 409);
    let dest = app.join("elsewhere/m.gguf");
    for id in ["a", "b", "c"] {
        add(&first, id, URL, &dest.with_file_name(format!("{id}.gguf")), r#","label":"x""#);
    }
    first.act(&json(r#"{"act":"move","id":"c","to":"top"}"#)).unwrap();
    first.act(&json(r#"{"act":"pause","id":"b"}"#)).unwrap();
    let view = first.follow(&json("{}")).unwrap();
    assert_eq!(job(&view, "c").get("position").and_then(Value::as_f64), Some(1.0));
    first.release();
    assert_eq!(first.add(&json("{}")).unwrap_err().0, 409);
    let view = take(&second, &app);
    let Some(Value::Arr(jobs)) = view.get("jobs") else { panic!() };
    assert_eq!(jobs.iter().filter_map(|j| text(j, "id")).collect::<Vec<_>>(), ["a", "c", "b"]);
    assert_eq!((text(&job(&view, "a"), "status"), text(&job(&view, "b"), "status")), (Some("downloading"), Some("paused")));
    second.act(&json(r#"{"act":"cancel","id":"a"}"#)).unwrap();
    second.act(&json(r#"{"act":"dismiss","id":"a"}"#)).unwrap();
    assert!(!fs::read_to_string(app.join("downloads.json")).unwrap().contains(r#""id":"a""#));
}

#[test]
fn a_game_in_play_holds_downloads_and_the_limit_is_shared() {
    let app = app("busy");
    let server = serve(HOSTS, vec![]);
    let q = queue(&server, LEASE);
    q.take(&app, &app.join("kesherd"), &json(r#"{"concurrency":2,"limit":1000000}"#)).unwrap();
    add(&q, "a", URL, &app.join("elsewhere/a.gguf"), "");
    add(&q, "b", URL, &app.join("elsewhere/b.gguf"), "");
    let view = q.follow(&json("{}")).unwrap();
    assert!(view.get("fetch").unwrap().write().contains(r#""limit":500000"#));
    let view = q.follow(&json(r#"{"settings":{"playing":true}}"#)).unwrap();
    assert_eq!((text(&job(&view, "a"), "status"), text(&job(&view, "a"), "busy")), (Some("paused"), Some("paused")));
    let view = q.follow(&json(r#"{"settings":{"playing":false,"chat":true}}"#)).unwrap();
    assert_eq!((text(&job(&view, "a"), "status"), text(&job(&view, "a"), "busy")), (Some("downloading"), Some("slowed")));
}

#[test]
fn an_app_that_stops_following_loses_the_list() {
    let app = app("lease");
    let server = serve(HOSTS, vec![]);
    let q = queue(&server, Duration::from_millis(300));
    take(&q, &app);
    add(&q, "a", URL, &app.join("elsewhere/a.gguf"), "");
    thread::sleep(Duration::from_millis(1200));
    assert_eq!(q.follow(&json("{}")).unwrap_err().0, 409);
    assert!(fs::read_to_string(app.join("downloads.json")).unwrap().contains(r#""status":"queued""#));
}

#[test]
fn a_list_that_cannot_be_read_is_not_written_over() {
    let app = app("unreadable");
    fs::create_dir_all(app.join("downloads.json")).unwrap();
    let server = serve(HOSTS, vec![]);
    assert_eq!(queue(&server, LEASE).take(&app, &app.join("kesherd"), &json("{}")).unwrap_err().0, 503);
}
