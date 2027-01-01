//! Replays the fixture `gemini-reader-agents.identity.test.ts` writes from the TypeScript class.

mod reader_replay;

use kesher_base::json::Value;
use kesher_core::gemini_reader_agents::{AgentHooks, Offer};
use reader_replay::{done, or_error, replay, OFFSET_MINUTES};

struct Hooks(Option<Value>);

impl AgentHooks for Hooks {
    fn offset_minutes(&self, _: f64) -> f64 {
        OFFSET_MINUTES
    }
    fn design_queue(&mut self, _: &[Value], _: &dyn Fn(&str) -> bool) -> Option<Offer> {
        let offered = self.0.as_ref()?;
        let Some(Value::Arr(items)) = offered.get("designs") else { panic!("designs") };
        Some(Offer { items: items.clone(), ending: offered.get("ending").and_then(Value::as_str).expect("ending").to_owned() })
    }
}

#[test]
fn same_as_typescript() {
    let steps = replay(include_str!("fixtures/gemini_reader_agents.jsonl"), |reader, case, _, op, args| {
        let mut hooks = Hooks(case.get("design").cloned());
        match op {
            "queue" => or_error(reader.agent_queue(&mut hooks)),
            "category" => or_error(reader.set_prompt_category(&mut hooks, &args[0], &args[1])),
            "configure" => or_error(reader.configure_agents(&mut hooks, &args[0])),
            "connector" => done(reader.connector_address(args[0].as_str())),
            "act" => or_error(reader.queue_action(&mut hooks, &args[0], &args[1])),
            _ => panic!("unknown op {op}"),
        }
    });
    assert!(steps >= 45, "{steps}");
}
