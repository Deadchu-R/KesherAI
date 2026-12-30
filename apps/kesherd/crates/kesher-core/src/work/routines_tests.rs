use std::sync::atomic::{AtomicU64, Ordering};

use super::super::app_calls::fake::FakeApp;
use super::*;

static NOW: AtomicU64 = AtomicU64::new(0);

fn clock() -> f64 {
    NOW.load(Ordering::SeqCst) as f64
}

fn pass(ms: u64) {
    NOW.fetch_add(ms, Ordering::SeqCst);
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-work-routines-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn runner(data: &Path, app: &FakeApp) -> RoutineRunner {
    let app = Arc::new(app.clone());
    RoutineRunner::with(data, app.clone(), RoutineHost { app, clock }, false)
}

fn quiet_app() -> FakeApp {
    let app = FakeApp::default();
    app.answer("routine.state", r#"{"busy":false,"draining":false,"localHeld":false}"#);
    app.answer("routine.prompt", r##"{"ok":true,"message":"made-up answer","link":"#/c/x1"}"##);
    app
}

/// The clock is shared, so these run as one test.
#[test]
fn routines_run_through_the_app() {
    NOW.store(1_800_000_000_000, Ordering::SeqCst);
    let data = folder("run");
    let watched = folder("watched");
    let saved = format!(
        r#"[{{"id":"e1","name":"Made up","enabled":true,"notify":true,"telegram":true,"schedule":{{"kind":"every","minutes":30}},"action":{{"type":"prompt","prompt":"look"}},"other":"kept"}},
{{"id":"f1","name":"Folder","enabled":true,"notify":false,"schedule":{{"kind":"folder","path":{}}},"action":{{"type":"prompt","prompt":"sort"}}}}]"#,
        Value::text(watched.to_str().unwrap()).write()
    );
    let file = data.join("routines.json");
    std::fs::write(&file, &saved).unwrap();

    let app = quiet_app();
    app.0.lock().unwrap().closed = true;
    let mut runner = runner(&data, &app);
    runner.tick().unwrap();
    assert!(app.asked().is_empty(), "no app: nothing runs");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), saved);

    app.0.lock().unwrap().closed = false;
    runner.tick().unwrap();
    pass(31 * 60_000);
    runner.tick().unwrap();
    assert!(app.asked().contains(&"routine.prompt".to_string()));
    let told = app.told();
    assert!(told.iter().any(|t| t.0 == "notify" && t.1.get("body").and_then(Value::as_str) == Some("made-up answer")));
    assert!(told.iter().any(|t| t.0 == "routine.telegram"));
    let now = std::fs::read_to_string(&file).unwrap();
    assert!(now.contains(r#""other": "kept""#) && now.contains(r#""lastStatus": "done""#), "{now}");

    // A change in the folder runs its routine after 20 quiet seconds, with the name.
    std::fs::write(watched.join("made-up.txt"), "x").unwrap();
    runner.tick().unwrap();
    let before = app.asked().iter().filter(|n| *n == "routine.prompt").count();
    pass(SETTLE_MS as u64 + 1);
    runner.tick().unwrap();
    let asked = app.0.lock().unwrap().asked.clone();
    let prompts: Vec<_> = asked.iter().filter(|a| a.0 == "routine.prompt").collect();
    assert_eq!(prompts.len(), before + 1);
    assert!(prompts.last().unwrap().1.write().contains("made-up.txt"));

    // Another writer's change is read, not written over.
    let edited = std::fs::read_to_string(&file).unwrap().replace("\"Made up\"", "\"Renamed by the app\"");
    std::fs::write(&file, &edited).unwrap();
    pass(31 * 60_000);
    runner.tick().unwrap();
    assert!(std::fs::read_to_string(&file).unwrap().contains("Renamed by the app"));

    // A file that cannot be read stops the keeper and stays.
    std::fs::write(&file, "[{").unwrap();
    assert!(runner.tick().is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "[{");
    std::fs::remove_dir_all(&data).unwrap();
    std::fs::remove_dir_all(&watched).unwrap();
}

#[test]
fn an_unanswered_state_holds_and_a_long_text_stays_out_of_the_note() {
    let app = FakeApp::default();
    let mut host = RoutineHost::new(Arc::new(app.clone()));
    assert!(host.busy() && host.draining() && host.local_held(None));
    host.notify("t", &"a".repeat(81), "#/x");
    assert_eq!(app.told()[0].1.get("body").and_then(Value::as_str), Some("Done — open KesherAI to read it."));
    assert!(host.page_text("https://example.test/").is_none(), "a call the app does not answer is no page error");
    assert!(host.run_prompt("n", "p", None, None, false, None).is_err());
}
