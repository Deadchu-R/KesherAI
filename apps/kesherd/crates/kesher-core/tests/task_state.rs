//! The state changes of the task engine (WORK_PARTS TR3) against what packages/core's `TaskInbox` writes
//! (tools/identity/fixtures/task-state.ts writes the fixture): after every step the queue file has the same bytes.

use std::path::PathBuf;

use aws_lc_rs::digest;
use kesher_core::json::Value;
use kesher_core::tasks::api::{PolicyVerdict, QueueExecutor, TaskLines, Verdict};
use kesher_core::tasks::gate::{Answer, ApprovalAsk, Decision, Remembered, RunDecision};
use kesher_core::tasks::queue::Lines;
use kesher_core::tasks::queue_file::QueueFile;
use kesher_core::tasks::state::{self, Day, NewTask, Queued, Reassign, Refusal, State};

const FIXTURE: &str = include_str!("fixtures/task_state.jsonl");

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn list(v: &Value, key: &str) -> Vec<String> {
    items(v, key).iter().filter_map(Value::as_str).map(str::to_string).collect()
}

fn yes(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesherd-task-state-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A state made of the file's members, for the functions that need no file.
fn state_of(text: &str, name: &str, check: impl FnOnce(&mut State)) -> String {
    let dir = folder(name);
    let file = dir.join("task-inbox.json");
    std::fs::write(&file, text).unwrap();
    QueueFile::in_folder(&dir).transact(0.0, |s| {
        check(s);
        Ok(())
    })
    .unwrap();
    let out = std::fs::read_to_string(&file).unwrap();
    std::fs::remove_dir_all(dir).unwrap();
    out
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |s: &str| Value::text(s);
    let optional = |s: Option<String>| s.map_or(Value::Null, Value::Str);
    match function {
        "slugOf" => text(&state::slug_of(word(i, "title"))),
        "branchFor" => text(&state::branch_for(word(i, "id"), word(i, "title"), word(i, "runBy")).unwrap()),
        "validCodePath" => Value::Bool(state::valid_code_path(word(i, "p"))),
        "cleanBuiltNote" => optional(state::clean_built_note(word(i, "note"))),
        "nextTaskId" => {
            let seq = i.get("seq").filter(|s| **s != Value::Null).map(|s| format!(",\"idSeq\":{}", s.write())).unwrap_or_default();
            let tasks: Vec<String> = list(i, "known").iter().map(|id| format!("{{\"id\":\"{id}\"}}")).collect();
            let mut id = String::new();
            let after = state_of(&format!("{{\"tasks\":[{}]{seq}}}", tasks.join(",")), "id", |s| id = s.next_task_id(num(i, "now")));
            let seq = Value::parse(&after).unwrap().get("idSeq").cloned().unwrap();
            Value::Obj(vec![("id".into(), text(&id)), ("seq".into(), seq)])
        }
        "rememberClosed" => {
            let ledger = i.get("ledger").cloned().unwrap().write();
            let after = state_of(&format!("{{\"tasks\":[],\"closedIds\":{ledger}}}"), "closed", |s| s.remember_closed(list(i, "ids").iter().map(String::as_str)));
            Value::parse(&after).unwrap().get("closedIds").cloned().unwrap()
        }
        "alreadyBuilt" => {
            let mut built = false;
            state_of("{\"tasks\":[],\"builtIds\":[\"r-20261226-09\"]}", "built", |s| built = s.already_built(word(i, "id"), word(i, "title"), Some(word(i, "work"))));
            Value::Bool(built)
        }
        "capTasks" => {
            let file = Value::Obj(vec![("tasks".into(), i.get("tasks").cloned().unwrap())]).write();
            let after = state_of(&file, "cap", |s| s.cap_tasks(num(i, "now")));
            Value::parse(&after).unwrap().get("closedIds").cloned().unwrap()
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn the_functions_answer_as_the_typescript() {
    let mut seen = 0;
    for line in FIXTURE.lines().map(|l| Value::parse(l).unwrap()) {
        let function = word(&line, "fn");
        if function != "changes" {
            let input = line.get("in").unwrap();
            assert_eq!(answer(function, input).write(), line.get("out").unwrap().write(), "{function} {}", input.write().chars().take(200).collect::<String>());
            seen += 1;
        }
    }
    assert!(seen > 30);
}

/// One recorded action, as the engine would make it.
fn act(state: &mut State, lines: &mut Lines, s: &Value) -> Result<(), Refusal> {
    let (now, id) = (num(s, "now"), word(s, "id"));
    match word(s, "op") {
        "backfill" => state.backfill_failures(now),
        "add" => {
            // The refused one never got as far as a task.
            let Some(spec) = s.get("spec") else { return Ok(()) };
            let new_id = state.next_task_id(now);
            assert_eq!(new_id, word(spec, "id"));
            let new = NewTask { spec, sensitivity: s.get("sensitivity").cloned().unwrap(), run_by: word(s, "runBy"), held: yes(s, "held"), board_id: None, ask_run: true, note: s.get("note").and_then(Value::as_str) };
            state.add(new, now)?;
        }
        "priority" => state.set_priority(id, word(s, "priority"))?,
        "category" => state.set_category(id, word(s, "category"), word(s, "guess"))?,
        "onlyThis" => state.set_only_this(id, yes(s, "on"))?,
        "paths" => {
            let allowed = ["apps/**".to_string(), "docs/**".to_string()];
            state.set_allowed_paths(id, &list(s, "paths"), &allowed, false, s.get("sensitivity").cloned().unwrap_or(Value::Null))?;
        }
        "model" => state.set_model(id, Some(word(s, "model")))?,
        "release" => state.release(id, true)?,
        "queueAdd" => {
            if let Queued::Line(line) = state.queue_add(id, "pc", false)? {
                let place = lines.add(line, id);
                state.queued_at(id, line, place)?;
            }
        }
        "queueRemove" => {
            let was = lines.remove(id);
            state.queue_remove(id, was)?;
        }
        "answerRun" => {
            state.answer_run(word(s, "request"), RunDecision::parse(word(s, "decision")), "pc", lines, now).expect("an open ask");
        }
        "skip" => state.skip(id, "Skipped by you.", now)?,
        "unskip" => state.unskip(id)?,
        "markBuilt" => state.mark_built(id, s.get("note").and_then(Value::as_str), now)?,
        "reassign" => {
            let o = Reassign { to: word(s, "to"), again: false, has_codex: true, take_heavy: false, keeps_model: yes(s, "keepsModel"), ask_run: true, opencode_note: word(s, "note") };
            state.reassign(id, o)?;
        }
        "removeRule" => assert!(state.remove_step_rule(word(s, "key"))),
        "count" => {
            let which = match word(s, "which") {
                "today" => Day::Today,
                "claudeToday" => Day::Claude,
                "codexToday" => Day::Codex,
                "geminiCodeToday" => Day::GeminiCode,
                "gcToday" => Day::Ghostcli,
                "ocToday" => Day::Opencode,
                _ => Day::GeminiChat,
            };
            state.count(which, "used", 1.0, now);
        }
        "countFree" => state.count_free(word(s, "service"), 1.0, now),
        other => panic!("unknown step {other}"),
    }
    Ok(())
}

#[test]
fn every_change_writes_the_typescript_bytes() {
    let case = FIXTURE.lines().map(|l| Value::parse(l).unwrap()).find(|c| word(c, "fn") == "changes").unwrap();
    let input = case.get("in").unwrap();
    let dir = folder("changes");
    let file = dir.join("task-inbox.json");
    std::fs::write(&file, word(input, "seed")).unwrap();
    let queue = QueueFile::in_folder(&dir);
    let mut lines = Lines::default();
    for (n, s) in items(input, "steps").iter().enumerate() {
        let got = queue.transact(num(s, "now"), |state| act(state, &mut lines, s));
        let what = format!("step {n} {} {}", word(s, "op"), word(s, "id"));
        match (s.get("error"), &got) {
            // A refusal of the input's parsing is the caller's, not the state's.
            (Some(_), Ok(())) if word(s, "op") == "add" => {}
            (Some(e), Err(refusal)) => {
                assert_eq!(refusal.error, word(e, "message"), "{what}");
                if num(e, "code") != 500.0 {
                    assert_eq!(f64::from(refusal.code), num(e, "code"), "{what}");
                }
            }
            (None, Ok(())) => {}
            _ => panic!("{what}: {got:?}, TypeScript {:?}", s.get("error").map(Value::write)),
        }
        let written = std::fs::read(&file).unwrap();
        assert_eq!(hex(digest::digest(&digest::SHA256, &written).as_ref()), word(s, "sha"), "{what}\n{}", String::from_utf8_lossy(&written));
    }
    assert_eq!(std::fs::read_to_string(&file).unwrap(), case.get("out").and_then(Value::as_str).unwrap());
    assert!(lines.line(QueueExecutor::Antigravity).is_empty());
    std::fs::remove_dir_all(dir).unwrap();
}

/// The writes of a live run and of asks that the runner does not make without one, in its member order.
#[test]
fn step_asks_expiry_and_the_message_cap() {
    let verdict = PolicyVerdict { verdict: Verdict::Ask, rule: "r".into(), what: "w".into() };
    let mut decision = Decision { at: 5, verdict, edited: None, answer: None };
    let ask = ApprovalAsk { request_id: "t-1".into(), what: "w".into(), why: None, place: "agy/t".into(), rule: "r".into(), until: 9, rule_key: None, editable: false };
    let seed = r#"{"tasks":[{"id":"t","status":"running","runBy":"antigravity"},{"id":"q","status":"waiting","runBy":"antigravity","note":"Queued (1 in line): x"},{"id":"a","status":"waiting","runBy":"antigravity","runAsk":{"requestId":"z","at":1,"until":2,"left":1,"next":{"done":"t","more":1}}}],"today":{"date":"1970-01-01","used":0}}"#;
    let after = state_of(seed, "asks", |s| {
        s.step_asked("t", &ask, &decision).unwrap();
        assert_eq!(s.tasks()[0].get("status").and_then(Value::as_str), Some("needs-approval"));
        decision.answer = Some(Answer::Deny);
        s.step_settled("t", &decision).unwrap();
        let mut lines = Lines::default();
        lines.add(QueueExecutor::Antigravity, "q");
        assert_eq!(s.answer_run("z", RunDecision::Allow, "pc", &mut lines, 3.0), None);
        assert!(s.count_message(1.0, 3.0) && !s.count_message(1.0, 3.0));
        s.remember_step(Remembered { key: "k".into(), always: false, at: 7 });
        s.remember_built("x");
        s.remember_built("y");
        s.remember_built("x");
    });
    let after = Value::parse(&after).unwrap();
    let task = |i: usize| items(&after, "tasks")[i].write();
    assert!(task(0).starts_with(r#"{"id":"t","status":"running","runBy":"antigravity","decisions":[{"at":5,"verdict":"ask","what":"w","rule":"r","tier":"ask","answer":"deny"}]"#), "{}", task(0));
    assert!(!task(0).contains("pending"));
    assert!(task(1).contains(r#""note":"The ask expired and the queue was cleared; press Run when you want it.","unqueued":true"#), "{}", task(1));
    assert!(!task(2).contains("runAsk"));
    assert_eq!(after.get("builtIds").unwrap().write(), r#"["y","x"]"#);
    assert_eq!(after.get("stepRules").unwrap().write(), r#"[{"key":"k","tier":"blocked","at":7}]"#);
    assert_eq!(after.get("today").unwrap().write(), r#"{"date":"1970-01-01","used":1}"#);
}
