//! Seating the task engine: with nothing asked for, nothing is seated, read or run. A test program of its own, because
//! the seat behind the routes is the process's.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_core::json::Value;
use kesher_core::tasks::app_link::AppLink;
use kesher_core::tasks::engine::{take_seat, Agents, AppHost, Host, Seat};
use kesher_core::tasks::engine_api::{seated, Call, Engine};
use kesher_core::tasks::worktree::SystemGit;

fn folder() -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("kesherd-task-seating-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn state() -> Call {
    Call::State { here: true, tz: None }
}

#[test]
fn by_default_nothing_is_seated_or_runs() {
    assert!(seated().is_none(), "nothing seats itself");
    let data = folder();
    // A queue file with a task a stopped engine left running: starting an engine would rewrite it.
    let left = r#"{"tasks":[{"id":"c-20261226-01","status":"running","runBy":"codex"}],"today":{"date":"","used":0}}"#;
    fs::write(data.join("task-inbox.json"), left).unwrap();
    let app: &'static AppLink = Box::leak(Box::default());
    let host = Arc::new(AppHost::seated(app, None, &data));
    let seat = Seat::new(app, host.clone(), Arc::new(SystemGit::default()), &data);
    take_seat(&seat, Duration::from_millis(5));
    // The app's copy as it is by default, and with the setting saying the app.
    for copy in ["", r#"{"settings":{"enabled":true}}"#, r#"{"settings":{"enabled":true,"engine":"app"}}"#] {
        if let Some(copy) = Value::parse(copy) {
            app.set_copy(copy);
        }
        for call in [state(), Call::Settings { here: true, tz: None }, Call::Run { id: "c-20261226-01".into(), here: true }, Call::Sync { fresh: true }] {
            assert_eq!(seated().unwrap().call(call).unwrap_err().code, 503, "{copy}");
        }
        assert_eq!(host.settings().write(), "{}", "{copy}");
        std::thread::sleep(Duration::from_millis(30));
        seat.tick();
        assert!(seat.started().is_none(), "{copy}");
    }
    assert_eq!(fs::read_to_string(data.join("task-inbox.json")).unwrap(), left);
    assert_eq!(fs::read_dir(&data).unwrap().count(), 1, "nothing else is made: no owner record either");

    // Chosen: the first call starts the engine, which recovers the file. Handed back: only looking and Stop.
    app.set_copy(Value::parse(r#"{"settings":{"engine":"kesherd"}}"#).unwrap());
    assert!(seat.call(state()).is_ok());
    assert!(seat.started().is_some());
    assert_ne!(fs::read_to_string(data.join("task-inbox.json")).unwrap(), left);
    app.set_copy(Value::parse(r#"{"settings":{"enabled":true,"engine":"app"}}"#).unwrap());
    assert_eq!(seat.call(Call::Sync { fresh: true }).unwrap_err().code, 503);
    // No run is alive, so the next turn gives the inbox up.
    seat.tick();
    assert!(seat.started().is_none());
    assert_eq!(seat.call(state()).unwrap_err().code, 503);
    // No app is connected: no board and no coder.
    assert!(host.board().is_none() && host.coder().is_none());
    // The engine's last write can still be landing when the seat is given up.
    let gone = (0..50).any(|_| {
        std::thread::sleep(Duration::from_millis(20));
        fs::remove_dir_all(&data).is_ok()
    });
    assert!(gone, "{}", data.display());
}
