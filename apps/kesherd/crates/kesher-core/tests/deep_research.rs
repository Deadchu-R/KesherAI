use kesher_base::json::Value;
use kesher_core::deep_research::*;

fn text<'a>(case: &'a Value, key: &str) -> &'a str {
    case.get(key).and_then(Value::as_str).expect("a text")
}

fn strings(case: &Value, key: &str) -> Vec<String> {
    let Some(Value::Arr(items)) = case.get(key) else { panic!("a list") };
    items.iter().filter_map(|i| i.as_str().map(str::to_owned)).collect()
}

fn texts(items: Vec<String>) -> Value {
    Value::Arr(items.into_iter().map(Value::text).collect())
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_owned(), v)).collect())
}

fn num(n: impl ToString) -> Value {
    Value::Num(n.to_string())
}

fn sources(case: &Value) -> Vec<Source> {
    let Some(Value::Arr(items)) = case.get("sources") else { return Vec::new() };
    items.iter().enumerate().map(|(i, s)| Source { n: i + 1, url: text(s, "url").into(), title: text(s, "title").into() }).collect()
}

fn messages(all: [(&str, String); 2]) -> Value {
    Value::Arr(all.into_iter().map(|(role, content)| obj(vec![("role", Value::text(role)), ("content", Value::text(content))])).collect())
}

fn result(case: &Value) -> Value {
    match text(case, "kind") {
        "words" => Value::Arr(vec![num(RESEARCH_PARTS), num(RESEARCH_MINUTES), Value::text(REPORT_INCOMPLETE), Value::text(NO_SEARCH_NOTE)]),
        "task" => Value::text(research_task(text(case, "question"), text(case, "sub"))),
        "sources" => {
            let both = [text(case, "text").to_owned(), text(case, "text").to_owned()];
            Value::Arr(collect_sources(&both).into_iter().map(|s| obj(vec![("n", num(s.n)), ("url", Value::text(s.url)), ("title", Value::text(s.title))])).collect())
        }
        "body" => {
            let (body, list) = (text(case, "body"), sources(case));
            Value::Arr(vec![
                Value::Bool(is_hebrew(body)),
                Value::text(assemble_report(body, &list, false)),
                Value::text(assemble_report(body, &list, true)),
                Value::text(assemble_report(body, &[], false)),
                Value::text(report_title(body, "the *question*")),
                Value::Bool(ends_cut(body)),
                texts(empty_sections(body)),
            ])
        }
        "question" => {
            let question = text(case, "question");
            let want = report_wants(question);
            let findings = [("s1".to_owned(), "f".repeat(8100)), ("s2".to_owned(), "t".to_owned())];
            let mut wanted = Vec::new();
            wanted.extend(want.words.map(|w| ("words", num(w))));
            wanted.extend(want.tasks.then_some(("tasks", Value::Bool(true))));
            let words = want.words.unwrap_or(1200);
            Value::Arr(vec![
                obj(wanted),
                messages(writer_messages(question, &findings, &sources(case), want)),
                messages(writer_messages(question, &[], &[], ReportWants::default())),
                num(writer_budget(words, false)),
                num(writer_budget(words, true)),
            ])
        }
        "reasons" => {
            let failures = strings(case, "failures");
            Value::Arr(vec![texts(failures.iter().map(|f| clean_reason(f)).collect()), Value::text(no_search_note(&failures))])
        }
        "tool" => tool(case.get("scenario").expect("a scenario")),
        "spec" => research_tool_spec(),
        "report" => report(case.get("scenario").expect("a scenario")),
        kind => panic!("unexpected case: {kind}"),
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/deep_research.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        assert_eq!(result(&case).write(), case.get("result").expect("a result").write(), "{:.300}", line);
    }
}

/// Plays a scenario's model, search and pages, and records what was asked of them.
struct Play<'a> {
    scenario: &'a Value,
    replies: std::cell::Cell<usize>,
    calls: std::cell::RefCell<Vec<Value>>,
    logs: std::cell::RefCell<Vec<Value>>,
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    match value.get(key) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn one(key: &str, value: Value) -> Value {
    Value::Obj(vec![(key.into(), value)])
}

impl ReportDeps for Play<'_> {
    fn model(&self, messages: &[(&str, &str)], max_tokens: u32) -> Result<Reply, String> {
        let asked = messages
            .iter()
            .map(|(role, content)| Value::Obj(vec![("role".into(), Value::text(*role)), ("content".into(), Value::text(*content))]))
            .collect();
        self.calls.borrow_mut().push(Value::Obj(vec![("model".into(), Value::Arr(asked)), ("maxTokens".into(), Value::number(f64::from(max_tokens)))]));
        let at = self.replies.get();
        self.replies.set(at + 1);
        let Some(Value::Arr(reply)) = list(self.scenario, "replies").get(at) else { panic!("no reply {at}") };
        Ok(Reply { text: reply[0].as_str().unwrap_or("").to_owned(), truncated: matches!(reply.get(1), Some(Value::Bool(true))) })
    }
    fn search(&self, query: &str) -> Result<Vec<Found>, Vec<String>> {
        self.calls.borrow_mut().push(one("search", Value::text(query)));
        if self.scenario.get("fails").is_some() {
            return Err(list(self.scenario, "fails").iter().filter_map(|f| f.as_str().map(str::to_owned)).collect());
        }
        let hits = self.scenario.get("hits").and_then(Value::as_f64).unwrap_or(0.0) as usize;
        Ok((0..hits).map(|n| Found { title: format!("T{n} [x]"), url: format!("https://example.com/{n}"), snippet: format!("snippet {n}") }).collect())
    }
    fn read(&self, url: &str) -> Result<String, String> {
        self.calls.borrow_mut().push(one("read", Value::text(url)));
        match self.scenario.get("page").and_then(Value::as_str) {
            Some(page) if !page.is_empty() => Ok(page.to_owned()),
            _ => Err("no page".into()),
        }
    }
    fn aborted(&self) -> Option<String> {
        self.scenario.get("stop").and_then(Value::as_str).map(str::to_owned)
    }
    fn log(&self, line: &str) {
        self.logs.borrow_mut().push(Value::text(line));
    }
}

fn report(scenario: &Value) -> Value {
    let play = Play { scenario, replies: Default::default(), calls: Default::default(), logs: Default::default() };
    let question = scenario.get("question").and_then(Value::as_str).expect("a question");
    let out = match research_report(question, &play) {
        Ok(report) => one("report", Value::text(report)),
        Err(why) => one("error", Value::text(why)),
    };
    Value::Obj(vec![
        ("out".into(), out),
        ("calls".into(), Value::Arr(play.calls.take())),
        ("logs".into(), Value::Arr(play.logs.take())),
    ])
}

struct Chat<'a> {
    scenario: &'a Value,
    calls: std::cell::RefCell<Vec<Value>>,
    started: std::cell::Cell<usize>,
    stopped: std::cell::Cell<bool>,
}

fn word(value: &Value, key: &str) -> Option<String> {
    value.get(key).and_then(Value::as_str).map(str::to_owned)
}

impl Chat<'_> {
    fn call(&self, kind: &str, value: Value) {
        self.calls.borrow_mut().push(one(kind, value));
    }
}

impl ToolDeps for Chat<'_> {
    fn in_chat(&self) -> bool {
        !matches!(self.scenario.get("chat"), Some(Value::Bool(false)))
    }
    fn current_model(&self) -> Option<String> {
        word(self.scenario, "lead")
    }
    fn limits(&self) -> (Option<f64>, Option<f64>) {
        let n = |key| self.scenario.get(key).and_then(Value::as_f64);
        (n("minutes"), n("steps"))
    }
    fn model_for(&self) -> Option<Result<Option<HelperModel>, String>> {
        let chosen = self.scenario.get("chooser")?;
        Some(Ok(word(chosen, "modelId").map(|model_id| HelperModel {
            model_id,
            label: word(chosen, "label").unwrap_or_default(),
            local: matches!(chosen.get("local"), Some(Value::Bool(true))),
            note: word(chosen, "note"),
            note_he: word(chosen, "noteHe"),
            cloud: matches!(chosen.get("cloud"), Some(Value::Bool(true))),
        })))
    }
    fn new_plan_id(&self) -> String {
        "P".into()
    }
    fn start(&self, info: Value, _model: &HelperModel) -> String {
        self.call("start", info);
        self.started.set(self.started.get() + 1);
        format!("r{}", self.started.get() - 1)
    }
    fn wait(&self, ids: &[String], cap_ms: u64) {
        assert_eq!(cap_ms, 15 * 60_000);
        self.call("wait", Value::Arr(ids.iter().map(|id| Value::text(id.as_str())).collect()));
        self.stopped.set(matches!(self.scenario.get("stop"), Some(Value::Bool(true))));
    }
    fn aborted(&self) -> bool {
        self.stopped.get()
    }
    fn get(&self, id: &str) -> Option<Ended> {
        let run = list(self.scenario, "runs").get(id[1..].parse::<usize>().ok()?)?;
        Some(Ended {
            title: word(run, "title")?,
            state: word(run, "state")?,
            error: word(run, "error"),
            report: word(run, "report"),
            full: word(run, "full"),
        })
    }
    fn revise_plan(&self, _plan_id: &str, change: Value) {
        self.call("plan", change);
    }
    fn progress(&self, text: &str) {
        self.call("progress", Value::text(text));
    }
    fn write(&self, model: &str, messages: &[(&str, &str)]) -> Result<String, String> {
        let pairs = messages.iter().map(|(role, content)| Value::Arr(vec![Value::text(*role), Value::text(*content)])).collect();
        self.call("write", Value::Arr(vec![Value::text(model), Value::Arr(pairs)]));
        word(self.scenario, "body").ok_or_else(|| "model down".into())
    }
    fn save(&self, title: &str, text: &str) -> Option<(String, u32)> {
        self.call("save", Value::Arr(vec![Value::text(title), Value::text(text)]));
        let doc = self.scenario.get("doc")?;
        Some((word(doc, "id")?, doc.get("ver").and_then(Value::as_f64)? as u32))
    }
}

fn tool(scenario: &Value) -> Value {
    let chat = Chat { scenario, calls: Default::default(), started: Default::default(), stopped: Default::default() };
    let call = word(scenario, "call");
    let input = scenario.get("input").expect("an input");
    let out = match run_research_tool(input, call.as_deref(), &chat) {
        Ok(output) => one("output", Value::text(output)),
        Err(why) => one("error", Value::text(why)),
    };
    Value::Obj(vec![("out".into(), out), ("calls".into(), Value::Arr(chat.calls.take()))])
}
