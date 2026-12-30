//! Replay the TypeScript research search and report sync cases with in-memory fakes.

mod same;

use std::collections::HashMap;

use kesher_core::{chat_schedule::js_string, json::Value, research_search as r};
use same::{flag, object, s, text};

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else { panic!("expected an array: {}", value.write()) };
    items
}

fn strings<'a>(items: impl IntoIterator<Item = &'a str>) -> Value {
    Value::Arr(items.into_iter().map(s).collect())
}

fn search_error(error: &r::ResearchSearchError) -> Value {
    object(vec![
        ("name", s("ResearchSearchError")),
        ("message", s(&error.to_string())),
        ("failures", Value::Arr(error.failures.clone())),
    ])
}

struct Searches<'a> {
    step: &'a Value,
    calls: Vec<Value>,
}

impl Searches<'_> {
    fn answer(&mut self, backend: &str, query: &str, aborted: bool) -> r::SearchAnswer {
        self.calls.push(Value::Arr(vec![s(backend), s(query), Value::Bool(aborted)]));
        let answer = self.step.get(backend).expect("scripted answer");
        match answer.get("error") {
            Some(error) => Err(error.clone()),
            None => Ok(array(answer.get("hits").expect("hits")).to_vec()),
        }
    }
}

impl r::SearchBackends for Searches<'_> {
    fn redact(&self, query: &str) -> String {
        query.replacen("[omit]", "[hidden]", 1)
    }

    fn web(&mut self, query: &str, aborted: bool) -> r::SearchAnswer {
        self.answer("web", query, aborted)
    }

    fn has_grounded(&self) -> bool {
        self.step.get("grounded").is_some()
    }

    fn now(&self) -> i64 {
        self.step.get("now").and_then(Value::as_f64).map_or(1_795_822_200_000, |now| now as i64)
    }

    fn grounded(&mut self, query: &str, aborted: bool) -> r::SearchAnswer {
        self.answer("grounded", query, aborted)
    }
}

fn search_case(steps: &[Value]) -> Value {
    let mut search = r::ResearchSearch::default();
    let mut results = Vec::new();
    let mut calls = Vec::new();
    for step in steps {
        let mut backend = Searches { step, calls: Vec::new() };
        let query = step.get("query").and_then(Value::as_str).unwrap_or("");
        let repeats = step.get("repeats").and_then(Value::as_f64).unwrap_or(1.0) as usize;
        let mut result = None;
        for _ in 0..repeats {
            result = Some(search.search(&mut backend, query, flag(step, "aborted")));
        }
        results.push(match result.expect("step ran at least once") {
            Ok(hits) => object(vec![("hits", Value::Arr(hits))]),
            Err(r::SearchFailure::Backends(error)) => object(vec![("error", search_error(&error))]),
            Err(r::SearchFailure::Aborted(error)) => object(vec![("error", error)]),
        });
        calls.extend(backend.calls);
    }
    object(vec![("results", Value::Arr(results)), ("calls", Value::Arr(calls))])
}

struct Worktree<'a> {
    replies: &'a Value,
    author: &'a [&'a str],
    used: HashMap<String, usize>,
    calls: Vec<Value>,
}

impl r::ReportWorktree for Worktree<'_> {
    fn git(&mut self, worktree: &str, args: &[&str], timeout_ms: Option<u64>) -> r::GitReply {
        let timeout = timeout_ms.map_or(Value::Null, |ms| Value::number(ms as f64));
        self.calls.push(Value::Arr(vec![s("git"), s(worktree), strings(args.iter().copied()), timeout]));
        let command = args.strip_prefix(self.author).unwrap_or(args)[0];
        let index = self.used.entry(command.into()).or_default();
        let reply = self.replies.get(command).and_then(|replies| array(replies).get(*index));
        *index += 1;
        if let Some(reply) = reply {
            return r::GitReply { code: same::num(reply, "code") as i32, out: text(reply, "out").into() };
        }
        let out = match command {
            "diff" => format!("{}/gemini-a.md\r\n", r::REPORT_DIR),
            "rev-parse" => "abc123\n".into(),
            _ => String::new(),
        };
        r::GitReply { code: 0, out }
    }

    fn write(&mut self, path: &str, contents: &str) -> Result<(), String> {
        self.calls.push(Value::Arr(vec![s("write"), s(path), s(contents)]));
        Ok(())
    }
}

fn reports(value: &Value) -> Vec<r::Report> {
    array(value).iter().map(|report| r::Report {
        name: js_string(report.get("name")),
        text: report.get("text").and_then(Value::as_str).unwrap_or("").into(),
    }).collect()
}

fn sync_case(input: &[Value]) -> Value {
    let author: Vec<_> = array(&input[2]).iter().map(|arg| arg.as_str().expect("author argument")).collect();
    let mut worktree = Worktree { replies: &input[1], author: &author, used: HashMap::new(), calls: Vec::new() };
    let answer = match r::sync_reports(&mut worktree, "worktree", &reports(&input[0]), &author) {
        Ok(commit) => ("commit", commit.as_deref().map_or(Value::Null, s)),
        Err(error) => ("error", s(&error)),
    };
    object(vec![answer, ("calls", Value::Arr(worktree.calls))])
}

fn number(value: &Value) -> f64 {
    match value {
        Value::Null | Value::Bool(false) => 0.0,
        Value::Bool(true) => 1.0,
        _ => value.as_f64().unwrap_or_else(|| js_string(Some(value)).parse().unwrap_or(f64::NAN)),
    }
}

fn run(op: &str, input: &Value) -> Value {
    match op {
        "NO_SEARCH_START" => s(r::NO_SEARCH_START),
        "GROUNDED_DAILY_CAP" => Value::number(f64::from(r::GROUNDED_DAILY_CAP)),
        "GROUNDED_COOLDOWN_MS" => Value::number(r::GROUNDED_COOLDOWN_MS as f64),
        "REPORT_DIR" => s(r::REPORT_DIR),
        "SYNC_GAP_MS" => Value::number(r::SYNC_GAP_MS),
        "MAX_BATCH" => Value::number(r::MAX_BATCH as f64),
        "ResearchSearchError" => search_error(&r::ResearchSearchError { failures: array(input).to_vec() }),
        "failuresOf" => strings(r::failures_of(input).iter().map(String::as_str)),
        "researchSearch" => search_case(array(input)),
        "reportPathAllowed" => Value::Bool(r::report_path_allowed(&js_string(Some(input)))),
        "syncDue" => {
            let args = array(input);
            Value::Bool(r::sync_due(number(&args[0]), args.get(1).map(number), args.get(2).map(number)))
        }
        "reportHash" => {
            let hash = match input {
                Value::Arr(bytes) => r::report_hash(bytes.iter().map(|byte| number(byte) as u8).collect::<Vec<_>>()),
                _ => r::report_hash(input.as_str().expect("report text")),
            };
            s(&hash)
        }
        "scrubReport" => {
            let args = array(input);
            let sample = ["sample", "example.invalid"].join(&char::from(64).to_string());
            let account = ["fixture", "account"].join("-");
            let home = ["", "virtual", "profiles", &account].join("/");
            let contents = args[0].as_str().expect("report text")
                .replace("[contact]", &sample)
                .replace("[home]", &home)
                .replace("[account]", &account);
            let has_profile = args[1] == Value::Bool(true);
            s(&r::scrub_report(&contents, has_profile.then_some(&account), has_profile.then_some(&home)))
        }
        "newReports" => {
            let args = array(input);
            Value::Arr(r::new_reports(&reports(&args[0]), &args[1]).into_iter().map(|(report, hash)| {
                object(vec![("name", s(&report.name)), ("text", s(&report.text)), ("hash", s(&hash))])
            }).collect())
        }
        "syncReports" => sync_case(array(input)),
        _ => panic!("unknown research fixture operation: {op}"),
    }
}

#[test]
fn research_search_matches_typescript() {
    let fixture = include_str!("fixtures/research_search.jsonl");
    assert!(!fixture.is_empty());
    for (index, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).expect("JSON fixture");
        let op = text(&case, "op");
        let actual = run(op, case.get("input").expect("fixture input"));
        let expected = case.get("output").expect("fixture output");
        assert_eq!(actual.write(), expected.write(), "{op}, fixture line {}", index + 1);
    }
}
