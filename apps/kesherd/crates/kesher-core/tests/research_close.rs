//! UA5.4: closing research, the prompts' rows and the research merge answer as the TypeScript does
//! (tools/identity/fixtures/research-close.ts writes the fixture; made-up data only, and no git runs: the fixture holds
//! what each run answered). Objects are compared whatever order their members are in.

mod golden;
mod same;

use std::collections::HashSet;

use kesher_core::json::Value;
use kesher_core::research_close as r;
use kesher_core::research_queue as queue;
use same::{flag, list, num, object, s, sorted, strings, text};

fn opt(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn number(n: u64) -> Value {
    Value::number(n as f64)
}

fn or_null<T>(v: Option<T>, make: impl Fn(T) -> Value) -> Value {
    v.map_or(Value::Null, make)
}

fn requests(v: &Value) -> Vec<(String, r::OpenRequest)> {
    let Value::Obj(members) = v else { panic!("requests") };
    members.iter().map(|(k, x)| (k.clone(), r::OpenRequest { id: num(x, "id") as u64, kind: text(x, "kind").into(), title: text(x, "title").into(), topic: text(x, "topic").into(), status: text(x, "status").into() })).collect()
}

fn prompt(v: &Value) -> r::Prompt {
    r::Prompt {
        id: num(v, "id") as u64,
        title: text(v, "title").into(),
        ref_: opt(v, "ref"),
        at: num(v, "at"),
        done_at: v.get("doneAt").and_then(Value::as_f64),
        status: text(v, "status").into(),
        read_fail: opt(v, "readFail"),
        deep: flag(v, "deep"),
        cancelled: flag(v, "cancelled"),
        chat: opt(v, "chat"),
        report: opt(v, "report"),
    }
}

fn row(row: r::Row) -> Value {
    let mut m = vec![("id", s(&row.id)), ("n", number(row.n)), ("title", s(&row.title)), ("state", s(row.state)), ("deep", Value::Bool(row.deep)), ("at", Value::number(row.at))];
    m.extend(row.failure.map(|x| ("failure", s(&x))));
    m.extend(row.done_at.map(|x| ("doneAt", Value::number(x))));
    m.extend(row.chat.map(|x| ("chat", s(&x))));
    m.extend(row.report.map(|x| ("report", s(&x))));
    object(m)
}

struct Fake<'a> {
    answers: &'a [Value],
    index: &'a str,
    calls: Vec<Value>,
}

impl r::Repo for Fake<'_> {
    fn git(&mut self, args: &[&str], timeout_ms: Option<u64>) -> Result<r::Ran, String> {
        self.calls.push(Value::Arr(vec![s("git"), Value::Arr(args.iter().map(|a| s(a)).collect()), or_null(timeout_ms, number)]));
        let (first, rest) = self.answers.split_first().expect("an answer for every run");
        self.answers = rest;
        Ok(r::Ran { code: num(first, "code") as i32, out: text(first, "out").into() })
    }
    fn write(&mut self, path: &str, body: &str) -> Result<(), String> {
        self.calls.push(Value::Arr(vec![s("write"), s(path), s(body)]));
        Ok(())
    }
    fn read(&mut self, path: &str) -> Result<String, String> {
        self.calls.push(Value::Arr(vec![s("read"), s(path)]));
        Ok(self.index.into())
    }
}

fn answer(name: &str, i: &Value) -> Value {
    match name {
        "close" => {
            let reqs = requests(i.get("requests").expect("requests"));
            let report = i.get("report").expect("report");
            let results: Vec<(Option<u64>, String)> = list(i, "results").iter().map(|x| (x.get("reqId").and_then(Value::as_f64).map(|n| n as u64), text(x, "title").into())).collect();
            object(vec![
                ("topic", s(&r::normalize_topic(text(report, "title")))),
                ("found", or_null(r::request_for_report(&reqs, text(report, "title"), report.get("researchId").and_then(Value::as_str)), |x| number(x.id))),
                ("answered", Value::Arr(r::answered_ids(&reqs, &results, text(i, "log")).into_iter().map(number).collect())),
            ])
        }
        "queue" => {
            let next = r::close_in_queue(&queue::clean(i.get("q").expect("q")), num(i, "id") as u64);
            object(vec![
                ("submitted", Value::Arr(next.submitted.iter().map(|&n| number(n)).collect())),
                ("leases", Value::Arr(next.leases.iter().map(|(k, _)| s(k)).collect())),
            ])
        }
        "rows" => {
            let prompts: Vec<r::Prompt> = list(i, "prompts").iter().map(prompt).collect();
            let tasks: HashSet<String> = strings(i, "tasks").into_iter().collect();
            let numbers = r::research_numbers(&prompts).into_iter().map(|(task, n)| Value::Arr(vec![s(&task), number(n)]));
            object(vec![("numbers", Value::Arr(numbers.collect())), ("rows", Value::Arr(r::prompt_only_rows(&prompts, &tasks).into_iter().map(row).collect()))])
        }
        "numbered" => s(&r::numbered_title(text(i, "title"), i.get("n").and_then(Value::as_f64).map(|n| n as u64))),
        "path" => Value::Bool(r::research_path_allowed(i.as_str().expect("a path"))),
        "index" => s(&r::index_with_line(text(i, "index"), text(i, "id"), text(i, "title"))),
        "publish" => {
            let report = i.get("report").expect("report");
            let author = strings(i, "author");
            let author: Vec<&str> = author.iter().map(String::as_str).collect();
            let mut fake = Fake { answers: list(i, "answers"), index: text(i, "index"), calls: Vec::new() };
            let done = r::publish_research(&mut fake, text(report, "id"), text(report, "title"), text(report, "text"), &author);
            object(vec![("calls", Value::Arr(fake.calls)), ("ok", or_null(done.as_ref().ok(), |x| s(x))), ("error", or_null(done.as_ref().err(), |x| s(x)))])
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("research-close");
    assert!(cases.len() > 900, "{}", cases.len());
    for (line, case) in &cases {
        let made = answer(text(case, "fn"), case.get("i").expect("in"));
        assert_eq!(sorted(&made).write(), sorted(case.get("o").expect("out")).write(), "{line}");
    }
}
