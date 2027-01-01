//! `edit_widget` replays what `packages/core/src/widget-edit-run.identity.test.ts` recorded from `editWidget`.

use kesher_core::json::Value;
use kesher_core::widget_edit::{edit_widget, WidgetBridge, WidgetModel};

struct Editor<'a> {
    input: &'a Value,
    calls: Vec<Value>,
}

impl WidgetBridge for Editor<'_> {
    fn request(&mut self, method: &str, args: &Value, _timeout_ms: Option<u64>) -> Result<Value, String> {
        self.calls.push(Value::Arr(vec![Value::text(method), args.clone()]));
        let field = |key: &str| self.input.get(key).cloned().unwrap_or(Value::Null);
        match method {
            "widget" => Ok(field("tree")),
            "widget_apply" => Ok(field("applied")),
            _ if field("compiled") == Value::text("fail") => Err("closed".into()),
            _ => Ok(field("compiled")),
        }
    }
}

struct Answer(String);

impl WidgetModel for Answer {
    fn turn(&mut self, _messages: &[(String, String)], _timeout_ms: u64) -> Result<String, String> {
        Ok(self.0.clone())
    }
}

#[test]
fn edit_widget_asks_and_answers_as_the_typescript() {
    let lines = include_str!("fixtures/widget_edit_run.jsonl");
    for line in lines.lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let input = case.get("input").expect("input");
        let mut editor = Editor { input, calls: Vec::new() };
        let mut model = Answer(input.get("answer").and_then(Value::as_str).expect("answer").to_string());
        let selected = input.get("selected").and_then(Value::as_str);
        let result = edit_widget(&mut editor, &mut model, "/Game/UI/Menu", "make it nice", selected);
        assert_eq!(Value::Arr(editor.calls).write(), case.get("calls").expect("calls").write(), "{line}");
        match result {
            Ok(value) => assert_eq!(value.write(), case.get("result").expect("result").write(), "{line}"),
            Err(why) => assert_eq!(Some(why.as_str()), case.get("error").and_then(Value::as_str), "{line}"),
        }
    }
}
