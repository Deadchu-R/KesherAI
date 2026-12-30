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

#[test]
fn the_list_is_read_and_changed_while_a_run_goes_on_and_nothing_is_written_after_a_hand_back() {
    use std::sync::atomic::AtomicBool;
    static OURS: AtomicBool = AtomicBool::new(true);
    let data = folder("shared");
    let app = quiet_app();
    let desk = SharedRoutines::new(&data, Arc::new(app.clone()), || OURS.load(Ordering::SeqCst));
    let routine = |name: &str| Value::parse(&format!(r#"{{"name":"{name}","schedule":{{"kind":"every","minutes":60}},"action":{{"type":"prompt","prompt":"look"}}}}"#)).unwrap();
    let id = |v: &Value| v.get("id").and_then(Value::as_str).unwrap().to_string();
    let first = id(&desk.save(&routine("one")).unwrap());
    // A run started before the routine is deleted: it stays deleted.
    let job = {
        let mut state = desk.state();
        let runner = state.1.as_mut().unwrap();
        runner.keeper.run_now(&first, "");
        runner.keeper.jobs().remove(0)
    };
    desk.remove(&first).unwrap();
    desk.perform(0, job);
    assert!(!std::fs::read_to_string(data.join("routines.json")).unwrap().contains(&first));
    // A run that ends after the hand-back writes nothing.
    let second = id(&desk.save(&routine("two")).unwrap());
    let job = {
        let mut state = desk.state();
        let runner = state.1.as_mut().unwrap();
        runner.keeper.run_now(&second, "");
        runner.keeper.jobs().remove(0)
    };
    OURS.store(false, Ordering::SeqCst);
    desk.tick();
    let before = std::fs::read_to_string(data.join("routines.json")).unwrap();
    desk.perform(0, job);
    assert_eq!(std::fs::read_to_string(data.join("routines.json")).unwrap(), before);
    let _ = std::fs::remove_dir_all(data);
}
