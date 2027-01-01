//! Replays the fixture `gemini-reader-outbox.identity.test.ts` writes from the TypeScript class.

mod reader_replay;

use kesher_base::json::Value;
use kesher_core::gemini_reader_agents::{AgentHooks, Offer};
use kesher_core::gemini_reader_outbox::OutboxHooks;
use kesher_core::research_notify::Lang;
use reader_replay::{call, done, or_error, replay, Calls, OFFSET_MINUTES};

struct Hooks {
    design: Option<Value>,
    code: Option<Value>,
    lang: Option<Lang>,
    calls: Calls,
}

fn offer(offered: Option<&Value>, key: &str) -> Option<Offer> {
    let offered = offered?;
    let Some(Value::Arr(items)) = offered.get(key) else { panic!("{key}") };
    Some(Offer { items: items.clone(), ending: offered.get("ending").and_then(Value::as_str).expect("ending").to_owned() })
}

impl AgentHooks for Hooks {
    fn offset_minutes(&self, _: f64) -> f64 {
        OFFSET_MINUTES
    }
    fn design_queue(&mut self, _: &[Value], _: &dyn Fn(&str) -> bool) -> Option<Offer> {
        offer(self.design.as_ref(), "designs")
    }
    fn code_queue(&mut self, _: &dyn Fn(&str) -> bool) -> Option<Offer> {
        offer(self.code.as_ref(), "codes")
    }
    fn code_leases(&mut self, events: &[Value]) {
        self.calls.borrow_mut().push(call(vec![Value::text("codeLeases"), Value::Arr(events.to_vec())]));
    }
}

impl OutboxHooks for Hooks {
    fn revision(&mut self) -> String {
        "AAAAAAAAAAAA".to_owned()
    }
    fn notify_research(&mut self, title: &str, body: &str, path: &str) {
        self.calls.borrow_mut().push(call(["notify", title, body, path].map(Value::text).into()));
    }
    fn lang(&self) -> Option<Lang> {
        self.lang
    }
}

#[test]
fn same_as_typescript() {
    // The chosen language is one for the process, so it carries over the cases.
    let mut lang = None;
    let steps = replay(include_str!("fixtures/gemini_reader_outbox.jsonl"), |reader, case, calls, op, args| {
        let mut hooks = Hooks { design: case.get("design").cloned(), code: case.get("code").cloned(), lang, calls: calls.clone() };
        let text = |i: usize| args[i].as_str().expect("text");
        match op {
            "outbox" => or_error(reader.research_outbox(&mut hooks)),
            "leases" => done(reader.lease_events(&mut hooks, &args[0])),
            "notes" => or_error(reader.check_notes(&mut hooks).map(Value::Bool)),
            "tell" => {
                reader.tell_research(&mut hooks, text(0), text(1), "#/x");
                Value::Null
            }
            "lang" => {
                lang = Some(if text(0) == "he" { Lang::He } else { Lang::En });
                Value::Null
            }
            _ => panic!("unknown op {op}"),
        }
    });
    assert!(steps >= 30, "{steps}");
}
