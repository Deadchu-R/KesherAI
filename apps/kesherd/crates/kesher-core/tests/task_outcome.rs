//! K105: the run-end decisions give what the TypeScript gives (tools/identity/fixtures/task-outcome.ts writes the
//! fixture).

mod golden;

use kesher_core::json::{Value, Wire};
use kesher_core::tasks::outcome as o;

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn items<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let s = |k: &str| text(k).unwrap_or_default();
    let number = |k: &str| i.get(k).and_then(Value::as_f64);
    let n = |k: &str| number(k).unwrap_or(0.0);
    let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
    let word = |v: Option<&str>| v.map_or(Value::Null, Value::text);
    let chain = || -> Vec<o::ChainStep> {
        items(i, "chain").iter().map(|c| o::ChainStep { by: c.get("by").and_then(Value::as_str).unwrap().into(), status: c.get("status").and_then(Value::as_str).unwrap().into() }).collect()
    };
    match function {
        "classifyFailure" => {
            let string = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
            let input = o::FailureInput {
                status: s("status").into(),
                note: s("note").into(),
                steps: items(i, "steps").iter().map(|x| o::Step { code: string(x, "code"), reason: string(x, "reason") }).collect(),
                checks: items(i, "checks").iter().map(|x| o::Check { name: string(x, "name").unwrap(), ok: x.get("ok") == Some(&Value::Bool(true)) }).collect(),
                files: n("files") as usize,
                pushed: flag("pushed"),
                http: number("http").map(|h| h as u32),
            };
            o::classify_failure(&input).map_or(Value::Null, |f| object(vec![("side", Value::text(f.side)), ("code", Value::text(f.code)), ("detail", word(f.detail.as_deref()))]))
        }
        "classifyStepError" => {
            let (reason, side, code) = o::classify_step_error(s("error"));
            Value::Arr(vec![Value::Str(reason), Value::text(side), Value::text(code)])
        }
        "quotaUntil" => {
            let (until, estimated) = o::quota_until(s("msg"), n("now"));
            object(vec![("until", Value::number(until)), ("estimated", Value::Bool(estimated))])
        }
        "errorFlags" => {
            let m = s("msg");
            [o::is_quota_error(m), o::is_concurrency_error(m), o::is_provider_transient_error(m), o::retryable(m), o::search_retry_due(m, false)].to_vec().to_value()
        }
        "cleanProviderError" => Value::Str(o::clean_provider_error(s("msg"), n("max") as usize)),
        "ghostcliErrorClass" => Value::text(o::ghostcli_error_class(s("msg"), false)),
        "ghostcliLanes" => Value::number(o::ghostcli_lanes(number("parallel"), n("serialUntil"), n("now"))),
        "numbers" => Value::Arr(vec![Value::number(o::ghostcli_busy_wait(n("n") as u32) as f64), Value::number(o::search_backoff_ms(n("n") as i64) as f64)]),
        "requestBudget" => Value::number(o::request_budget(text("size"), n("base"))),
        "isScratchFile" => Value::Bool(o::is_scratch_file(s("path"))),
        "claudeHandoffTarget" => word(o::claude_handoff_target(text("kind"), s("runBy"), flag("onlyThis"), number("code").map(|c| c as u32))),
        "handoffWorth" => Value::Bool(o::handoff_worth(s("status"), n("files") as usize, flag("pushed"), s("summary"), flag("blocked"))),
        "leftoverSize" => Value::text(o::leftover_size(s("size"), n("done") as usize)),
        "chain" => {
            let c = chain();
            Value::Arr(vec![Value::number(o::stops_in_row(&c, "claude") as f64), o::stopped_executors(&c).to_value(), Value::Bool(o::claude_keeps("claude", "partial", &c))])
        }
        "review" => {
            let decision = o::active_decision(number("endedAt"), text("decision").map(|d| (d, n("at"))));
            let a = o::review_actions(s("status"), flag("branch"), flag("pushed"), decision);
            let actions = object(vec![("approve", Value::Bool(a.approve)), ("reject", Value::Bool(a.reject)), ("changes", Value::Bool(a.changes))]);
            Value::Arr(vec![word(decision), actions])
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_decisions_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("task-outcome") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
