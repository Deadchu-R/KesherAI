//! Every start of a load against the ones recorded from the TypeScript, over the made-up engine.

use std::sync::Arc;

use super::*;
use crate::engines::llama_server::fake::{FakeEngine, Mood};
use crate::json::Value;

const RECORDING: &str = include_str!("../../tests/fixtures/llama-load-argv.jsonl");

fn text<'a>(case: &'a Value, key: &str) -> Option<&'a str> {
    case.get(key).and_then(Value::as_str)
}

fn number(case: &Value, key: &str) -> Option<f64> {
    case.get(key).and_then(Value::as_f64)
}

fn flag(case: &Value, key: &str) -> Option<bool> {
    case.get(key).map(|v| *v == Value::Bool(true))
}

fn strings(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Arr(items)) => items.iter().filter_map(|i| i.as_str().map(str::to_string)).collect(),
        _ => Vec::new(),
    }
}

#[test]
fn the_starts_are_the_apps() {
    let lines: Vec<Value> = RECORDING.lines().map(|l| Value::parse(l).expect("recorded JSON")).collect();
    assert!(lines.len() >= 6);
    for line in lines {
        let case = line.get("case").expect("the case");
        let fake = Arc::new(FakeEngine::default());
        // The flags live as long as the test.
        *fake.refuses.lock().unwrap() = strings(case.get("refuses")).into_iter().map(|f| &*f.leak()).collect();
        let server = LlamaServer::new(fake.clone());
        let given = Load {
            program: "llama-server".into(),
            model: text(case, "model").expect("a model").to_string(),
            dir: "DIR".into(),
            version: text(case, "version"),
            parallel: number(case, "parallel").map_or(1, |n| n as u64),
            fit_target_mib: number(case, "fitTargetMiB").map(|n| n as u64),
            kv_type: text(case, "kvType"),
            kv_auto: Some(false),
            lookup: flag(case, "lookup"),
            ram_cache: flag(case, "ramCache"),
            kind_slots: flag(case, "kindSlots") == Some(true),
            ram_gib: 64.0,
            timeout: Duration::from_secs(10),
            ..Load::default()
        };
        load(&server, &given).ok();
        let started: Vec<Vec<String>> = fake.starts.lock().unwrap().iter().map(|argv| argv[8..].iter().map(|a| a.replace('\\', "/")).collect()).collect();
        let Some(Value::Arr(want)) = line.get("starts") else { panic!("no starts") };
        let want: Vec<Vec<String>> = want.iter().map(|w| strings(Some(w))).collect();
        assert_eq!(started, want, "{}", case.write());
    }
}

#[test]
fn a_stop_ends_the_tries() {
    let fake = Arc::new(FakeEngine::default());
    *fake.mood.lock().unwrap() = Mood::Silent;
    let server = Arc::new(LlamaServer::new(fake.clone()));
    let loading = server.clone();
    let thread = std::thread::spawn(move || load(&loading, &Load { program: "llama-server".into(), model: "m.gguf".into(), parallel: 4, timeout: Duration::from_secs(10), ..Load::default() }));
    while fake.running() == 0 {
        std::thread::sleep(Duration::from_millis(10));
    }
    server.stop("asked");
    assert!(thread.join().unwrap().is_err());
    assert_eq!(fake.starts.lock().unwrap().len(), 1);
}

#[test]
fn a_server_that_refuses_guessing_ahead_starts_without_it() {
    let fake = Arc::new(FakeEngine::default());
    *fake.refuses.lock().unwrap() = vec!["draft-mtp"];
    let server = LlamaServer::new(fake.clone());
    let given = Load { program: "llama-server".into(), model: "m.gguf".into(), version: Some("b12500"), mtp_layers: 2, timeout: Duration::from_secs(10), ..Load::default() };
    let loaded = load(&server, &given).unwrap();
    assert!(!loaded.args.contains(&"draft-mtp".to_string()));
    // "invalid argument" also blames a speed feature, so as in the app they are left out first, then the guessing.
    let starts = fake.starts.lock().unwrap();
    let has = |i: usize, flag: &str| starts[i].iter().any(|a| a == flag);
    assert_eq!(starts.len(), 3);
    assert!(has(0, "--cache-reuse") && !has(1, "--cache-reuse") && has(1, "draft-mtp") && !has(2, "draft-mtp"));
    assert!(server.view().log.iter().any(|l| l.contains("without multi-token prediction")));
}
