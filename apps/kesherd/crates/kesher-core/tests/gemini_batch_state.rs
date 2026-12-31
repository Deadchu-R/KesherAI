use kesher_base::json::Value;
use kesher_core::gemini_batch_2::*;

struct Memory {
    state: Value,
    saved: Value,
}

impl BatchStore for Memory {
    fn load(&mut self) -> Value {
        self.state.clone()
    }
    fn save(&mut self, state: Value) {
        self.saved = state;
    }
}

#[test]
fn matches_the_typescript() {
    for line in include_str!("fixtures/gemini_batch_state.jsonl").lines() {
        let case = Value::parse(line).expect("valid JSON fixture");
        let of = |key: &str| case.get(key).expect("a field");
        let mut store = Memory { state: of("state").clone(), saved: Value::Null };
        let out = match of("kind").as_str() {
            Some("limits") => limits(&mut store).to_value(),
            Some("setLimits") => set_limits(&mut store, of("arg")).to_value(),
            Some("setMode") => set_mode(&mut store, of("arg")).map_or(Value::Null, Value::text),
            kind => panic!("unexpected case: {kind:?}"),
        };
        let actual = Value::Obj(vec![("out".to_owned(), out), ("saved".to_owned(), store.saved)]);
        assert_eq!(actual.write(), of("result").write(), "{:.300}", line);
    }
}
