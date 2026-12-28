//! CP7.7: the ask notes give what the TypeScript gives (tools/identity/fixtures/ask-note.ts writes the fixture; made-up
//! data only).

mod golden;

use kesher_core::ask_note as a;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).expect("text")
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn action(v: &Value) -> a::AskAction {
    let s = |key: &str| text(v, key).to_string();
    match text(v, "route") {
        "quick-run" => a::AskAction::QuickRun { request_id: s("requestId") },
        "quick-cancel" => a::AskAction::QuickCancel { request_id: s("requestId") },
        "quick-approve" => a::AskAction::QuickApprove { conv_id: s("convId"), request_id: s("requestId"), allow: s("decision") == "allow" },
        "quick-answer" => a::AskAction::QuickAnswer { conv_id: s("convId"), question_id: s("questionId"), text: s("text") },
        "quick-stop" => a::AskAction::QuickStop { task_id: s("taskId") },
        other => panic!("unknown route {other}"),
    }
}

fn read_meta(v: &Value) -> a::AskMeta {
    let s = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
    a::AskMeta { title: s("title"), high_risk: s("risk").as_deref() == Some("high"), challenge: s("challenge") }
}

struct Inbox {
    message: bool,
    run: String,
    calls: std::rc::Rc<std::cell::RefCell<Vec<Value>>>,
}

impl Inbox {
    fn note(&self, what: &str, id: &str, allow: bool, by: &str) {
        let call = [what, id, if allow { "allow" } else { "deny" }, by].map(Value::text).to_vec();
        self.calls.borrow_mut().push(Value::Arr(call));
    }
}

impl a::InboxAnswers for Inbox {
    fn answer_message(&mut self, id: &str, allow: bool, by: &str) -> Result<bool, String> {
        self.note("message", id, allow, by);
        Ok(self.message)
    }
    fn answer_run(&mut self, id: &str, allow: bool, by: &str) -> Result<bool, String> {
        self.note("run", id, allow, by);
        match self.run.as_str() {
            "yes" => Ok(true),
            "no" => Ok(false),
            why => Err(why.to_string()),
        }
    }
}

#[test]
fn the_asks_match_the_typescript() {
    let mut book = a::AskCodes::new();
    let mut codes: Vec<String> = Vec::new();
    let actions = |cases: &[(String, Value)]| cases.iter().filter(|(_, c)| text(c, "fn") == "path").map(|(_, c)| action(c.get("action").expect("action"))).collect::<Vec<_>>();
    let cases = golden::cases("ask-note");
    let listed = actions(&cases);
    let mut checked = 0;
    for (line, case) in &cases {
        let lang = || case.get("lang").and_then(Value::as_str);
        let got = match text(case, "fn") {
            "line" => Value::Str(a::ask_question_line(text(case, "in"), text(case, "home"))),
            "label" => Value::text(a::ask_label(text(case, "key"), lang()).expect("a label")),
            "say" => Value::text(a::ask_line(text(case, "key"), lang()).expect("a line")),
            "path" => Value::Str(a::ask_button_path(&action(case.get("action").expect("action")), "CODE")),
            "book" => {
                let now = number(case, "now").expect("now");
                match text(case, "op") {
                    "issue" => {
                        let Some(Value::Arr(list)) = case.get("list") else { panic!("list") };
                        let picked = list.iter().map(|i| listed[i.as_f64().expect("an index") as usize].clone()).collect();
                        let meta = case.get("meta").filter(|m| **m != Value::Null).map(read_meta);
                        let new = book.issue(text(case, "group"), picked, number(case, "ms").unwrap_or(a::ASK_CODE_MS), meta, now).expect("random bytes");
                        for code in &new {
                            assert!(code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'), "{code}");
                            assert!(!codes.contains(code));
                        }
                        let lengths = Value::Arr(new.iter().map(|c| Value::number(c.len() as f64)).collect());
                        codes.extend(new);
                        lengths
                    }
                    "take" => {
                        let code = codes.get(number(case, "code").expect("code") as usize).map_or("nothing", String::as_str);
                        match book.take(code, text(case, "route"), case.get("decision").and_then(Value::as_str), now) {
                            a::AskTake::Gone => Value::text("gone"),
                            a::AskTake::Answered => Value::text("answered"),
                            a::AskTake::Action { action, meta: kept } => {
                                let mut out = vec![("action", action.value())];
                                if let Some(m) = kept {
                                    let mut fields = Vec::new();
                                    fields.extend(m.title.map(|t| ("title", Value::Str(t))));
                                    fields.extend(m.high_risk.then(|| ("risk", Value::text("high"))));
                                    fields.extend(m.challenge.map(|c| ("challenge", Value::Str(c))));
                                    out.push(("meta", object(fields)));
                                }
                                object(out)
                            }
                        }
                    }
                    "live" => book.live(text(case, "group"), number(case, "min").expect("min"), now).map_or(Value::Null, |(code, ms)| {
                        let at = codes.iter().position(|c| *c == code).expect("an issued code");
                        object(vec![("code", Value::number(at as f64)), ("ms", Value::number(ms))])
                    }),
                    "close" => Value::Bool(book.close(text(case, "group"))),
                    other => panic!("unknown step {other}"),
                }
            }
            "inbox" => {
                let calls = std::rc::Rc::new(std::cell::RefCell::new(Vec::new()));
                let run = text(case, "run").to_string();
                let allow = run != "no";
                let mut inbox = Inbox { message: case.get("message") == Some(&Value::Bool(true)), run, calls: calls.clone() };
                let mut failed = |why: &str| calls.borrow_mut().push(Value::Arr(vec![Value::text("failed"), Value::text(why)]));
                let out = a::inbox_run_answer(&mut inbox, &mut failed, "r9", allow, "phone").expect("an answer");
                assert_eq!(Value::Arr(calls.borrow().clone()).write(), case.get("calls").expect("calls").write(), "{line}");
                Value::Bool(out)
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 150, "{checked}");
}
