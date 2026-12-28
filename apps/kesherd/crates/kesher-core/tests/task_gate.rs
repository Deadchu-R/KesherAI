//! TR6: the gates and asks of the task engine. The pure rules are compared with what packages/core answers
//! (tools/identity/fixtures/task-gate.ts writes the fixture), the asks with the TR0 recordings of today's runner
//! (tools/identity/fixtures/inbox/).

mod golden;

use std::fs;
use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use kesher_core::json::{Value, Wire};
use kesher_core::tasks::api::{PolicyContext, Verdict};
use kesher_core::tasks::gate::{self, Answer, CheckInput, Checks, Limits, MessageAsks, MessageInfo, Remembered, RunAnswer, RunAsk, RunDecision, Step, StepDecision, StepGate, StepNow, UnattendedChecks};
use kesher_core::tasks::policy::Permission;

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn list(v: &Value, key: &str) -> Vec<String> {
    v.get(key).map_or_else(Vec::new, |x| Vec::from_value(x).expect("strings"))
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn optional(s: Option<&str>) -> Value {
    s.map_or(Value::Null, Value::text)
}

fn checks(c: &Checks) -> Value {
    object(vec![("run", c.run.to_value()), ("refused", c.refused.to_value()), ("prose", c.prose.to_value())])
}

/// A project's files in a folder of this test's own.
fn project(name: &str, files: &Value) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-gate-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("a folder");
    let Value::Obj(files) = files else { panic!("files") };
    for (name, text) in files {
        let file = dir.join(name);
        fs::create_dir_all(file.parent().expect("a parent")).expect("a folder");
        fs::write(file, text.as_str().expect("text")).expect("a file");
    }
    dir
}

fn answer(function: &str, i: &Value, at: usize) -> Value {
    let num = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let remembered = |v: &Value| Remembered { key: word(v, "key").to_string(), always: word(v, "tier") == "always", at: num(v, "at") as u64 };
    let stored = |r: &[Remembered]| Value::Arr(r.iter().map(Remembered::to_value).collect());
    match function {
        "isProseCheck" => Value::Bool(gate::is_prose_check(word(i, "part"))),
        "checkParts" => checks(&gate::check_parts(word(i, "check"), &list(i, "allowed"))),
        "runCheckOf" => Value::text(gate::run_check_of(word(i, "check"), word(i, "kind"), word(i, "base"))),
        "detectProjectChecks" => {
            let dir = project(&at.to_string(), i.get("files").expect("files"));
            let found = gate::detect_project_checks(Some(&dir), yes(i, "windows"));
            let _ = fs::remove_dir_all(dir);
            found.to_value()
        }
        "allowDetected" => {
            let c = gate::allow_detected(gate::check_parts(word(i, "check"), &list(i, "allowed")), &list(i, "detected"));
            checks(&c)
        }
        "commandPlan" => optional(gate::command_refusal(&list(i, "argv"), yes(i, "windows"))),
        "optionFor" => {
            let options: Vec<(&str, &str)> = items(i, "options").iter().map(|o| (word(o, "optionId"), word(o, "kind"))).collect();
            optional(gate::option_for(&options, yes(i, "allow")))
        }
        "cleanStepEdit" => optional(gate::clean_step_edit(word(i, "raw")).as_deref()),
        "tierOfVerdict" => Value::text(gate::tier_of(match word(i, "verdict") {
            "allow" => Verdict::Allow,
            "deny" => Verdict::Deny,
            _ => Verdict::Ask,
        })),
        "withStepRule" => {
            let rules: Vec<Remembered> = items(i, "rules").iter().map(remembered).collect();
            stored(&gate::with_step_rule(&rules, remembered(i.get("rule").expect("rule"))))
        }
        "stepRulesOf" => stored(&gate::step_rules_of(i.get("raw").expect("raw"))),
        "mayRunUnattended" => {
            let c = i.get("checks").expect("checks");
            let c = UnattendedChecks { sensitive: yes(c, "sensitive"), relay_ok: yes(c, "relayOk"), train_ok: yes(c, "trainOk") };
            Value::Bool(gate::may_run_unattended(i.get("task").expect("task"), c))
        }
        "textIsClean" => Value::Bool(gate::text_is_clean(word(i, "text"), Some(word(i, "username")), Some(word(i, "home")))),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_rules_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    let cases = golden::cases("task-gate");
    assert!(cases.len() > 250);
    for (at, (line, case)) in cases.iter().enumerate() {
        let got = answer(word(case, "fn"), case.get("in").expect("in"), at);
        if Some(&got) != case.get("out") {
            wrong.push(format!("{line}\n  got {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

fn scenario(name: &str) -> Value {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../../tools/identity/fixtures/inbox").join(format!("{name}.json"));
    Value::parse(&fs::read_to_string(file).expect("a scenario")).expect("JSON")
}

/// The recorded task `id` of the scenario's final queue file.
fn recorded<'a>(s: &'a Value, id: &str) -> &'a Value {
    let queue = s.get("expect").and_then(|e| e.get("queue")).expect("a queue");
    items(queue, "tasks").iter().find(|t| word(t, "id") == id).expect("the task")
}

fn gate_for(task: &Value, ms: u64) -> StepGate {
    let ctx = PolicyContext { worktree: "/w/task".into(), allowed_paths: list(task, "allowedPaths"), forbidden_paths: list(task, "forbiddenPaths"), commands: vec!["pnpm test".into()], research: None };
    StepGate::new(word(task, "id"), word(task, "branch"), ctx, ms)
}

fn permission(p: &Value) -> Permission {
    Permission { title: word(p, "title").into(), tool_kind: Some(word(p, "kind").into()), diff_paths: vec![], raw_input: p.get("input").map(Value::write) }
}

/// Plays the scenario's first agent turn on a gate, answering asks as `press` says, and compares the decision log.
fn replay_turn(name: &str, id: &str, press: Option<StepDecision>) {
    let s = scenario(name);
    let task = recorded(&s, id);
    let want = items(task, "decisions");
    let gate = gate_for(task, if press.is_some() { 60_000 } else { 20 });
    let turn = &items(s.get("agy").expect("agy"), "turns")[0];
    let asks = s.get("settings").is_some_and(|x| yes(x, "askSteps"));
    let mut log = Vec::new();
    for (p, row) in items(turn, "permissions").iter().zip(want) {
        let at = row.get("at").and_then(Value::as_f64).expect("at") as u64;
        match gate.request(&permission(p), StepNow { now: at, rules: &[], ask_steps: asks, stopping: false, decided: log.len() }) {
            Step::Decided { decision, .. } => log.push(decision.to_value()),
            Step::Asked { ask, mut decision, waiter } => {
                assert_eq!(ask.request_id, format!("{id}-{}", log.len() + 1));
                assert_eq!(ask.until, at + if press.is_some() { 60_000 } else { 20 });
                if let Some(press) = press {
                    assert_eq!(gate.answer(&ask.request_id, press, at + 1), Some(None));
                    assert_eq!(gate.answer(&ask.request_id, press, at + 1), None, "one answer");
                }
                let settled = gate.wait(waiter);
                decision.answer = Some(settled.answer);
                log.push(decision.to_value());
            }
        }
    }
    assert_eq!(Value::Arr(log), Value::Arr(want.to_vec()), "{name}");
}

#[test]
fn the_recorded_steps_are_allowed_refused_and_asked() {
    replay_turn("agy-run-tap", "c-20261226-01", Some(StepDecision::Allow));
    replay_turn("asks-timeout", "c-20261226-01", None);
}

#[test]
fn the_recorded_run_ask_expires_and_not_now_starts_nothing() {
    let s = scenario("asks-timeout");
    let ms = s.get("deps").and_then(|d| d.get("approvalMs")).and_then(Value::as_f64).expect("approvalMs") as u64;
    let mut open = RunAsk::new(1_000, ms, 10, 0, None);
    let first = open.clone().expect("an ask");
    assert_eq!((first.left, first.request_id.len()), (10, 24));
    // 45 minutes later the answer finds no ask.
    assert_eq!(answer_of(&mut open, &first.request_id, RunDecision::Allow, 1_000 + 45 * 60_000), None);
    let mut open = RunAsk::new(5_000_000, ms, 10, 0, None);
    let second = open.clone().expect("an ask");
    assert_ne!(second.request_id, first.request_id);
    assert_eq!(answer_of(&mut open, &first.request_id, RunDecision::Allow, 5_000_001), None, "an old id");
    assert_eq!(gate::answer_run(&mut open, &second.request_id, RunDecision::Allow, "", "antigravity", 5_000_001), None, "nobody");
    let no = answer_of(&mut open, &second.request_id, RunDecision::parse("deny"), 5_000_001);
    let note = word(recorded(&s, "c-20261226-02"), "note");
    assert_eq!(no, Some(RunAnswer::No { note: "Not now.", unqueued: true, clear_line: None, ask_next: None }));
    assert_eq!(note, "Not now.");
    assert_eq!(open, None);
}

fn answer_of(open: &mut Option<RunAsk>, id: &str, d: RunDecision, now: u64) -> Option<RunAnswer> {
    gate::answer_run(open, id, d, "pc", "antigravity", now)
}

#[test]
fn one_yes_is_one_run_and_the_next_in_line_answers() {
    let next = || RunAsk::new(10, 100, 5, 2, Some(("Done one".into(), 2)));
    let stored = next().expect("an ask");
    assert_eq!(RunAsk::from_value(&stored.to_value()), Some(stored.clone()));
    assert_eq!(RunAsk::from_value(&object(vec![("requestId", Value::text("x"))])), None);
    for (decision, run_by, want) in [
        (RunDecision::Allow, "antigravity", RunAnswer::Start),
        (RunDecision::Allow, "local", RunAnswer::HandToLocal),
        (RunDecision::Clear, "local", RunAnswer::No { note: gate::CLEARED_NOTE, unqueued: false, clear_line: Some("local"), ask_next: None }),
        (RunDecision::parse("junk"), "antigravity", RunAnswer::No { note: "Skipped for now; press Run when you want it.", unqueued: true, clear_line: None, ask_next: Some(("Done one".into(), "antigravity")) }),
    ] {
        let mut open = next();
        let id = open.clone().expect("an ask").request_id;
        assert_eq!(gate::answer_run(&mut open, &id, decision, "pc", run_by, 20), Some(want));
        assert_eq!(gate::answer_run(&mut open, &id, decision, "pc", run_by, 20), None);
    }
    let mut late = next();
    let id = late.clone().expect("an ask").request_id;
    assert_eq!(answer_of(&mut late, &id, RunDecision::Allow, 110), None, "at its time it is over");
}

fn ctx() -> PolicyContext {
    PolicyContext { worktree: "/w/task".into(), allowed_paths: vec!["src/**".into()], forbidden_paths: vec![], commands: vec![], research: None }
}

fn run_step(command: &str) -> Permission {
    Permission { title: command.into(), tool_kind: Some("execute".into()), diff_paths: vec![], raw_input: None }
}

fn at<'a>(rules: &'a [Remembered], decided: usize) -> StepNow<'a> {
    StepNow { now: 1_000, rules, ask_steps: true, stopping: false, decided }
}

fn asked(gate: &StepGate, command: &str) -> (gate::ApprovalAsk, gate::Waiter) {
    match gate.request(&run_step(command), at(&[], 0)) {
        Step::Asked { ask, waiter, .. } => (ask, waiter),
        Step::Decided { .. } => panic!("{command} was not asked"),
    }
}

fn allowed(step: Step) -> bool {
    matches!(step, Step::Decided { allow: true, .. })
}

#[test]
fn no_answer_means_no() {
    let gate = StepGate::new("t", "b", ctx(), 30);
    let (ask, waiter) = asked(&gate, "make build");
    assert_eq!(gate.wait(waiter).answer, Answer::Timeout);
    assert_eq!(gate.answer(&ask.request_id, StepDecision::Allow, 1_001), None, "too late");
    let (ask, waiter) = asked(&gate, "make build");
    assert_eq!(gate.answer(&ask.request_id, StepDecision::Allow, ask.until), None, "past its time");
    assert_eq!(gate.answer("t-9", StepDecision::Allow, 1_001), None, "another ask");
    gate.stop();
    assert_eq!(gate.wait(waiter).answer, Answer::Deny);
    let (_, first) = asked(&gate, "make one");
    let (_, _second) = asked(&gate, "make two");
    assert_ne!(gate.wait(first).answer, Answer::Allow, "a replaced ask is refused");
    // Unsure steps are refused without asking when asks are off or the run is stopping.
    for (ask_steps, stopping) in [(false, false), (true, true)] {
        let step = gate.request(&run_step("make build"), StepNow { ask_steps, stopping, ..at(&[], 0) });
        let Step::Decided { allow: false, decision } = step else { panic!("not refused") };
        assert_eq!(decision.answer, Some(Answer::Deny));
    }
    assert_eq!(gate.refused(), Some(("make build".into(), "not on the command list".into())));
}

#[test]
fn an_answer_from_another_thread_reaches_the_wait_and_is_remembered() {
    let gate = StepGate::new("t", "b", ctx(), 60_000);
    let (ask, waiter) = asked(&gate, "make build");
    thread::scope(|s| {
        s.spawn(|| {
            thread::sleep(Duration::from_millis(10));
            let remember = gate.answer(&ask.request_id, StepDecision::AllowAlways, 1_001).expect("waiting");
            assert_eq!(remember, Some(Remembered { key: "cmd:make build".into(), always: true, at: 1_001 }));
        });
        assert_eq!(gate.wait(waiter).answer, Answer::Allow);
    });
    let rules = [Remembered { key: "cmd:make build".into(), always: true, at: 1 }, Remembered { key: "cmd:git push".into(), always: true, at: 1 }];
    assert!(allowed(gate.request(&run_step("make build"), at(&rules, 1))));
    assert!(!allowed(gate.request(&run_step("git push"), at(&rules, 1))), "a rule never widens a hard rule");
}

#[test]
fn a_full_log_does_not_reuse_an_ask_id() {
    let gate = StepGate::new("t", "b", ctx(), 30);
    let id = |decided| match gate.request(&run_step("make build"), at(&[], decided)) {
        Step::Asked { ask, .. } => ask.request_id,
        Step::Decided { .. } => panic!("not asked"),
    };
    assert_eq!(id(58), "t-59");
    let (a, b) = (id(60), id(60));
    assert!(a.starts_with("t-60-") && a != b);
}

#[test]
fn an_edit_is_checked_again_and_allowed_once() {
    let gate = StepGate::new("t", "b", ctx(), 60_000);
    let (ask, waiter) = asked(&gate, "make all");
    let no = gate.edit_step(&ask.request_id, "git push", &[], 1_001).expect_err("a hard rule");
    assert_eq!((no.code, no.error.as_str()), (409, "Not allowed: only KesherAI commits and pushes."));
    assert_eq!(gate.edit_step(&ask.request_id, "a\nb", &[], 1_001).expect_err("two lines").code, 400);
    assert_eq!(gate.edit_step("other", "make one", &[], 1_001).expect_err("another ask").code, 410);
    assert_eq!(gate.edit_step(&ask.request_id, "make   one", &[], 1_001), Ok("make one".into()));
    let settled = gate.wait(waiter);
    assert_eq!((settled.answer, settled.edited.as_deref()), (Answer::Deny, Some("make one")));
    assert_eq!(gate.take_hint().as_deref(), Some("The owner edited your last step before allowing it. Do not run `make all`. Run exactly this command instead, once: make one\n\nThen continue the task."));
    assert!(allowed(gate.request(&run_step("make one"), at(&[], 1))));
    assert!(!allowed(gate.request(&run_step("make one"), StepNow { ask_steps: false, ..at(&[], 2) })), "once");
    assert_eq!(gate.edit_step(&ask.request_id, "make one", &[], 1_001).expect_err("gone").code, 410);
    // A file step has no command to edit.
    let edit = Permission { title: "edit x".into(), tool_kind: Some("edit".into()), diff_paths: vec!["other/x".into()], raw_input: None };
    let Step::Asked { ask, .. } = gate.request(&edit, at(&[], 3)) else { panic!("not asked") };
    assert_eq!(gate.edit_step(&ask.request_id, "make one", &[], 1_001).expect_err("a file").code, 400);
}

#[test]
fn a_message_ask_counts_a_run_only_on_a_yes_within_the_limit() {
    let asks = MessageAsks::default();
    let info = MessageInfo { title: "t".repeat(300), text: "hello".into(), place: "chat".into() };
    let limits = Limits { cap: 2, used: 0, quota_until: None };
    assert_eq!(asks.ask(&info, 10, 100, Limits { used: 2, ..limits }).err(), Some((429, "Today's limit of 2 Antigravity runs is reached (Settings > Task inbox).".into())));
    assert_eq!(asks.ask(&info, 10, 100, Limits { quota_until: Some(86_400_000), ..limits }).err(), Some((429, "Antigravity's quota ran out; it can run again at 1970-01-02T00:00:00.000Z.".into())));
    let w = asks.ask(&info, 10, 60_000, limits).expect("asked");
    let id = w.ask.request_id.clone();
    assert_eq!(asks.open()[0].1.title.len(), 200);
    assert_eq!(asks.answer(&id, true, "", 20, || Ok(true)), Ok(false), "nobody");
    assert_eq!(asks.answer(&id, true, "pc", 20, || Err("disk".into())), Err("disk".into()));
    let mut counted = 0;
    assert_eq!(asks.answer(&id, true, "pc", 20, || { counted += 1; Ok(true) }), Ok(true));
    assert_eq!(asks.answer(&id, true, "pc", 20, || { counted += 1; Ok(true) }), Ok(false));
    assert_eq!((counted, asks.wait(w, 60_000)), (1, Answer::Allow));
    // The limit was reached meanwhile, a refusal, a lapsed ask, a cancel and silence are all no.
    for (allow, now, room, want) in [(true, 20, false, Answer::Deny), (false, 20, true, Answer::Deny), (true, 99_999, true, Answer::Timeout)] {
        let w = asks.ask(&info, 10, 100, limits).expect("asked");
        let _ = asks.answer(&w.ask.request_id.clone(), allow, "pc", now, || Ok(room));
        assert_eq!(asks.wait(w, 100), want);
    }
    let w = asks.ask(&info, 10, 100, limits).expect("asked");
    asks.cancel(&w.ask.request_id);
    assert_eq!(asks.wait(w, 100), Answer::Deny);
    let w = asks.ask(&info, 10, 30, limits).expect("asked");
    assert_eq!(asks.wait(w, 30), Answer::Timeout);
    assert!(asks.open().is_empty());
}

#[test]
fn the_checks_of_a_finished_task() {
    let dir = project("finish", &object(vec![("package.json", Value::text(r#"{"scripts":{"test":"t"}}"#)), ("pnpm-lock.yaml", Value::text(""))]));
    let commands = vec!["node tools/x.js".to_string(), "cargo test".to_string()];
    let files = vec!["apps/kesherd/a.rs".to_string()];
    let input = CheckInput { check: "node tools/x.js && evil", kind: "code", base: None, commands: &commands, repo: Some(&dir), files: &files, windows: false };
    let c = gate::checks_for(input);
    let lines: Vec<String> = c.run.iter().map(|a| a.join(" ")).collect();
    assert_eq!(lines, ["node tools/x.js", "pnpm -s test", "cargo test --manifest-path apps/kesherd/Cargo.toml --workspace --locked"]);
    assert_eq!(c.refused, ["evil"]);
    // A base check the owner wrote goes by the list alone.
    let c = gate::checks_for(CheckInput { base: Some("pnpm -s test"), files: &[], ..input });
    assert_eq!(c.refused, ["evil", "pnpm -s test"]);
    let _ = fs::remove_dir_all(dir);
}

#[test]
fn an_allowed_list_is_read_no_wider_than_the_typescript_reads_it() {
    let list = |l: &[&str]| l.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let allowed = |path: &str, globs: &[&str]| kesher_core::tasks::policy::path_allowed(path, &list(globs), &[]);
    // An unclosed class matches nothing; `?` and classes count UTF-16 units, not bytes.
    assert!(!allowed("src/[ab", &["src/[ab"]));
    assert!(!allowed("src/ש.ts", &["src/??.ts"]));
    assert!(!allowed("src/ש.ts", &["src/[!a][!a].ts"]));
    assert!(allowed("src/ש.ts", &["src/**"]));
    assert!(allowed("src/ab.ts", &["src/??.ts"]));
    assert!(!kesher_core::tasks::policy::path_allowed("src/ש.ts", &list(&["src/**"]), &list(&["src/?.ts"])));
}
