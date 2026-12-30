use super::super::app_calls::fake::FakeApp;
use super::*;

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-work-batch-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("config.json"), r#"{"providers":[{"id":"a","type":"anthropic","apiKey":"enc:v1:made-up-sealed"}]}"#).unwrap();
    dir
}

const QUEUE: &str = r#"{"tasks":[{"id":"r1","title":"Made-up topic","goal":"Compare two things","kind":"research","status":"waiting","runBy":"local","extra":{"sealed":"enc:v1:abc"}},{"id":"c1","title":"Code","status":"queued"}],"today":{"date":"2026-12-30","used":1}}"#;

fn app() -> FakeApp {
    let app = FakeApp::default();
    app.0.lock().unwrap().copy = Value::parse(r#"{"settings":{"enabled":true,"batchApi":true},"lang":"en","me":{"username":"someone"}}"#);
    app.answer("batch.create", r#""msgbatch_made_up""#);
    app
}

#[test]
fn a_research_task_is_sent_and_its_answer_becomes_its_report() {
    let data = folder("round");
    let file = data.join("task-inbox.json");
    std::fs::write(&file, QUEUE).unwrap();
    let app = app();
    let mut batches = BatchLoop::new(&data, Arc::new(app.clone()));
    assert!(batches.tick().unwrap());
    let sent = std::fs::read_to_string(&file).unwrap();
    assert!(sent.contains(r#""status":"waiting-batch""#) && sent.contains("msgbatch_made_up"), "{sent}");
    assert!(sent.contains(r#""extra":{"sealed":"enc:v1:abc"}"#) && sent.contains(r#"{"id":"c1","title":"Code","status":"queued"}"#), "{sent}");

    app.answer("batch.poll", r##"{"state":"ended","results":[{"id":"r1","ok":true,"text":"# Made-up report","inputTokens":10,"outputTokens":20}]}"##);
    assert!(batches.tick().unwrap());
    let done = std::fs::read_to_string(&file).unwrap();
    assert!(done.contains(r#""status":"done""#) && done.contains("Made-up report") && done.contains(r#""batchTokens":30"#), "{done}");
    assert!(done.contains(r#""open":[]"#) && !done.contains("enc:v1:made-up"), "{done}");
    let told = app.told();
    assert!(told.iter().any(|t| t.0 == "saveReport" && t.1.get("name").and_then(Value::as_str).is_some_and(|n| n.ends_with("-r1"))));
    assert!(told.iter().any(|t| t.0 == "notify"));
    std::fs::remove_dir_all(&data).unwrap();
}

#[test]
fn nothing_is_sent_without_the_setting_the_app_or_the_names_to_look_for() {
    let data = folder("off");
    let file = data.join("task-inbox.json");
    std::fs::write(&file, QUEUE).unwrap();
    for copy in [r#"{"settings":{"enabled":true},"me":{}}"#, r#"{"settings":{"enabled":true,"batchApi":true,"paused":true},"me":{}}"#, r#"{"settings":{"enabled":true,"batchApi":true}}"#] {
        let app = app();
        app.0.lock().unwrap().copy = Value::parse(copy);
        assert!(!BatchLoop::new(&data, Arc::new(app.clone())).tick().unwrap());
        assert!(app.asked().is_empty(), "{copy}");
    }
    let app = app();
    app.0.lock().unwrap().closed = true;
    assert!(!BatchLoop::new(&data, Arc::new(app)).tick().unwrap());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), QUEUE);
    std::fs::remove_dir_all(&data).unwrap();
}

#[test]
fn a_failed_send_leaves_the_task_waiting_and_a_damaged_file_stays() {
    let data = folder("fail");
    let file = data.join("task-inbox.json");
    std::fs::write(&file, QUEUE).unwrap();
    let app = app();
    app.0.lock().unwrap().answers.remove("batch.create");
    let mut batches = BatchLoop::new(&data, Arc::new(app.clone()));
    batches.tick().unwrap();
    let after = std::fs::read_to_string(&file).unwrap();
    assert!(after.contains(r#""status":"waiting""#) && after.contains("lastError") && !after.contains("waiting-batch"), "{after}");

    std::fs::write(&file, r#"{"tasks":["#).unwrap();
    assert!(batches.tick().is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"tasks":["#);
    std::fs::remove_dir_all(&data).unwrap();
}

#[test]
fn another_writers_move_of_a_task_stays() {
    let was = Value::parse(r#"{"id":"a","status":"waiting-batch","note":"n"}"#).unwrap();
    let mine = Value::parse(r#"{"id":"a","status":"done","summary":"s"}"#).unwrap();
    let mut moved = Value::parse(r#"{"id":"a","status":"skipped"}"#).unwrap();
    merge(&mut moved, &was, &mine, 5.0);
    assert_eq!(moved.write(), r#"{"id":"a","status":"skipped"}"#);
    let mut newest = Value::parse(r#"{"id":"a","status":"waiting-batch","note":"n","priority":"high"}"#).unwrap();
    merge(&mut newest, &was, &mine, 5.0);
    assert_eq!(newest.write(), r#"{"id":"a","status":"done","priority":"high","summary":"s","updatedAt":5}"#);
}
