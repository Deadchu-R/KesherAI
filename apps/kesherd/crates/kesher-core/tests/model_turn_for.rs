//! model_turn: `run_turn` decides as `modelTurnFor` does for every case the TypeScript wrote.

use kesher_core::json::Value;
use kesher_core::model_turn::{OnText, TurnError, TurnHooks, TurnHost, run_turn};
use kesher_core::reroute_offer::SlowWatch;

struct Host {
    case: Value,
    next: usize,
    log: Vec<String>,
}

impl Host {
    fn flag(&self, key: &str) -> bool {
        matches!(self.case.get(key), Some(Value::Bool(true)))
    }

    fn other(&mut self, key: &str) -> Option<Result<Value, TurnError>> {
        if !self.flag(key) {
            return None;
        }
        self.log.push(key.to_string());
        Some(Ok(Value::Obj(vec![("text".to_string(), Value::Str(key.to_string()))])))
    }
}

impl TurnHost for Host {
    fn call(&mut self, _: &Value, on_text: &mut OnText) -> Result<Value, TurnError> {
        let Some(Value::Arr(calls)) = self.case.get("calls") else { panic!("calls") };
        let call = calls[self.next].clone();
        self.next += 1;
        self.log.push("call".to_string());
        let mut text = String::new();
        if let Some(Value::Arr(pieces)) = call.get("text") {
            for piece in pieces {
                let piece = piece.as_str().unwrap();
                text.push_str(piece);
                self.log.push(format!("text:{piece}"));
                on_text(piece);
            }
        }
        let field = |key| call.get(key).and_then(Value::as_str).map(str::to_string);
        match field("error") {
            Some(message) => Err(TurnError { message, code: field("code") }),
            None => Ok(Value::Obj(vec![("text".to_string(), Value::Str(text))])),
        }
    }
    fn no_cloud(&self) -> bool {
        self.flag("noCloud")
    }
    fn unattended(&self) -> bool {
        self.flag("unattended")
    }
    fn code_held_back(&self, _: &str, _: bool) -> bool {
        false
    }
    fn assert_code_may_go(&self, _: &str, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn training_risk(&self, _: &str) -> bool {
        false
    }
    fn refresh_published(&mut self) {}
    fn guard_messages(&mut self, _: &str, _: Option<&Value>, _: bool) -> Option<Value> {
        None
    }
    fn redirect(&mut self, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        self.other("redirect")
    }
    fn mark_model_gone(&mut self, _: &str) {}
    fn gone(&mut self, _: &str, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        self.other("gone")
    }
    fn fallback(&mut self, _: &Value, _: &mut OnText) -> Option<Result<Value, TurnError>> {
        self.other("fallback")
    }
    fn can_offer(&self) -> bool {
        self.flag("offer")
    }
    fn offer(&mut self, reason: &str) {
        self.log.push(format!("offer:{reason}"));
    }
    fn watch_first_word(&mut self) -> Option<SlowWatch> {
        None
    }
    fn aborted(&self) -> bool {
        self.flag("aborted")
    }
    fn is_local(&self, _: &str) -> bool {
        self.flag("local")
    }
    fn sleep_ms(&mut self, ms: u64) {
        assert_eq!(ms, 3000);
    }
}

#[test]
fn a_turn_decides_as_the_typescript() {
    let req = Value::parse(r#"{"messages":[{"role":"user","content":"hi"}],"tools":[]}"#).unwrap();
    for line in include_str!("fixtures/model_turn_for.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let model = case.get("model").and_then(Value::as_str).unwrap().to_string();
        let mut host = Host { case: case.clone(), next: 0, log: Vec::new() };
        let result = run_turn(&mut host, &TurnHooks::default(), &model, &req, &|| 1.0, &mut |_| {});
        let Some(Value::Arr(log)) = case.get("log") else { panic!("log") };
        let log: Vec<&str> = log.iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(host.log, log, "{line}");
        match result {
            Ok(reply) => assert_eq!(reply.get("text").and_then(Value::as_str), case.get("text").and_then(Value::as_str), "{line}"),
            Err(error) => assert_eq!(Some(error.message.as_str()), case.get("error").and_then(Value::as_str), "{line}"),
        }
    }
}
