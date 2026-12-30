//! `update_drain` answers as `update-drain.ts`, `update-waits.ts` and `updateWaitsOf` do (the fixture is written by
//! packages/core/src/update-drain.identity.test.ts), and `read_update_facts` reads through fakes.

use std::cell::Cell;

use kesher_core::json::Value;
use kesher_core::update_drain::*;

struct Fake<'a>(&'a Cell<i64>);
impl Clock for Fake<'_> {
    fn now_ms(&self) -> i64 {
        self.0.get()
    }
}

/// Codes of a counter; the compare is plain.
struct Counting(Cell<u8>);
impl CodeSource for Counting {
    fn bytes(&self) -> [u8; 24] {
        self.0.set(self.0.get().wrapping_add(1));
        [self.0.get(); 24]
    }
    fn same(&self, a: &[u8], b: &[u8]) -> bool {
        a == b
    }
}

fn int(v: &Value, key: &str) -> Option<i64> {
    v.get(key).and_then(Value::as_f64).map(|n| n as i64)
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

fn list<'a>(v: &'a Value, key: &str) -> Vec<&'a Value> {
    match v.get(key) {
        Some(Value::Arr(a)) => a.iter().collect(),
        _ => Vec::new(),
    }
}

fn named(v: &Value, name_key: &str) -> NamedFact {
    NamedFact { id: text(v, "id"), name: text(v, name_key).unwrap_or_default(), since: int(v, "since") }
}

fn facts_of(v: &Value) -> UpdateWaitFacts {
    UpdateWaitFacts {
        chats: list(v, "chats")
            .into_iter()
            .map(|c| ChatFact { id: text(c, "id"), name: text(c, "name").unwrap_or_default(), running: text(c, "status").as_deref() == Some("running"), since: int(c, "since"), model: text(c, "model") })
            .collect(),
        self_work: v.get("selfWork").filter(|w| matches!(w, Value::Obj(_))).map(|w| SelfWorkFact { goal: text(w, "goal"), own_process: flag(w, "ownProcess") }),
        downloads: list(v, "downloads").into_iter().map(|d| named(d, "label")).collect(),
        updating: flag(v, "updating"),
        study: int(v, "study").unwrap_or(0) as u32,
        agent_task: v.get("agentTask").filter(|w| matches!(w, Value::Obj(_))).map(|t| named(t, "title")),
        engine_busy: int(v, "engineBusy").unwrap_or(0) as u32,
        builds: list(v, "builds").into_iter().map(|b| NamedFact { id: None, name: text(b, "key").unwrap_or_default(), since: int(b, "since") }).collect(),
        local_runs: v.get("localRuns").map(|_| list(v, "localRuns").into_iter().map(|r| NamedFact { id: None, name: text(r, "kind").unwrap_or_default(), since: int(r, "since") }).collect()),
        lead: v.get("lead").filter(|w| matches!(w, Value::Obj(_))).map(|l| LeadFact { last_seen: int(l, "lastSeen").unwrap_or(0), capped: flag(l, "capped") }),
    }
}

fn run_drain(ops: &[&Value]) -> Vec<Value> {
    let now = Cell::new(1_000_000);
    let mut d = UpdateDrain::new(Fake(&now), Counting(Cell::new(0)));
    let mut code = String::new();
    let mut out = Vec::new();
    for op in ops {
        let Value::Arr(parts) = op else { panic!("an op is a list") };
        let arg = parts.get(1);
        out.push(match parts[0].as_str().expect("op name") {
            "begin" => {
                d.begin();
                Value::Null
            }
            "end" => {
                d.end(matches!(arg, Some(Value::Bool(true))));
                Value::Null
            }
            "at" => {
                now.set(arg.and_then(Value::as_f64).expect("time") as i64);
                Value::Null
            }
            "notice" => Value::Bool(d.take_long_notice()),
            "make" => {
                code = d.make_code();
                Value::Obj(vec![
                    ("len".to_string(), Value::Num(code.len().to_string())),
                    ("urlSafe".to_string(), Value::Bool(code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))),
                ])
            }
            "use" => {
                let guess = match arg.and_then(Value::as_str) {
                    Some("right") => code.clone(),
                    Some("wrong") => "x".repeat(32),
                    _ => "abc".to_string(),
                };
                Value::Bool(d.use_code(&guess))
            }
            "pending" => Value::Bool(d.pending()),
            "elapsed" => Value::Num(d.elapsed_ms().to_string()),
            other => panic!("unknown op {other}"),
        });
    }
    out
}

#[test]
fn every_case_of_the_fixture_gives_the_same_result() {
    let mut seen = std::collections::BTreeMap::<String, usize>::new();
    for line in include_str!("fixtures/update_drain.jsonl").lines() {
        let case = Value::parse(line).expect("JSON");
        let name = text(&case, "fn").expect("fn");
        let want = case.get("out").expect("out");
        let got = match name.as_str() {
            "consts" => Value::Obj(vec![
                ("DRAIN_NOTIFY_MS".to_string(), Value::Num(DRAIN_NOTIFY_MS.to_string())),
                ("INSTALL_CODE_MS".to_string(), Value::Num(INSTALL_CODE_MS.to_string())),
                ("DRAIN_NOTE".to_string(), Value::text(DRAIN_NOTE)),
            ]),
            "drain" => match case.get("ops") {
                Some(Value::Arr(ops)) => Value::Arr(run_drain(&ops.iter().collect::<Vec<_>>())),
                _ => panic!("ops"),
            },
            "freeStateOf" => free_state_of(&facts_of(case.get("facts").expect("facts"))).to_value(),
            "updateWaitsOf" => update_waits_of(&facts_of(case.get("facts").expect("facts")), int(&case, "now").expect("now")).to_value(),
            other => panic!("unknown fn {other}"),
        };
        assert_eq!(got.write(), want.write(), "{name}: {line}");
        *seen.entry(name).or_default() += 1;
    }
    assert_eq!(seen.keys().map(String::as_str).collect::<Vec<_>>(), ["consts", "drain", "freeStateOf", "updateWaitsOf"]);
    assert!(seen["drain"] >= 7 && seen["updateWaitsOf"] >= 5);
}

#[test]
fn the_system_codes_are_32_url_safe_characters_and_work_once() {
    let now = Cell::new(5);
    let mut d = UpdateDrain::new(Fake(&now), SystemCodes);
    let a = d.make_code();
    assert_eq!(a.len(), 32);
    assert!(a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'));
    assert_ne!(a, d.make_code(), "the second code replaces the first");
    assert!(!d.use_code(&a));
    let b = d.make_code();
    assert!(!d.use_code(&b[..31]));
    assert!(d.use_code(&b));
    assert!(!d.use_code(&b));
}

#[test]
fn the_switch_is_off_unless_it_is_set() {
    assert!(!UpdateDrainSwitch::off().is_on());
    assert!(!UpdateDrainSwitch::default().is_on());
    assert!(!UpdateDrainSwitch::from_env(None).is_on());
    assert!(!UpdateDrainSwitch::from_env(Some("0")).is_on());
    assert!(!UpdateDrainSwitch::from_env(Some("true")).is_on());
    let s = UpdateDrainSwitch::from_env(Some("1"));
    assert!(s.is_on());
    s.set(false);
    assert!(!s.is_on());
    assert_eq!(SWITCH_ENV, "KESHER_RUST_UPDATE_DRAIN");
}

struct Sources {
    lead: LeadHold,
    worker: bool,
}

impl UpdateSources for Sources {
    fn activity(&self) -> Vec<Activity> {
        vec![
            Activity { id: "c1".into(), running: true, since: 10, model: Some("opus".into()) },
            Activity { id: "c2".into(), running: false, since: 20, model: Some(String::new()) },
        ]
    }
    fn chat_title(&self, id: &str) -> Option<String> {
        (id == "c1").then(|| "First chat".to_string())
    }
    fn self_work(&self) -> Option<(String, Option<String>)> {
        Some(("running".into(), Some("goal".into())))
    }
    fn worker_host(&self) -> bool {
        self.worker
    }
    fn downloads(&self) -> Vec<DownloadJob> {
        ["downloading", "queued", "done", "failed"].iter().enumerate().map(|(i, s)| DownloadJob { id: format!("d{i}"), label: format!("file {i}"), status: (*s).into() }).collect()
    }
    fn updating(&self) -> bool {
        false
    }
    fn study_busy(&self) -> u32 {
        1
    }
    fn agent_task(&self) -> Option<(String, String)> {
        Some(("t1".into(), "Task".into()))
    }
    fn unity_compiling(&self) -> u32 {
        2
    }
    fn running_jobs(&self) -> Vec<RunningJob> {
        vec![
            RunningJob { key: "unreal-compile:a".into(), started_ms: Some(1) },
            RunningJob { key: "release:win".into(), started_ms: Some(5) },
            RunningJob { key: "night".into(), started_ms: Some(0) },
            RunningJob { key: "pack".into(), started_ms: None },
        ]
    }
    fn local_runs(&self) -> Vec<(String, i64)> {
        vec![("image".into(), 3)]
    }
    fn lead_hold(&self, waiting_since: Option<i64>) -> LeadHold {
        assert_eq!(waiting_since, Some(77), "the waiting start is passed on");
        self.lead
    }
    fn lead_last(&self) -> Option<i64> {
        Some(42)
    }
}

#[test]
fn the_facts_are_read_from_the_sources() {
    let f = read_update_facts(&Sources { lead: LeadHold::Capped, worker: true }, Some(77));
    assert_eq!(f.chats[0], ChatFact { id: Some("c1".into()), name: "First chat".into(), running: true, since: Some(10), model: Some("opus".into()) });
    assert_eq!(f.chats[1].name, "c2", "no title: the id");
    assert_eq!(f.chats[1].model, None, "an empty model is none");
    assert_eq!(f.self_work, Some(SelfWorkFact { goal: Some("goal".into()), own_process: true }));
    assert_eq!(f.downloads.iter().map(|d| d.name.as_str()).collect::<Vec<_>>(), ["file 0", "file 1"]);
    assert_eq!((f.study, f.engine_busy, f.updating), (1, 3, false));
    assert_eq!(f.agent_task.as_ref().map(|t| t.name.as_str()), Some("Task"));
    assert_eq!(f.builds.iter().map(|b| (b.name.as_str(), b.since)).collect::<Vec<_>>(), [("release:win", Some(5)), ("night", None), ("pack", None)]);
    assert_eq!(f.local_runs.as_ref().map(Vec::len), Some(1));
    assert_eq!(f.lead, Some(LeadFact { last_seen: 42, capped: true }));
    // Own-process self-work and a capped lead do not hold; the waiter's count agrees with the list.
    let s = free_state_of(&f);
    assert_eq!((s.chats, s.self_work, s.downloads, s.lead, s.agent_task.as_deref()), (1, false, 2, false, Some("Task")));
    let w = update_waits_of(&f, 9);
    assert_eq!(w.holding, 1 + 2 + 1 + 1 + 1 + 1, "chat, downloads, agent, study, engines, local run");
    assert!(w.can_force);
    let f = read_update_facts(&Sources { lead: LeadHold::Holds, worker: false }, Some(77));
    assert!(free_state_of(&f).self_work && free_state_of(&f).lead);
    let f = read_update_facts(&Sources { lead: LeadHold::None, worker: false }, Some(77));
    assert_eq!(f.lead, None);
}

#[test]
fn the_waits_are_read_with_the_clock() {
    struct Idle;
    impl UpdateSources for Idle {
        fn activity(&self) -> Vec<Activity> {
            Vec::new()
        }
        fn chat_title(&self, _: &str) -> Option<String> {
            None
        }
        fn self_work(&self) -> Option<(String, Option<String>)> {
            Some(("idle".into(), None))
        }
        fn worker_host(&self) -> bool {
            false
        }
        fn downloads(&self) -> Vec<DownloadJob> {
            Vec::new()
        }
        fn updating(&self) -> bool {
            true
        }
        fn study_busy(&self) -> u32 {
            0
        }
        fn agent_task(&self) -> Option<(String, String)> {
            None
        }
        fn unity_compiling(&self) -> u32 {
            0
        }
        fn running_jobs(&self) -> Vec<RunningJob> {
            Vec::new()
        }
        fn local_runs(&self) -> Vec<(String, i64)> {
            Vec::new()
        }
        fn lead_hold(&self, _: Option<i64>) -> LeadHold {
            LeadHold::None
        }
        fn lead_last(&self) -> Option<i64> {
            None
        }
    }
    let now = Cell::new(1234);
    let w = read_update_waits(&Idle, &Fake(&now), None);
    assert_eq!((w.at, w.holding, w.can_force, w.items.len()), (1234, 1, false, 1));
    assert_eq!(w.to_value().write(), r#"{"items":[{"kind":"update","holds":true,"forceable":false}],"holding":1,"canForce":false,"at":1234}"#);
}
