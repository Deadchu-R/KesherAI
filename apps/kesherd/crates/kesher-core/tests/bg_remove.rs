//! R42: the background remover refuses and answers as the TypeScript does
//! (packages/core/src/bg-remove.identity.test.ts writes the fixture). Programs are fakes; none ever starts.

mod golden;

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use kesher_core::bg_remove::*;
use kesher_core::json::Value;

/// A runner that records what it was asked and, when told, writes the cut-out where the runner would.
struct Fake {
    calls: RefCell<Vec<(String, Vec<String>)>>,
    fail: Option<String>,
}

/// What the fake was asked so far.
fn calls(r: &BgRemover<Fake>) -> Vec<(String, Vec<String>)> {
    r.runner().calls.borrow().clone()
}

impl ProcessRunner for Fake {
    fn run(&self, program: &str, args: &[String], _env: &[(&'static str, String)], _timeout: Duration, log: &mut dyn FnMut(&str)) -> Result<(), String> {
        self.calls.borrow_mut().push((program.to_string(), args.to_vec()));
        log("fake line");
        if let Some(message) = &self.fail {
            return Err(message.clone());
        }
        if let Some(json) = args.last().and_then(|a| Value::parse(a)) {
            if let Some(out) = json.get("out").and_then(Value::as_str) {
                fs::write(out, b"CUTOUT").expect("write the fake output");
            }
        }
        Ok(())
    }
}

fn fake(fail: Option<&str>) -> Fake {
    Fake { calls: RefCell::new(Vec::new()), fail: fail.map(str::to_string) }
}

fn folder(installed: bool) -> PathBuf {
    static N: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!("kesher-bg-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("a folder");
    if installed {
        let python = PathBuf::from(python_path(&dir.to_string_lossy(), cfg!(windows)));
        fs::create_dir_all(python.parent().expect("a parent")).expect("venv");
        fs::write(python, "").expect("python");
        fs::write(dir.join("runner.py"), "").expect("runner");
    }
    dir
}

fn remover(dir: &PathBuf, free: Option<u64>, runner: Fake) -> BgRemover<Fake> {
    let gpu: Option<Box<dyn Fn() -> Option<u64> + Send + Sync>> = free.map(|f| Box::new(move || Some(f)) as _);
    BgRemover::new(dir, Box::new(|| Ok("uv".to_string())), gpu, runner, cfg!(windows))
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex")).collect()
}

#[test]
fn refusals_and_status_match_the_typescript() {
    let cases = golden::cases("bg_remove");
    let models: Vec<&str> = cases[0].1.get("models").map(|m| match m {
        Value::Arr(items) => items.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }).unwrap_or_default();
    assert_eq!(models, BG_MODELS);
    let mut refusals = 0;
    for (_, case) in &cases[1..] {
        let name = case.get("name").and_then(Value::as_str).expect("a name");
        let installed_now = case.get("installedNow") == Some(&Value::Bool(true));
        if let Some(answer) = case.get("answer") {
            let installed = case.get("installed") == Some(&Value::Bool(true));
            let free = case.get("free").and_then(Value::as_f64).map(|f| f as u64);
            let point = case.get("point").map(|p| match p {
                Value::Arr(xy) => [xy[0].as_f64().expect("x"), xy[1].as_f64().expect("y")],
                _ => panic!("{name}: a point"),
            });
            let model = case.get("model").and_then(Value::as_str).unwrap_or(BG_MODELS[0]);
            let picture = unhex(case.get("picture").and_then(Value::as_str).expect("a picture"));
            assert_eq!(installed, installed_now, "{name}");
            let got = check_request(installed_now, false, free, &picture, model, point).expect_err(name);
            assert_eq!(Some(got.message.as_str()), answer.get("message").and_then(Value::as_str), "{name}");
            assert_eq!(got.status.map(f64::from), answer.get("statusCode").and_then(Value::as_f64), "{name}");
            assert_eq!(got.code, answer.get("code").and_then(Value::as_str), "{name}");
            // The remover itself answers the same, from a folder set up as the case says.
            let dir = folder(installed);
            let r = remover(&dir, free, fake(None));
            assert_eq!(r.status().installed, installed_now, "{name}");
            assert_eq!(r.remove(&picture, model, point, false).expect_err(name), got, "{name}");
            assert!(calls(&r).is_empty(), "{name}: no program started");
            let _ = fs::remove_dir_all(dir);
            refusals += 1;
        } else {
            // "runner only" / "python only": installed needs both.
            let dir = folder(false);
            if name == "runner only" {
                fs::write(dir.join("runner.py"), "").expect("runner");
            } else {
                let python = PathBuf::from(python_path(&dir.to_string_lossy(), cfg!(windows)));
                fs::create_dir_all(python.parent().expect("a parent")).expect("venv");
                fs::write(python, "").expect("python");
            }
            assert_eq!(remover(&dir, None, fake(None)).status().installed, installed_now, "{name}");
            let _ = fs::remove_dir_all(dir);
        }
    }
    assert_eq!(refusals, 17);
}

#[test]
fn a_valid_request_runs_the_runner_and_cleans_up() {
    let dir = folder(true);
    let r = remover(&dir, Some(3 * 1024 * 1024 * 1024), fake(None));
    let png = [0x89, b'P', b'N', b'G', 1, 2];
    let out = r.remove(&png, "sam", Some([10.0, 20.0]), true).expect("a cut-out");
    assert_eq!(out, b"CUTOUT");
    let calls = calls(&r);
    assert_eq!(calls.len(), 1);
    let json = Value::parse(calls[0].1.last().expect("an argument")).expect("JSON");
    assert_eq!(json.get("model").and_then(Value::as_str), Some("sam"));
    assert!(json.write().contains(r#""point":[10,20],"mask":true}"#));
    assert_eq!(fs::read_dir(dir.join("work")).expect("work").count(), 0, "the work folder is gone");
    assert_eq!(r.status().message.as_deref(), Some("Done."));
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn a_bad_point_is_dropped_and_a_failed_run_is_kept_as_an_error() {
    let png = [0xff, 0xd8, 0xff, 0xe0];
    assert_eq!(check_request(true, false, None, &png, "isnet-general-use", Some([1.5, 2.0])).expect("ok").point, None);
    assert_eq!(check_request(true, false, None, &png, "isnet-general-use", Some([100_000.0, 2.0])).expect("ok").point, None);
    assert_eq!(check_request(true, false, None, &png, "isnet-general-use", Some([0.0, 99_999.0])).expect("ok").point, Some([0, 99_999]));
    assert_eq!(check_request(true, true, None, &png, "x", None).expect_err("busy").message, "The background remover is busy; try again in a moment.");
    let dir = folder(true);
    let r = remover(&dir, None, fake(Some("python stopped (code 1); see the log.")));
    let e = r.remove(&png, BG_MODELS[0], None, false).expect_err("it fails");
    assert_eq!((e.status, e.message.as_str()), (None, "python stopped (code 1); see the log."));
    let state = r.status();
    assert_eq!((state.phase, state.log.as_slice()), (Some("error"), &["fake line".to_string()][..]));
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn the_install_runs_its_steps_in_order_with_the_runner_written() {
    let dir = folder(false);
    let r = remover(&dir, None, fake(None));
    r.install();
    let calls = calls(&r);
    let text = dir.to_string_lossy().into_owned();
    let want = install_steps(&text, "uv", cfg!(windows), false);
    assert_eq!(calls.len(), want.len() + 1);
    assert_eq!(&calls[..want.len()], &want[..]);
    assert_eq!(calls[0].1[..4], ["venv", "--python", "3.11", "--seed"]);
    assert_eq!(fs::read_to_string(dir.join("runner.py")).expect("runner"), RUNNER);
    assert!(!dir.join("work").join("warm").exists());
    let state = r.status();
    assert_eq!((state.phase, state.message.as_deref()), (None, Some("Ready.")));
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn a_failed_install_says_why_and_the_texts_are_exact() {
    let dir = folder(false);
    let r = remover(&dir, None, fake(Some(&stopped_message("C:\\tools\\uv.exe", Some(2)))));
    r.install();
    let state = r.status();
    assert_eq!((state.phase, state.message.as_deref()), (Some("error"), Some("uv.exe stopped (code 2); see the log.")));
    assert!(!state.installed);
    assert_eq!(stopped_message("/bin/uv", None), "uv stopped (code null); see the log.");
    assert!(gpu_full_message(1_610_612_736).contains("(1.5 GB free;"));
    assert_eq!(runner_args("m", "a", "b", None, false), r#"{"model":"m","in":"a","out":"b"}"#);
    let _ = fs::remove_dir_all(dir);
}
