//! The owner lock around the seated task engine (TR11): the two owners, a stale record, a restart, the way back to the
//! app with no task lost, and the GitHub sign-in token that is only ever in memory.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kesher_core::group_lock::{holder, GroupLock, Owner, Refused};
use kesher_core::json::Value;
use kesher_core::tasks::app_link::AppLink;
use kesher_core::tasks::engine::{Agents, AppGit, AppHost, Host, Seat};
use kesher_core::tasks::engine_api::{Call, Engine};
#[cfg(unix)]
use kesher_core::tasks::worktree::Git;

const CHOSEN: &str = r#"{"settings":{"enabled":false,"engine":"kesherd"}}"#;
const BACK: &str = r#"{"settings":{"enabled":false,"engine":"app"}}"#;
const QUEUE: &str = r#"{"tasks":[{"id":"c-20261226-01","title":"made up","status":"waiting","runBy":"codex","addedAt":1}],"today":{"date":"","used":0}}"#;

fn folder(name: &str) -> PathBuf {
    let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
    let dir = std::env::temp_dir().join(format!("kesherd-task-owner-{name}-{}-{nanos}", std::process::id()));
    fs::create_dir_all(&dir).unwrap();
    dir
}

struct Kesherd {
    app: &'static AppLink,
    host: Arc<AppHost>,
    seat: Arc<Seat>,
}

fn kesherd(data: &Path, copy: &str) -> Kesherd {
    let app: &'static AppLink = Box::leak(Box::default());
    app.set_copy(Value::parse(copy).unwrap());
    let host = Arc::new(AppHost::seated(app, None, data));
    let seat = Seat::new(app, host.clone(), Arc::new(AppGit(app)), data);
    Kesherd { app, host, seat }
}

impl Kesherd {
    fn copy(&self, copy: &str) {
        self.app.set_copy(Value::parse(copy).unwrap());
    }

    fn state(&self) -> Result<Value, u16> {
        self.seat.call(Call::State { here: true, tz: None }).map_err(|r| r.code)
    }
}

fn ids(data: &Path) -> Vec<String> {
    let file = Value::parse(&fs::read_to_string(data.join("task-inbox.json")).unwrap()).unwrap();
    let Some(Value::Arr(tasks)) = file.get("tasks") else { panic!("no tasks") };
    tasks.iter().filter_map(|t| t.get("id").and_then(Value::as_str).map(str::to_string)).collect()
}

#[test]
fn a_living_app_keeps_the_inbox_and_kesherd_keeps_it_from_the_app() {
    let data = folder("two");
    let store = data.join("task-inbox.json");
    fs::write(&store, QUEUE).unwrap();
    let app_side = GroupLock::claim(&store, Owner::App).unwrap();
    let k = kesherd(&data, CHOSEN);
    // The app holds it: kesherd reads nothing, writes nothing and starts nothing.
    assert_eq!(k.state(), Err(503));
    assert!(k.seat.started().is_none() && k.host.begin_run().is_none());
    assert_eq!(fs::read_to_string(&store).unwrap(), QUEUE);
    drop(app_side);
    assert!(k.state().is_ok());
    assert_eq!(holder(&store).unwrap().unwrap().owner, Owner::Kesherd);
    assert!(matches!(GroupLock::claim(&store, Owner::App), Err(Refused::Held(h)) if h.owner == Owner::Kesherd));
    assert!(k.host.begin_run().is_some());
    fs::remove_dir_all(&data).unwrap();
}

#[test]
fn the_claim_list_name_is_the_one_the_app_sends() {
    let data = folder("claim-name");
    let k = kesherd(&data, CHOSEN);
    assert_eq!(k.host.claim_holder(), None);
    k.copy(r#"{"claimHolder":"pc-0a1b2c3d","settings":{"enabled":false,"engine":"kesherd"}}"#);
    assert_eq!(k.host.claim_holder().as_deref(), Some("pc-0a1b2c3d"));
    fs::remove_dir_all(&data).unwrap();
}

#[test]
fn a_record_of_a_process_that_is_gone_is_taken_over() {
    let data = folder("stale");
    let store = data.join("task-inbox.json");
    fs::write(&store, QUEUE).unwrap();
    let dead = r#"{"owner":"app","pid":4294967000,"at":1,"token":"made-up"}"#;
    fs::write(data.join("task-inbox.json.engine.7"), dead).unwrap();
    let k = kesherd(&data, CHOSEN);
    assert!(k.state().is_ok());
    assert_eq!(holder(&store).unwrap().unwrap().owner, Owner::Kesherd);
    fs::remove_dir_all(&data).unwrap();
}

#[test]
fn handed_back_it_lets_go_only_after_the_last_run_and_loses_no_task() {
    let data = folder("back");
    let store = data.join("task-inbox.json");
    fs::write(&store, QUEUE).unwrap();
    let k = kesherd(&data, CHOSEN);
    assert!(k.state().is_ok());
    let run = k.host.begin_run().expect("a run under the lock");

    k.copy(BACK);
    // Nothing new starts, the live run can still be seen, and the lock stays with it.
    assert!(k.host.begin_run().is_none());
    k.seat.tick();
    assert!(k.state().is_ok());
    assert!(matches!(GroupLock::claim(&store, Owner::App), Err(Refused::Held(_))));

    drop(run);
    k.seat.tick();
    assert!(k.seat.started().is_none());
    assert_eq!(k.state(), Err(503));
    let app_side = GroupLock::claim(&store, Owner::App).unwrap();
    assert_eq!(ids(&data), ["c-20261226-01"]);

    // Chosen again while the app still has it: refused until the app gives it up.
    k.copy(CHOSEN);
    assert_eq!(k.state(), Err(503));
    drop(app_side);
    assert!(k.state().is_ok());
    assert_eq!(ids(&data), ["c-20261226-01"]);
    fs::remove_dir_all(&data).unwrap();
}

#[test]
fn a_restarted_app_finds_the_same_engine_and_a_restarted_kesherd_takes_the_lock_again() {
    let data = folder("restart");
    let store = data.join("task-inbox.json");
    fs::write(&store, QUEUE).unwrap();
    let k = kesherd(&data, CHOSEN);
    assert!(k.state().is_ok());
    // The app restarts: it says goodbye, then hello with the same setting.
    k.app.exchange(&Value::parse(r#"{"bye":true}"#).unwrap(), Duration::ZERO);
    k.app.exchange(&Value::parse(r#"{"hello":true}"#).unwrap(), Duration::ZERO);
    k.seat.tick();
    assert!(k.state().is_ok());
    assert_eq!(holder(&store).unwrap().unwrap().owner, Owner::Kesherd);
    // kesherd restarts (the old seat is gone).
    drop(k);
    let again = kesherd(&data, CHOSEN);
    assert!(again.state().is_ok());
    assert_eq!(ids(&data), ["c-20261226-01"]);
    fs::remove_dir_all(&data).unwrap();
}

/// The token is in the environment of git's network commands while the app is there, and in no file.
#[cfg(unix)]
#[test]
fn the_sign_in_token_reaches_only_network_git_and_is_never_written() {
    const TOKEN: &str = "gho_made-up-for-this-test";
    let data = folder("token");
    let repo = data.join("repo");
    fs::create_dir_all(&repo).unwrap();
    let app: &'static AppLink = Box::leak(Box::default());
    let git = AppGit(app);
    let limit = Duration::from_secs(30);
    assert!(git.run(&repo, &["init", "--quiet", "--bare"], limit).ok());
    let seen = data.join("seen");
    // The variable that holds the token, anchored: git also copies its `-c` arguments into the environment.
    let held = format!("^KESHER_GITHUB_TOKEN={TOKEN}$");
    let spy = format!("--upload-pack=env | grep -c '{held}' >'{}'; git-upload-pack", seen.display());
    let look = || {
        assert!(git.run(&repo, &["ls-remote", &spy, "."], limit).ok());
        fs::read_to_string(&seen).unwrap().trim().to_string()
    };
    assert_eq!(look(), "0", "no app, no token");
    app.exchange(&Value::parse(&format!(r#"{{"github":"{TOKEN}"}}"#)).unwrap(), Duration::ZERO);
    assert_eq!(look(), "1");
    let other = git.run(&repo, &["-c", &format!("alias.spy=!env | grep -c '{held}'; true"), "spy"], limit);
    assert_eq!(other.stdout.trim(), "0", "not a network command");
    app.exchange(&Value::parse(r#"{"bye":true}"#).unwrap(), Duration::ZERO);
    assert_eq!(look(), "0", "the app closed");
    for entry in fs::read_dir(&data).unwrap().chain(fs::read_dir(&repo).unwrap()) {
        let path = entry.unwrap().path();
        if path.is_file() {
            assert!(!fs::read(&path).unwrap().windows(TOKEN.len()).any(|w| w == TOKEN.as_bytes()), "{}", path.display());
        }
    }
    fs::remove_dir_all(&data).unwrap();
}
