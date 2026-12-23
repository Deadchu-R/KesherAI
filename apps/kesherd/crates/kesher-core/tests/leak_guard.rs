//! K105: the leak guard and the Codex gates give what the TypeScript gives (tools/identity/fixtures/leak-guard.ts
//! writes the fixture; made-up data only), and nothing is sent where the guard cannot check.

mod golden;

use kesher_core::json::Value;
use kesher_core::leak_guard as g;
use kesher_core::tasks::{handoff as h, sensitivity as s};

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&Value::Bool(true))
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn context(i: &Value) -> g::Context {
    let some = |key: &str| Some(text(i, key)).filter(|v| !v.is_empty());
    g::Context { username: some("username"), home: some("home"), never_send: texts(i, "neverSend"), windows: Some(flag(i, "windows")) }
}

fn mark(m: &s::Sensitivity) -> Value {
    object(vec![("level", Value::text(if m.sensitive { "sensitive" } else { "clean" })), ("reasons", Value::Arr(m.reasons.iter().map(Value::text).collect()))])
}

fn task(t: &Value) -> s::Task {
    s::Task {
        kind: text(t, "kind"),
        risk: text(t, "risk"),
        allowed_paths: texts(t, "allowedPaths"),
        title: text(t, "title"),
        goal: text(t, "goal"),
        read_first: text(t, "readFirst"),
        acceptance: text(t, "acceptance"),
        out_of_scope: text(t, "outOfScope"),
        size: text(t, "size"),
        max_files: number(t, "maxFiles"),
        sensitivity: t.get("sensitivity").map(|m| s::Sensitivity { sensitive: text(m, "level") == "sensitive", reasons: texts(m, "reasons") }),
    }
}

fn ok(answer: Result<(), String>) -> Value {
    match answer {
        Ok(()) => object(vec![("ok", Value::Bool(true))]),
        Err(why) => object(vec![("ok", Value::Bool(false)), ("why", Value::Str(why))]),
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let guard = g::Context { windows: Some(false), ..Default::default() };
    let t = || task(i.get("t").unwrap());
    match function {
        "redact" => {
            let (out, hits) = g::redact(&text(i, "text"), &context(i)).unwrap();
            let hits = hits.iter().map(|x| Value::Arr(vec![Value::text(x.kind.name()), Value::number(x.start as f64), Value::number(x.end as f64)])).collect();
            object(vec![("text", Value::Str(out)), ("hits", Value::Arr(hits))])
        }
        "readLeaks" => g::read_leaks(&text(i, "text"), &context(i)).map_or(Value::Null, Value::Str),
        "looksFakeKey" => Value::Bool(g::looks_fake_key(&text(i, "key"))),
        "handoffNote" => {
            let stopped = h::Stopped {
                by: text(i, "by"),
                status: "failed".into(),
                files: vec![h::Changed { path: text(i, "path"), added: 1, removed: 0 }],
                summary: text(i, "summary"),
                watch: vec![text(i, "watch")],
                ..Default::default()
            };
            Value::Str(h::build_note(&stopped, &guard).unwrap())
        }
        "dropNote" => Value::Str(h::server_drop_note(2, "", &text(i, "summary"), &text(i, "acceptance"), &guard).unwrap()),
        "isSecurityFile" => Value::Bool(s::is_security_file(&text(i, "path"))),
        "sensitivity" => mark(&s::task_sensitivity(&t())),
        "safeForRelay" => ok(s::safe_for_relay(&t())),
        "safeForTraining" => {
            let sizes = texts(i, "sizes");
            ok(s::safe_for_training(&t(), &sizes.iter().map(String::as_str).collect::<Vec<_>>()))
        }
        "taskSize" => Value::Str(s::task_size(&t())),
        "codexMayTake" => match s::codex_may_take(&t(), flag(i, "heavy")) {
            Ok(()) => object(vec![("ok", Value::Bool(true))]),
            Err(no) => {
                let mut members = vec![("ok", Value::Bool(false)), ("why", Value::Str(no.why))];
                members.extend(no.size_only.then_some(("sizeOnly", Value::Bool(true))));
                object(members)
            }
        },
        "codexMayPull" => {
            let q = i.get("q").unwrap();
            let queued = s::Queued {
                id: text(q, "id"),
                run_by: text(q, "runBy"),
                status: text(q, "status"),
                retry_at: number(q, "retryAt"),
                executor: text(q, "executor"),
                only_this: flag(q, "onlyThis"),
                left_codex: q.get("movedFrom").is_some_and(|m| text(m, "from") == "codex" || texts(m, "via").iter().any(|v| v == "codex")),
            };
            Value::Bool(s::codex_may_pull(&t(), &queued, &texts(i, "busy"), flag(i, "heavy"), number(i, "now").unwrap()))
        }
        other => panic!("{other}"),
    }
}

#[test]
fn the_guard_and_the_gates_match_the_typescript() {
    let mut wrong = Vec::new();
    for (line, _) in golden::cases("leak-guard") {
        // The fixture splits key shapes with a mark (see the generator).
        let line = line.replace('⟂', "");
        let case = Value::parse(&line).expect("a case");
        let got = answer(&text(&case, "fn"), case.get("in").unwrap()).write();
        if got != case.get("out").unwrap().write() {
            wrong.push(format!("{line}\n  got {got}"));
        }
    }
    assert!(wrong.is_empty(), "{} differ, first:\n{}", wrong.len(), wrong[..wrong.len().min(8)].join("\n"));
}

#[test]
fn a_text_that_cannot_be_checked_is_refused() {
    let guard = g::Context { never_send: vec!["x".repeat(2_000_000)], ..Default::default() };
    assert_eq!(g::redact("anything", &guard), Err(g::Refused));
    let stopped = h::Stopped { by: "Claude".into(), status: "failed".into(), summary: "left: the tests".into(), ..Default::default() };
    assert_eq!(h::build_note(&stopped, &guard), Err(g::Refused));
    assert_eq!(h::server_drop_note(1, "", "left: x", "", &guard), Err(g::Refused));
    // A run whose output cannot be checked is stopped.
    assert!(g::read_leaks("anything", &guard).is_some());
}

#[test]
fn a_note_never_holds_what_the_guard_hides() {
    let key = format!("ghp_{}", "aZ3kQ9mT7pL2xV8nR4wY6sD1fG5hJ0cBaZ3k");
    let stopped = h::Stopped { by: "Claude".into(), status: "failed".into(), summary: format!("left: {key}"), fail_note: "password=hunter22".into(), ..Default::default() };
    let note = h::build_note(&stopped, &g::Context::default()).unwrap();
    assert!(note.contains("[key hidden]") && note.contains("[password hidden]"), "{note}");
    assert!(!note.contains(&key) && !note.contains("hunter22"), "{note}");
}
