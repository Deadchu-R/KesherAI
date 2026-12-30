//! The scheduler (WORK_PARTS TR2) against the TR0 recordings of today's runner (tools/identity/fixtures/inbox/*.json),
//! with a fake clock and a fake engine: the tasks are added with TR3's `State::add`, each `Start` takes the scenario's
//! next scripted run, and after every step each task's `status runBy`, its open asks, the lines and a refusal's words
//! are the recording's. The last tests cover what the recordings do not: the hours, the day caps and the timers.

use std::collections::VecDeque;
use std::path::PathBuf;

use kesher_core::json::Value;
use kesher_core::tasks::api::{QueueExecutor, TaskLines};
use kesher_core::tasks::failover;
use kesher_core::tasks::gate::RunDecision;
use kesher_core::tasks::queue_file::QueueFile;
use kesher_core::tasks::schedule::*;
use kesher_core::tasks::state::{NewTask, Refusal, State};

/// The scenarios' clock: 2026-12-26 10:00 UTC.
const T0: f64 = 1_798_279_200_000.0;

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

fn yes(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

struct Engine {
    name: &'static str,
    scenario: Value,
    dir: PathBuf,
    file: QueueFile,
    scheduler: Scheduler,
    settings: Vec<(String, Value)>,
    now: f64,
    agy: VecDeque<Value>,
    claude: VecDeque<Value>,
    codex: VecDeque<Value>,
    checks: VecDeque<Value>,
    /// The run that stays going until a Stop, an answer or a restart.
    going: Option<String>,
    /// The one step ask of a held run.
    asking: bool,
    /// The task the next Start holds at a step ask.
    ask_step: bool,
}

impl Engine {
    fn new(name: &'static str) -> Engine {
        let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../tools/identity/fixtures/inbox").join(format!("{name}.json"));
        let scenario = Value::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
        let dir = std::env::temp_dir().join(format!("kesherd-task-schedule-{name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut settings = vec![("enabled".to_string(), Value::Bool(true)), ("repo".into(), Value::text("repo")), ("dailyCap".into(), Value::number(10.0))];
        for (k, v) in members(scenario.get("settings")) {
            settings.retain(|(key, _)| key != k);
            settings.push((k.clone(), v.clone()));
        }
        let turns = |v: Option<&Value>| items(v).iter().cloned().collect();
        Engine {
            name,
            file: QueueFile::in_folder(&dir),
            dir,
            scheduler: Scheduler::new(),
            settings,
            now: T0,
            agy: turns(scenario.get("agy").and_then(|a| a.get("turns"))),
            claude: turns(scenario.get("claude")),
            codex: turns(scenario.get("codex")),
            checks: turns(scenario.get("checks")),
            going: None,
            asking: false,
            ask_step: false,
            scenario,
        }
    }

    fn settings(&self) -> Settings {
        Settings::from_value(&Value::Obj(self.settings.clone()))
    }

    fn facts(&self) -> Facts {
        let signed_in = Check { installed: true, logged_in: Some(true), account: "subscription".into() };
        Facts {
            now: self.now,
            agy_by_itself: self.scenario.get("deps").is_some_and(|d| yes(d, "agyByItself")),
            // An agent is there only when the scenario scripts it.
            claude: self.scenario.get("claude").map(|_| Some(signed_in.clone())),
            codex: self.scenario.get("codex").map(|_| Some(signed_in)),
            username: Some("tester".into()),
            approval_ms: self.scenario.get("deps").and_then(|d| d.get("approvalMs")).and_then(Value::as_f64).map(|x| x as u64),
            ..Facts::default()
        }
    }

    fn change<R>(&mut self, f: impl FnOnce(&mut Scheduler, &mut State, &Settings, &Facts) -> Result<R, Refusal>) -> Result<R, Refusal> {
        let (s, facts, now) = (self.settings(), self.facts(), self.now);
        let scheduler = &mut self.scheduler;
        self.file.transact(now, |st| f(scheduler, st, &s, &facts))
    }

    fn task(&mut self, id: &str) -> Value {
        let mut out = Value::Null;
        self.change(|_, st, _, _| {
            out = st.tasks().iter().find(|t| word(t, "id") == id).cloned().unwrap_or(Value::Null);
            Ok(())
        })
        .unwrap();
        out
    }

    /// The scenario's task files, as the runner's `parseTaskFile` and `enqueue` add them.
    fn add_tasks(&mut self) {
        for t in self.scenario.get("tasks").cloned().iter().flat_map(|a| items(Some(a)).to_vec()) {
            let (id, run_by) = (word(&t, "id").to_string(), word(&t, "executor").to_string());
            let goal = Some(word(&t, "goal")).filter(|g| !g.is_empty()).unwrap_or("Add a \"Clear all\" button.");
            let spec = Value::Obj(vec![
                ("id".into(), Value::text(&id)),
                ("title".into(), Value::text(format!("Add a clear button {id}"))),
                ("executor".into(), Value::text(&run_by)),
                ("risk".into(), Value::text("medium")),
                ("from".into(), Value::text("claude")),
                ("allowedPaths".into(), Value::Arr(vec![Value::text("apps/**")])),
                ("check".into(), Value::text("git status")),
                ("maxFiles".into(), Value::number(5.0)),
                ("goal".into(), Value::text(goal)),
                ("acceptance".into(), Value::text("The button empties the list.")),
                ("category".into(), Value::text("future")),
            ]);
            // The runner marks a task with the word "login" in its goal; it then waits for a tap.
            let marked = goal.contains("login");
            let mark = Value::Obj(vec![
                ("level".into(), Value::text(if marked { "sensitive" } else { "clean" })),
                ("reasons".into(), Value::Arr(if marked { vec![Value::text("word: login")] } else { Vec::new() })),
            ]);
            self.change(|sched, st, s, f| {
                if st.tasks().iter().any(|x| word(x, "id") == id) {
                    return Ok(());
                }
                st.add(NewTask { spec: &spec, sensitivity: mark, run_by: &run_by, held: false, board_id: None, ask_run: s.claude.ask_run, note: None }, f.now)?;
                if run_by == "antigravity" || (run_by == "claude" && s.claude.ask_run) {
                    sched.make_ask(st, s, f, &id, None, false);
                }
                Ok(())
            })
            .unwrap();
        }
    }

    /// Carries out what the scheduler asked, until nothing is left.
    fn drain(&mut self) {
        loop {
            let actions = self.scheduler.take_actions();
            if actions.is_empty() {
                return;
            }
            for action in actions {
                match action {
                    Action::Start { id, run_by, .. } => self.start(&id, &run_by),
                    Action::Failover => self.failover(),
                    _ => {}
                }
            }
        }
    }

    fn failover(&mut self) {
        self.change(|sched, st, s, f| {
            sched.quota_failover(st, s, f, &Rooms::default(), &failover::Settings { enabled: true, ..Default::default() });
            Ok(())
        })
        .unwrap();
    }

    fn start(&mut self, id: &str, run_by: &str) {
        let branch = format!("{run_by}/{id}");
        self.change(|sched, st, _, f| {
            sched.began(st, id, &Began { branch, base_sha: "base".into(), ..Began::default() }, f.now);
            Ok(())
        })
        .unwrap();
        match run_by {
            "antigravity" => {
                let turn = self.agy.pop_front().expect("an agy turn");
                if yes(&turn, "hang") {
                    self.going = Some(id.into());
                } else if self.ask_step && !items(turn.get("permissions")).is_empty() {
                    self.going = Some(id.into());
                    self.asking = true;
                } else {
                    self.agy_end(id, &turn);
                }
            }
            "claude" => {
                let run = self.claude.pop_front().expect("a Claude run");
                let until = run.get("end").and_then(|e| e.get("limit")).and_then(|l| l.get("until")).and_then(Value::as_f64);
                if let Some(until) = until {
                    self.change(|sched, st, _, f| {
                        sched.usage_limit(st, "claude", until, f.now);
                        Ok(())
                    })
                    .unwrap();
                }
                self.end(id, if until.is_some() { "deferred-quota" } else { "done" }, None, false);
            }
            _ => {
                let run = self.codex.pop_front().expect("a Codex run");
                if yes(&run, "hang") {
                    self.going = Some(id.into());
                    return;
                }
                if run.get("end").is_some_and(|e| yes(e, "server")) {
                    self.end(id, "failed", None, true);
                    return;
                }
                let check = if self.checks.len() > 1 { self.checks.pop_front() } else { self.checks.front().cloned() };
                let failed = check.and_then(|c| c.get("code").and_then(Value::as_f64)).is_some_and(|c| c != 0.0);
                self.end(id, if failed { "partial" } else { "done" }, None, false);
            }
        }
    }

    /// One Antigravity answer. The model chain is TR13's: a quota told in the answer moves on to the next turn.
    fn agy_end(&mut self, id: &str, turn: &Value) {
        let mut answer = word(turn, "say").to_string();
        let mut error = String::new();
        let quota = answer.starts_with('⚠');
        let first_run = self.name == "agy-quota" && self.agy.len() == 3;
        if quota && first_run {
            let next = self.agy.pop_front().unwrap();
            self.quota(id, "", &answer, "Claude Opus");
            // Only the model that answered last is looked at, as in the app.
            answer = word(&next, "say").to_string();
        } else if quota {
            error = answer.clone();
        }
        let out = self.quota(id, &error, &answer, "Gemini 4 Flash");
        let note = out.then_some("Antigravity's quota ran out.");
        self.end(id, if out { "deferred-quota" } else { "done" }, note, false);
    }

    fn quota(&mut self, id: &str, error: &str, answer: &str, model: &str) -> bool {
        let mut out = false;
        self.change(|sched, st, _, f| {
            out = sched.agy_quota(st, id, error, answer, model, f.now);
            Ok(())
        })
        .unwrap();
        out
    }

    fn end(&mut self, id: &str, status: &str, note: Option<&str>, server_cut: bool) {
        self.change(|sched, st, s, f| {
            sched.write_end(st, id, status, note, f.now);
            if server_cut {
                sched.server_dropped(st, id, "Codex", f.now, |_| false);
            }
            sched.retry_later(st, s, f, id, &Rooms::default(), &failover::Settings::default());
            sched.ended(st, s, f, id);
            Ok(())
        })
        .unwrap();
        if status == "deferred-quota" {
            self.failover();
        }
    }

    /// One step of the scenario; the refusal's words and code, or "no such ask".
    fn step(&mut self, step: &Value) -> Option<(String, Option<u16>)> {
        let id = word(step, "id").to_string();
        let until = step.get("until").map(|u| word(u, "status").to_string());
        self.ask_step = until.as_deref() == Some("needs-approval");
        let refused = |r: Result<(), Refusal>| r.err().map(|e| (e.error, Some(e.code)));
        // A refused press is answered, not thrown: what it already changed on the task stays.
        let answered = |r: Result<Option<Refusal>, Refusal>| r.unwrap().map(|e| (e.error, Some(e.code)));
        let out = match word(step, "do") {
            "sync" => {
                self.add_tasks();
                refused(self.change(|sched, st, s, f| {
                    sched.wake(st, s, f);
                    Ok(())
                }))
            }
            "settings" => {
                for (k, v) in members(step.get("settings")) {
                    self.settings.retain(|(key, _)| key != k);
                    self.settings.push((k.clone(), v.clone()));
                }
                None
            }
            "advance" => {
                self.now += step.get("minutes").and_then(Value::as_f64).unwrap() * 60_000.0;
                None
            }
            "onlyThis" => refused(self.change(|_, st, _, _| st.set_only_this(&id, true))),
            "queueAdd" => answered(self.change(|sched, st, s, f| Ok(sched.queue_add(st, s, f, &id, "phone")))),
            "queueRemove" => refused(self.change(|sched, st, _, _| sched.queue_remove(st, &id))),
            "askRun" => refused(self.change(|sched, st, s, f| sched.ask_run(st, s, f, &id))),
            "run" => {
                let how = if yes(step, "here") { How::Here(true) } else { How::By { who: "phone".into(), by_itself: false } };
                answered(self.change(|sched, st, s, f| Ok(sched.run(st, s, f, &id, &how))))
            }
            "answerRun" => {
                let ask = self.task(&id).get("runAsk").map(|a| word(a, "requestId").to_string()).unwrap_or_default();
                let decision = if word(step, "decision") == "allow" { RunDecision::Allow } else { RunDecision::Deny };
                match self.change(|sched, st, s, f| sched.answer_run(st, s, f, &ask, decision, "phone")) {
                    Ok(Some(_)) => None,
                    Ok(None) => Some(("no such ask".into(), None)),
                    Err(e) => Some((e.error, Some(e.code))),
                }
            }
            // The answer to a step ask is TR6's; here it lets the held run end. A second one finds nothing.
            "answer" => {
                if std::mem::take(&mut self.asking) {
                    self.going = None;
                    let turn = Value::Obj(vec![("say".into(), Value::text("Changed apps/a.ts."))]);
                    self.agy_end(&id, &turn);
                }
                None
            }
            "stop" => {
                self.going = None;
                self.scheduler.stopped_by_user(&id);
                self.end(&id, "failed", Some("Stopped by you."), false);
                None
            }
            // The engine is killed: its memory goes, and at load a run it cut off waits again (the engine's, TR10).
            "restart" => {
                self.scheduler = Scheduler::new();
                if let Some(id) = self.going.take() {
                    self.change(|sched, st, _, f| {
                        sched.write_end(st, &id, "waiting", Some("Cut off by a restart."), f.now);
                        Ok(())
                    })
                    .unwrap();
                }
                None
            }
            other => panic!("{}: a step this test does not play: {other}", self.name),
        };
        self.drain();
        out
    }

    fn view(&mut self) -> (Vec<String>, Vec<String>) {
        let mut rows = Vec::new();
        let asking = self.asking.then(|| self.going.clone()).flatten();
        self.change(|_, st, _, _| {
            for t in st.tasks() {
                let id = word(t, "id");
                let held = asking.as_deref() == Some(id);
                let status = if held { "needs-approval" } else { word(t, "status") };
                let mark = if held { " (asks a step)" } else if t.get("runAsk").is_some() { " (asks to run)" } else { "" };
                rows.push(format!("{id}: {status} {}{mark}", word(t, "runBy")));
            }
            Ok(())
        })
        .unwrap();
        rows.sort();
        let lines = [QueueExecutor::Antigravity, QueueExecutor::Local].map(|e| self.scheduler.lines.line(e).join(","));
        (rows, lines.to_vec())
    }

    fn replay(mut self) {
        let steps = items(self.scenario.get("steps")).to_vec();
        let expect = items(self.scenario.get("expect").and_then(|e| e.get("steps"))).to_vec();
        assert_eq!(steps.len(), expect.len());
        for (i, (step, want)) in steps.iter().zip(&expect).enumerate() {
            let at = format!("{} step {i} ({})", self.name, word(step, "do"));
            let got = self.step(step);
            let refusal = match want.get("result") {
                Some(r @ Value::Obj(_)) if r.get("error").is_some() => Some((word(r, "error").to_string(), r.get("code").and_then(Value::as_f64).map(|c| c as u16))),
                Some(Value::Str(s)) if s == "no such ask" => Some((s.clone(), None)),
                _ => None,
            };
            assert_eq!(got, refusal, "{at}");
            let (rows, lines) = self.view();
            let mut wanted: Vec<String> = members(want.get("tasks")).iter().map(|(id, s)| format!("{id}: {}", s.as_str().unwrap())).collect();
            wanted.sort();
            assert_eq!(rows, wanted, "{at}");
            let wanted_lines = ["antigravity", "local"].map(|e| items(want.get("lines").and_then(|l| l.get(e))).iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","));
            assert_eq!(lines, wanted_lines, "{at}");
        }
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn antigravity_line_and_daily_cap() {
    Engine::new("agy-line-and-daily-cap").replay();
}

#[test]
fn antigravity_quota_pause() {
    Engine::new("agy-quota").replay();
}

#[test]
fn antigravity_run_tap() {
    Engine::new("agy-run-tap").replay();
}

#[test]
fn antigravity_stop_and_restart_wait() {
    Engine::new("agy-stop-and-restart-wait").replay();
}

#[test]
fn asks_that_time_out() {
    Engine::new("asks-timeout").replay();
}

#[test]
fn claude_limit_and_hand_over() {
    Engine::new("claude").replay();
}

#[test]
fn codex_lanes_and_stop() {
    Engine::new("codex").replay();
}

#[test]
fn codex_server_cut_retried() {
    Engine::new("codex-retry").replay();
}

#[test]
fn restart_with_a_task_in_line() {
    Engine::new("restart").replay();
}

#[test]
fn night_window_by_the_pcs_clock() {
    let night = Value::parse(r#"{"enabled":true,"from":"23:00","to":"08:00"}"#).unwrap();
    // 10:00 UTC is outside; 13 hours later, or on a PC 13 hours ahead, inside.
    assert!(!in_window(Some(&night), T0, 0));
    assert!(in_window(Some(&night), T0 + 13.0 * 3_600_000.0, 0));
    assert!(in_window(Some(&night), T0, 13 * 60));
    // 26.12.2026 is a Saturday (6): a Friday-only night row covers its early hours.
    let friday = Value::parse(r#"{"enabled":true,"rows":[{"enabled":true,"days":[5],"from":"23:00","to":"11:00"}]}"#).unwrap();
    assert!(in_window(Some(&friday), T0, 0));
    assert!(!in_window(Some(&friday), T0 + 3_600_000.0, 0));
    assert!(in_window(None, T0, 0));
}

#[test]
fn quick_failure_waits_and_done_does_not() {
    let run = |status: &str, ms: f64| RunEnd { started_at: T0, ended_at: T0 + ms, status: status.into() };
    assert_eq!(restart_wait(Some(&run("failed", 1000.0)), T0 + 1000.0, 90.0), 90_000.0);
    assert_eq!(restart_wait(Some(&run("done", 1000.0)), T0 + 1000.0, 90.0), 0.0);
    assert_eq!(restart_wait(Some(&run("failed", AGY_SHORT_RUN_MS)), T0 + AGY_SHORT_RUN_MS, 90.0), 0.0);
    assert_eq!(restart_wait(Some(&run("failed", 1000.0)), T0 + 1000.0, 0.0), 0.0);
}

#[test]
fn timers_follow_the_settings() {
    let settings = |text: &str| Settings::from_value(&Value::parse(text).unwrap());
    let on = settings(r#"{"enabled":true,"repo":"r","fetchMinutes":2}"#);
    let mut timers = Timers::default();
    assert!(timers.due(&on, false, T0).is_empty());
    assert_eq!(timers.next_due(), Some(T0 + LINE_TICK_MS));
    assert_eq!(timers.due(&on, false, T0 + LINE_TICK_MS), [Tick::Lines]);
    assert_eq!(timers.due(&on, true, T0 + 120_000.0), [Tick::Sync]);
    assert_eq!(timers.due(&on, true, T0 + LOOP_TICK_MS), [Tick::Sync, Tick::Loop, Tick::Space]);
    // Paused: only the free-space look goes on.
    let paused = settings(r#"{"enabled":true,"paused":true,"repo":"r"}"#);
    assert_eq!(timers.due(&paused, true, T0 + 2.0 * LOOP_TICK_MS), [Tick::Space]);
}

#[test]
fn a_quota_move_writes_what_the_app_writes() {
    let dir = std::env::temp_dir().join(format!("kesherd-task-schedule-move-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let task = r#"{"id":"c-1","title":"Sort","runBy":"antigravity","executor":"auto","status":"waiting","risk":"low","allowedPaths":["apps/**"],"sensitivity":{"level":"clean","reasons":[]},"moves":1,"movedFrom":{"from":"opencode","at":5}}"#;
    std::fs::write(dir.join("task-inbox.json"), format!(r#"{{"tasks":[{task}]}}"#)).unwrap();
    let rooms = Rooms {
        rooms: [
            ("antigravity".to_string(), failover::Room { open: false, until: Some(T0 + 3_600_000.0), ..Default::default() }),
            ("ghostcli".to_string(), failover::Room { open: true, relay: true, ..Default::default() }),
        ]
        .into(),
        left: [("ghostcli".to_string(), "3 left today".to_string())].into(),
        ..Rooms::default()
    };
    let settings = Settings::from_value(&Value::parse(r#"{"enabled":true,"repo":"r","failover":{"askFirst":false}}"#).unwrap());
    let facts = Facts { now: T0, ..Facts::default() };
    let mut scheduler = Scheduler::new();
    let moved = QueueFile::in_folder(&dir)
        .transact(T0, |st| {
            scheduler.quota_failover(st, &settings, &facts, &rooms, &failover::Settings { enabled: true, ..Default::default() });
            Ok(st.tasks()[0].clone())
        })
        .unwrap();
    assert_eq!(word(&moved, "runBy"), "ghostcli");
    assert!(Settings::from_value(&Value::parse(r#"{"enabled":true,"repo":"r"}"#).unwrap()).failover_ask_first);
    assert_eq!(word(&moved, "note"), "Moved to GhostCLI: Antigravity has no quota, GhostCLI has 3 left today. GhostCLI runs it by itself.");
    assert_eq!(word(&moved, "branch"), "gcli/c-1-sort");
    assert_eq!(moved.get("movedFrom").map(Value::write).as_deref(), Some(r#"{"from":"antigravity","at":1798279200000,"back":1798282800000,"via":["opencode"]}"#));
    assert_eq!(scheduler.take_actions(), [Action::Moved { id: "c-1".into(), from: "antigravity".into(), to: "ghostcli".into() }]);
    std::fs::remove_dir_all(dir).unwrap();
}

/// Fails every run the scheduler starts for one Antigravity task: how many started, its status and whether it asks.
fn keep_failing(name: &str, level: &str, tapped: bool, why: &str) -> (usize, String, bool) {
    let dir = std::env::temp_dir().join(format!("kesherd-task-retry-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let task = format!(r#"{{"id":"c-1","title":"Sort","runBy":"antigravity","executor":"antigravity","status":"waiting","from":"claude","risk":"low","allowedPaths":["apps/**"],"sensitivity":{{"level":"{level}","reasons":[]}}}}"#);
    std::fs::write(dir.join("task-inbox.json"), format!(r#"{{"tasks":[{task}]}}"#)).unwrap();
    let s = Settings::from_value(&Value::parse(r#"{"enabled":true,"repo":"r","dailyCap":10,"agyRestartGapSec":0}"#).unwrap());
    let f = Facts { now: T0, agy_by_itself: true, ..Facts::default() };
    let mut scheduler = Scheduler::new();
    let out = QueueFile::in_folder(&dir)
        .transact(T0, |st| {
            if tapped {
                assert!(scheduler.run(st, &s, &f, "c-1", &How::Here(true)).is_none());
            } else {
                scheduler.pump_antigravity(st, &s, &f);
            }
            let mut runs = 0;
            // Bounded: an endless retry would show as ten runs.
            while runs < 10 && scheduler.take_actions().iter().any(|a| matches!(a, Action::Start { .. })) {
                runs += 1;
                scheduler.began(st, "c-1", &Began { branch: "agy/c-1".into(), base_sha: "base".into(), ..Began::default() }, T0);
                scheduler.write_end(st, "c-1", "failed", Some(why), T0);
                scheduler.retry_later(st, &s, &f, "c-1", &Rooms::default(), &failover::Settings::default());
                scheduler.ended(st, &s, &f, "c-1");
            }
            let t = &st.tasks()[0];
            Ok((runs, word(t, "status").to_string(), t.get("runAsk").is_some()))
        })
        .unwrap();
    std::fs::remove_dir_all(dir).unwrap();
    out
}

#[test]
fn a_clean_task_is_retried_by_itself_up_to_the_limit() {
    assert_eq!(keep_failing("clean", "clean", false, "the agent crashed"), (3, "failed".to_string(), false));
}

#[test]
fn a_sensitive_retry_waits_for_the_owner() {
    let (runs, status, _) = keep_failing("sensitive", "sensitive", true, "the agent crashed");
    assert_eq!((runs, status.as_str()), (1, "waiting"));
}

#[test]
fn a_sign_in_failure_is_not_retried() {
    assert_eq!(keep_failing("sign-in", "clean", false, "Sign in again first."), (1, "failed".to_string(), false));
}

#[test]
fn a_task_with_a_set_model_is_not_moved_when_it_is_limited_or_fails() {
    let dir = std::env::temp_dir().join(format!("kesherd-task-pinned-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let task = |id: &str, status: &str, model: &str| format!(r#"{{"id":"{id}","title":"Sort","runBy":"ghostcli","executor":"auto","status":"{status}","retryAt":{}{model},"from":"claude","risk":"low","allowedPaths":["apps/**"],"sensitivity":{{"level":"clean","reasons":[]}}}}"#, T0 + 3_600_000.0);
    let pin = r#","model":"ghostcli/claude-fable-5-2""#;
    std::fs::write(dir.join("task-inbox.json"), format!(r#"{{"tasks":[{},{},{}]}}"#, task("c-1", "deferred-quota", pin), task("c-2", "deferred-quota", ""), task("c-3", "failed", pin))).unwrap();
    let open = || failover::Room { open: true, left: Some(0.5), ..Default::default() };
    let rooms = Rooms { rooms: [("ghostcli".to_string(), failover::Room::default()), ("opencode".to_string(), open())].into(), ..Rooms::default() };
    let s = Settings::from_value(&Value::parse(r#"{"enabled":true,"repo":"r","failover":{"askFirst":false}}"#).unwrap());
    let f = Facts { now: T0, ..Facts::default() };
    let order = failover::Settings { enabled: true, ..Default::default() };
    let mut scheduler = Scheduler::new();
    let tasks = QueueFile::in_folder(&dir)
        .transact(T0, |st| {
            scheduler.quota_failover(st, &s, &f, &rooms, &order);
            scheduler.retry_later(st, &s, &f, "c-3", &rooms, &order);
            let after = st.tasks().to_vec();
            // A move to Claude cannot keep a model it does not run: the task stops with the reason.
            scheduler.move_to_claude(st, &s, &f, "c-1", "it holds a secret", "claude");
            Ok((after, st.tasks()[0].clone()))
        })
        .unwrap();
    let (after, stopped) = tasks;
    let by: Vec<&str> = after.iter().map(|t| word(t, "runBy")).collect();
    assert_eq!(by, ["ghostcli", "opencode", "ghostcli"]);
    assert_eq!(word(&after[2], "model"), "ghostcli/claude-fable-5-2");
    assert_eq!((word(&stopped, "runBy"), word(&stopped, "status"), word(&stopped, "model")), ("ghostcli", "failed", "ghostcli/claude-fable-5-2"));
    assert!(word(&stopped, "note").contains("set by hand"), "{}", stopped.write());
    std::fs::remove_dir_all(dir).unwrap();
}
