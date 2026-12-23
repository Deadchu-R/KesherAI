//! agent/fit.rs against the real session's fitContext (tools/identity/fixtures/agent-fit.ts): what is sent is the
//! same byte for byte.

mod golden;

use std::sync::atomic::AtomicBool;

use kesher_core::agent::api::*;
use kesher_core::agent::fit::*;
use kesher_core::json::{Value, Wire};

struct Summary {
    says: String,
    asked: Vec<Value>,
}

impl ModelTurn for Summary {
    fn turn(&mut self, request: &ModelRequest, _stop: &AtomicBool, _on_text: &mut dyn FnMut(&str)) -> Result<ModelReply, String> {
        self.asked.push(request.messages.to_value());
        Ok(ModelReply::from_value(&Value::Obj(vec![("text".into(), Value::text(&self.says)), ("toolCalls".into(), Value::Arr(vec![]))])).unwrap())
    }
}

#[test]
fn same_as_typescript() {
    for (_, case) in golden::cases("agent-fit") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let flag = |key: &str| input.get(key) == Some(&Value::Bool(true));
        let messages = Vec::<AgentMessage>::from_value(input.get("messages").unwrap()).unwrap();
        let events = input.get("events").map_or_else(Vec::new, |e| Vec::<Event>::from_value(e).unwrap());
        let specs = Vec::<ToolSpec>::from_value(input.get("specs").unwrap()).unwrap();
        let untrusted = |_: &str| None;
        let settings = Settings {
            system_prompt: input.get("prompt").and_then(Value::as_str).unwrap(),
            plan: false,
            shape: flag("shape"),
            context_tokens: input.get("contextTokens").and_then(Value::as_f64).unwrap_or(100_000.0),
            chars_per_token: 4.0,
            rewrite_step: false,
            masking: flag("masking"),
            model_id: "m",
            stable_prefix: flag("stable"),
            live_translate: false,
            untrusted: &untrusted,
        };
        let mut model = Summary { says: input.get("summary").and_then(Value::as_str).unwrap_or(" SUM ").to_string(), asked: vec![] };
        let got = fit_context(&settings, &messages, &events, &specs, None, &mut model, &AtomicBool::new(false));
        assert_eq!(got.messages.to_value().write(), out.get("messages").unwrap().write(), "{name}: sent");
        assert_eq!(Value::Arr(model.asked).write(), out.get("asked").unwrap().write(), "{name}: summary request");
        let compacted = got.compacted.map_or(Value::Null, |(at, s)| Value::Arr(vec![Value::number(at as f64), Value::Str(s)]));
        assert_eq!(&compacted, out.get("compacted").unwrap(), "{name}: compacted");
        assert_eq!(Value::number(got.pruned_chars as f64), *out.get("pruned").unwrap(), "{name}: pruned");
        let Some(Value::Arr(full)) = out.get("full") else { panic!("no list") };
        let mut want: Vec<&str> = full.iter().filter_map(Value::as_str).collect();
        let mut have: Vec<&str> = got.sent_in_full.iter().map(String::as_str).collect();
        want.sort_unstable();
        have.sort_unstable();
        assert_eq!(have, want, "{name}: sent in full");
    }
}
