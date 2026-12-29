//! MD5.1's recording (tools/identity/fixtures/downloads.ts) played on the queue: the same ranges are asked of the
//! server after each step, and the job and the files are left the same. Nothing is asked before the owner's tap.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use super::*;
use crate::net::https::testing::{answer, serve_by};

const SWITCH_ON: &str = r#"{"kesherd":{"enabled":true,"owners":{"models":"kesherd"}}}"#;
const URL: &str = "https://huggingface.co/a/b/resolve/main/m.gguf";

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn number(v: &Value, key: &str) -> Option<u64> {
    v.get(key).and_then(Value::as_f64).map(|n| n as u64)
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no {key}: {}", v.write()),
    }
}

/// The fixture's server (its `Server`), answering one request.
fn served(server: &Value, request: &str) -> Vec<u8> {
    if let Some(status) = number(server, "status") {
        return answer(&format!("{status} Internal Server Error"), "", b"no");
    }
    let content = text(server, "content").unwrap().as_bytes();
    let range = request.lines().find_map(|l| l.strip_prefix("Range: bytes=")).map(str::trim);
    let ranges = match text(server, "ranges").unwrap() {
        "yes" => true,
        "probe" => range == Some("0-0"),
        _ => false,
    };
    let Some((from, to)) = range.filter(|_| ranges).and_then(|r| r.split_once('-')) else { return answer("200 OK", "", content) };
    let (from, to): (usize, usize) = (from.parse().unwrap(), to.parse().unwrap_or(content.len() - 1));
    answer("206 Partial Content", &format!("Content-Range: bytes {from}-{to}/{}\r\n", content.len()), &content[from..=to])
}

fn settled(q: &Queue) -> Value {
    let end = Instant::now() + Duration::from_secs(20);
    loop {
        let view = q.follow(&Value::parse("{}").unwrap()).unwrap();
        let busy = q.state().as_ref().unwrap().jobs.iter().any(|j| j.work.is_some() || matches!(j.status, Status::Queued | Status::Downloading | Status::Verifying));
        if !busy {
            return items(&view, "jobs")[0].clone();
        }
        assert!(Instant::now() < end, "never settled: {}", view.write());
        thread::sleep(Duration::from_millis(5));
    }
}

fn read(path: &Path) -> Option<String> {
    fs::read(path).ok().map(|b| String::from_utf8(b).unwrap())
}

fn play(n: usize, case: &Value) {
    let name = text(case, "name").unwrap();
    let app: PathBuf = std::env::temp_dir().join(format!("kesher-downloads-replay-{n}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    fs::create_dir_all(app.join("models")).unwrap();
    let app = fs::canonicalize(app).unwrap();
    fs::write(app.join("config.json"), SWITCH_ON).unwrap();
    let dest = app.join("models/m.gguf");
    let part = with_part(&dest);
    if let Some(files) = case.get("files") {
        for (key, path) in [("dest", &dest), ("part", &part)] {
            if let Some(content) = text(files, key) {
                fs::write(path, content).unwrap();
            }
        }
        if let Some(saved) = files.get("saved") {
            fs::write(fetch::parts_file(&part), saved.write()).unwrap();
        }
    }
    let now = Arc::new(Mutex::new(Value::Null));
    let server = {
        let now = now.clone();
        serve_by(&["huggingface.co"], 1000, move |request| served(&now.lock().unwrap(), request))
    };
    let https = Box::leak(Box::new(server.client()));
    let q = Queue::new(Net { https, parts_min: 16, scan_block: 8, backoff: Duration::from_millis(1), lease: Duration::from_secs(60) });
    let parts = number(case, "parts").unwrap();
    let take = || q.take(&app, &app.join("kesherd"), &Value::parse(&format!(r#"{{"parts":{parts}}}"#)).unwrap()).unwrap();
    let mut req = vec![("url".into(), Value::text(URL)), ("dest".into(), Value::text(dest.to_str().unwrap()))];
    if let Some(hash) = text(case, "sha256") {
        req.push(("sha256".into(), Value::text(hash)));
    }
    let req = Value::Obj(req);
    for (step, after) in items(case, "steps").iter().zip(items(case, "after")) {
        let what = text(step, "do").unwrap();
        let at = format!("{name}: {what}");
        server.seen.lock().unwrap().clear();
        if let Some(server) = step.get("server") {
            *now.lock().unwrap() = server.clone();
        }
        let act = |act: &str| q.act(&Value::parse(&format!(r#"{{"act":"{act}","id":"one"}}"#)).unwrap()).unwrap();
        match what {
            "add" => {
                take();
                let body = vec![("id".into(), Value::text("one")), ("req".into(), req.clone()), ("paused".into(), Value::Bool(step.get("paused").is_some()))];
                q.add(&Value::Obj(body)).unwrap();
            }
            "restore" => {
                let row = vec![("id".into(), Value::text("one")), ("req".into(), req.clone()), ("status".into(), Value::text(text(step, "status").unwrap()))];
                let list = Value::Obj(vec![("version".into(), Value::number(1.0)), ("jobs".into(), Value::Arr(vec![Value::Obj(row)]))]);
                fs::write(app.join("downloads.json"), list.write()).unwrap();
                take();
            }
            "resume" => drop(act("retry")),
            "verify" | "repair" => drop(act(what)),
            "damage" | "cut" => {
                let mut bytes = fs::read(&dest).unwrap();
                if what == "cut" {
                    bytes.truncate(number(step, "length").unwrap() as usize);
                } else {
                    bytes[number(step, "from").unwrap() as usize..=number(step, "to").unwrap() as usize].fill(0);
                }
                fs::write(&dest, bytes).unwrap();
            }
            "wait" => thread::sleep(Duration::from_millis(100)),
            _ => panic!("{at}"),
        }
        let job = settled(&q);
        let mut asked: Vec<String> = server.seen.lock().unwrap().iter().map(|r| r.lines().find_map(|l| l.strip_prefix("Range: ")).unwrap_or("").trim().to_string()).collect();
        asked.sort();
        let recorded: Vec<&str> = items(after, "requests").iter().filter_map(Value::as_str).collect();
        // Once one part is refused, another may give up before it asks.
        if name.contains("refused") {
            assert!(asked.iter().all(|r| recorded.contains(&r.as_str())), "{at}: {asked:?} of {recorded:?}");
        } else {
            assert_eq!(asked, recorded, "{at}");
        }
        let want = after.get("job").unwrap();
        for key in ["status", "integrity", "repair"] {
            assert_eq!(text(&job, key), text(want, key), "{at}: {key}: {}", job.write());
        }
        // The app sorts an error by its words; kesherd's HTTP errors have the number only.
        match (text(&job, "error"), text(want, "error")) {
            (Some(got), Some(want)) => assert!(want.starts_with(got), "{at}: {got} / {want}"),
            (got, want) => assert_eq!(got, want, "{at}"),
        }
        // Bytes of a download that did not end well are not compared: the two count a refused answer differently.
        if text(want, "status") == Some("done") && text(want, "integrity") == Some("ok") {
            assert_eq!(number(&job, "received"), number(want, "received"), "{at}");
        }
        let files = after.get("files").unwrap();
        assert_eq!(read(&dest).as_deref(), text(files, "dest"), "{at}: the file");
        assert_eq!(read(&part).as_deref(), text(files, "part"), "{at}: the part file");
        let saved = read(&fetch::parts_file(&part)).map(|t| Value::parse(&t).unwrap().write());
        assert_eq!(saved, files.get("saved").filter(|v| !matches!(v, Value::Null)).map(Value::write), "{at}: the saved parts");
    }
    q.release();
    let _ = fs::remove_dir_all(&app);
}

#[test]
fn the_recording_is_played_the_same() {
    let cases = include_str!("../../tests/fixtures/downloads.jsonl");
    for (n, line) in cases.lines().enumerate() {
        play(n, &Value::parse(line).unwrap());
    }
}

/// A Repair by ranges that is paused or cancelled leaves the finished file bad, out of the saved list, and it can be
/// repaired again.
#[test]
fn a_stopped_repair_keeps_the_file_and_can_run_again() {
    let app = std::env::temp_dir().join(format!("kesher-downloads-stop-{}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    fs::create_dir_all(app.join("models")).unwrap();
    let app = fs::canonicalize(app).unwrap();
    fs::write(app.join("config.json"), SWITCH_ON).unwrap();
    let whole = "0123456789abcdef0123456789abcdef";
    let server = serve_by(&["huggingface.co"], 1000, move |request| {
        let server = Value::parse(&format!(r#"{{"content":"{whole}","ranges":"yes"}}"#)).unwrap();
        served(&server, request)
    });
    let https = Box::leak(Box::new(server.client()));
    let q = Queue::new(Net { https, parts_min: 16, scan_block: 8, backoff: Duration::from_millis(1), lease: Duration::from_secs(60) });
    let json = |text: &str| Value::parse(text).unwrap();
    q.take(&app, &app.join("kesherd"), &json(r#"{"parts":2}"#)).unwrap();
    let dest = app.join("models/m.gguf");
    let mut hash = crate::hash::Sha256::new();
    hash.update(whole.as_bytes());
    let req = format!(r#"{{"id":"one","req":{{"url":"{URL}","dest":{},"sha256":"{}"}}}}"#, Value::text(dest.to_str().unwrap()).write(), hash.hex());
    q.add(&json(&req)).unwrap();
    settled(&q);
    let mut bytes = fs::read(&dest).unwrap();
    bytes[8..16].fill(0);
    fs::write(&dest, &bytes).unwrap();
    q.act(&json(r#"{"act":"verify","id":"one"}"#)).unwrap();
    assert_eq!(text(&settled(&q), "repair"), Some("ranges"));
    // One byte a second: the repair is still at work when it is stopped.
    q.follow(&json(r#"{"settings":{"limit":1}}"#)).unwrap();
    for stop in ["pause", "cancel", "pauseAll"] {
        q.act(&json(r#"{"act":"repair","id":"one"}"#)).unwrap();
        q.follow(&json(r#"{"settings":{"playing":true}}"#)).unwrap();
        let running = items(&q.follow(&json("{}")).unwrap(), "jobs")[0].clone();
        assert_eq!((text(&running, "repair"), running.get("busy")), (Some("ranges"), None), "a game does not pause it");
        assert!(fs::read_to_string(app.join("downloads.json")).unwrap().contains(r#""jobs":[]"#));
        q.follow(&json(r#"{"settings":{"playing":false}}"#)).unwrap();
        q.act(&json(&format!(r#"{{"act":"{stop}","id":"one"}}"#))).unwrap();
        let stopped = settled(&q);
        assert_eq!((text(&stopped, "status"), text(&stopped, "integrity"), text(&stopped, "repair")), (Some("done"), Some("bad"), Some("ranges")), "{stop}");
    }
    assert_eq!(fs::metadata(&dest).unwrap().len(), 32);
    q.release();
    let _ = fs::remove_dir_all(&app);
}

/// Without the models group's switch, a damaged file is repaired whole, and saved parts that do not fit start over in
/// parts, as before MD-16.
#[test]
fn with_the_switch_off_downloads_behave_as_before() {
    let others = [
        None,
        Some(r#"{"kesherd":{"enabled":true}}"#),
        Some(r#"{"kesherd":{"enabled":true,"owners":{"models":"app","chats":"kesherd"}}}"#),
        Some(r#"{"kesherd":{"enabled":false,"owners":{"models":"kesherd"}}}"#),
        Some("not json"),
    ];
    for (n, config) in others.into_iter().enumerate() {
        let app = std::env::temp_dir().join(format!("kesher-downloads-off-{n}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&app);
        fs::create_dir_all(app.join("models")).unwrap();
        let app = fs::canonicalize(app).unwrap();
        if let Some(config) = config {
            fs::write(app.join("config.json"), config).unwrap();
        }
        let whole = "0123456789abcdef0123456789abcdef";
        let server = serve_by(&["huggingface.co"], 1000, move |request| served(&Value::parse(&format!(r#"{{"content":"{whole}","ranges":"yes"}}"#)).unwrap(), request));
        let https = Box::leak(Box::new(server.client()));
        let q = Queue::new(Net { https, parts_min: 16, scan_block: 8, backoff: Duration::from_millis(1), lease: Duration::from_secs(60) });
        let json = |text: &str| Value::parse(text).unwrap();
        let dest = app.join("models/m.gguf");
        // Saved parts of a file of another size.
        let part = with_part(&dest);
        fs::write(&part, [0u8; 8]).unwrap();
        fs::write(fetch::parts_file(&part), "not the parts of this file").unwrap();
        q.take(&app, &app.join("kesherd"), &json(r#"{"parts":2}"#)).unwrap();
        let mut hash = crate::hash::Sha256::new();
        hash.update(whole.as_bytes());
        let req = format!(r#"{{"id":"one","req":{{"url":"{URL}","dest":{},"sha256":"{}"}}}}"#, Value::text(dest.to_str().unwrap()).write(), hash.hex());
        q.add(&json(&req)).unwrap();
        assert_eq!(text(&settled(&q), "status"), Some("done"), "{config:?}");
        let ranged = server.seen.lock().unwrap().iter().filter(|r| r.contains("Range: bytes=")).count();
        assert!(ranged >= 2, "in parts again: {config:?}");
        let mut bytes = fs::read(&dest).unwrap();
        bytes[8..16].fill(0);
        fs::write(&dest, &bytes).unwrap();
        q.act(&json(r#"{"act":"verify","id":"one"}"#)).unwrap();
        let checked = settled(&q);
        assert_eq!((text(&checked, "integrity"), text(&checked, "repair")), (Some("bad"), Some("whole")), "{config:?}");
        q.release();
        let _ = fs::remove_dir_all(&app);
    }
}

/// Turning the switch off takes back an offered Repair by ranges at the next follow.
#[test]
fn turning_the_switch_off_offers_the_whole_file() {
    let app = std::env::temp_dir().join(format!("kesher-downloads-turned-off-{}", std::process::id()));
    let _ = fs::remove_dir_all(&app);
    fs::create_dir_all(app.join("models")).unwrap();
    let app = fs::canonicalize(app).unwrap();
    fs::write(app.join("config.json"), SWITCH_ON).unwrap();
    let whole = "0123456789abcdef0123456789abcdef";
    let server = serve_by(&["huggingface.co"], 1000, move |request| served(&Value::parse(&format!(r#"{{"content":"{whole}","ranges":"yes"}}"#)).unwrap(), request));
    let https = Box::leak(Box::new(server.client()));
    let q = Queue::new(Net { https, parts_min: 16, scan_block: 8, backoff: Duration::from_millis(1), lease: Duration::from_secs(60) });
    let json = |text: &str| Value::parse(text).unwrap();
    q.take(&app, &app.join("kesherd"), &json(r#"{"parts":2}"#)).unwrap();
    let dest = app.join("models/m.gguf");
    let mut hash = crate::hash::Sha256::new();
    hash.update(whole.as_bytes());
    let req = format!(r#"{{"id":"one","req":{{"url":"{URL}","dest":{},"sha256":"{}"}}}}"#, Value::text(dest.to_str().unwrap()).write(), hash.hex());
    q.add(&json(&req)).unwrap();
    settled(&q);
    let mut bytes = fs::read(&dest).unwrap();
    bytes[8..16].fill(0);
    fs::write(&dest, &bytes).unwrap();
    q.act(&json(r#"{"act":"verify","id":"one"}"#)).unwrap();
    assert_eq!(text(&settled(&q), "repair"), Some("ranges"));
    fs::write(app.join("config.json"), "{}").unwrap();
    assert_eq!(text(&items(&q.follow(&json("{}")).unwrap(), "jobs")[0], "repair"), Some("whole"));
    q.release();
    let _ = fs::remove_dir_all(&app);
}
