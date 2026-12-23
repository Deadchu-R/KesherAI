//! K105: the diff reader, the failure hints and summary and the handoff words are the TypeScript's
//! (tools/identity/fixtures/task-views.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::tasks::views::*;

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn num(n: usize) -> Value {
    Value::number(n as f64)
}

fn file(f: &DiffFile) -> Value {
    let mut out = vec![("path", Value::text(&f.path)), ("status", Value::text(f.status)), ("added", num(f.added)), ("removed", num(f.removed)), ("binary", Value::Bool(f.binary))];
    if let Some(old) = &f.old_path {
        out.push(("oldPath", Value::text(old)));
    }
    if f.truncated {
        out.push(("truncated", Value::Bool(true)));
    }
    if let Some(patch) = &f.patch {
        out.push(("patch", Value::text(patch)));
    }
    obj(out)
}

fn sides(counts: &[usize; 5]) -> Value {
    obj(SIDES.iter().zip(counts).map(|(s, n)| (*s, num(*n))).collect())
}

/// The same members in any order.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Obj(x), Value::Obj(y)) => x.len() == y.len() && x.iter().all(|(k, v)| b.get(k).is_some_and(|w| same(v, w))),
        (Value::Arr(x), Value::Arr(y)) => x.len() == y.len() && x.iter().zip(y).all(|(v, w)| same(v, w)),
        _ => a == b,
    }
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let number = |v: &Value, k: &str| v.get(k).and_then(Value::as_f64);
    match function {
        "diff" => {
            let limits = match i.get("limits").filter(|l| **l != Value::Null) {
                Some(l) => DiffLimits { files: number(l, "files").unwrap() as usize, patch_chars: number(l, "patchChars").unwrap() as usize, total_chars: number(l, "totalChars").unwrap() as usize },
                None => REVIEW_LIMITS,
            };
            let d = parse_unified_diff(&text(i, "text").unwrap(), &limits);
            obj(vec![("files", Value::Arr(d.files.iter().map(file).collect())), ("totalFiles", num(d.total_files)), ("truncated", Value::Bool(d.truncated))])
        }
        "hints" => Value::Arr(HINTS.iter().map(|h| Value::Arr([h.0, h.1, h.2, h.3].into_iter().map(Value::text).collect())).collect()),
        "summary" => {
            let rows: Vec<FailureRow> = list(i.get("rows"))
                .iter()
                .map(|r| FailureRow { id: text(r, "id").unwrap(), title: text(r, "title").unwrap(), run_by: text(r, "runBy").unwrap(), side: text(r, "side").unwrap(), code: text(r, "code").unwrap(), detail: text(r, "detail"), at: number(r, "at").unwrap() })
                .collect();
            let days = number(i, "days").unwrap();
            let s = summarize_failures(&rows, days, number(i, "now").unwrap());
            let codes: Vec<Value> = s
                .by_code
                .iter()
                .map(|c| {
                    let (id, title, executor, detail) = &c.example;
                    let mut example = vec![("id", Value::text(id)), ("title", Value::text(title)), ("executor", Value::text(executor))];
                    if let Some(d) = detail {
                        example.push(("detail", Value::text(d)));
                    }
                    obj(vec![("code", Value::text(&c.code)), ("side", Value::text(&c.side)), ("count", num(c.count)), ("example", obj(example))])
                })
                .collect();
            let executors = s.by_executor.iter().map(|e| obj(vec![("executor", Value::text(&e.executor)), ("total", num(e.total)), ("bySide", sides(&e.by_side)), ("topCode", Value::text(&e.top_code))])).collect();
            let top = codes.iter().take(5).cloned().collect();
            obj(vec![("days", Value::number(days)), ("total", num(s.total)), ("bySide", sides(&s.by_side)), ("byCode", Value::Arr(codes)), ("top", Value::Arr(top)), ("byExecutor", Value::Arr(executors))])
        }
        "head" => Value::Str(handoff_prompt_head(&text(i, "note").unwrap(), text(i, "branch").as_deref())),
        "chain" => {
            let chain: Vec<ShownStep> = list(i.get("chain"))
                .iter()
                .map(|c| ShownStep { by: c.get("by").and_then(Value::as_str).unwrap(), status: c.get("status").and_then(Value::as_str).unwrap(), free: c.get("free") == Some(&Value::Bool(true)), files: number(c, "files").unwrap_or(0.0) as usize })
                .collect();
            Value::Str(handoff_chain_text(&chain, i.get("he") == Some(&Value::Bool(true))))
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("task-views") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if !same(&got, case.get("out").expect("out")) {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(4).cloned().collect::<Vec<_>>().join("\n"));
}
