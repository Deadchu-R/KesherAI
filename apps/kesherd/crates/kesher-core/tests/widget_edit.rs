//! widget_edit.rs and json_slices.rs against what the TypeScript does
//! (packages/core/src/widget-edit.identity.test.ts).

mod golden;

use std::cell::Cell;

use kesher_core::json::Value;
use kesher_core::json_slices::stringify_in_slices;
use kesher_core::widget_edit::*;

fn object(value: &Value) -> Op {
    match value {
        Value::Obj(members) => members.clone(),
        _ => Vec::new(),
    }
}

fn list(value: Option<&Value>) -> &[Value] {
    match value {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn node(value: &Value) -> WidgetNode {
    let text = |key: &str| value.get(key).and_then(Value::as_str).unwrap_or("");
    let mut node = WidgetNode::new(text("name"), text("class"));
    node.props = value.get("props").map(object).unwrap_or_default();
    node.slot = value.get("slot").map(object).unwrap_or_default();
    node.children = list(value.get("children")).iter().map(self::node).collect();
    node
}

fn ops(values: Vec<Op>) -> Value {
    Value::Arr(values.into_iter().map(Value::Obj).collect())
}

fn pairs(members: &[(&str, Value)]) -> Value {
    Value::Obj(members.iter().map(|(key, value)| (key.to_string(), value.clone())).collect())
}

fn answer(fn_name: &str, input: &Value) -> Value {
    let field = |key: &str| input.get(key).unwrap_or(&Value::Null);
    let text = |key: &str| field(key).as_str().unwrap_or("");
    match fn_name {
        "outline" => Value::text(widget_outline((*input != Value::Null).then(|| node(input)).as_ref())),
        "prompt" => {
            let root = (*field("root") != Value::Null).then(|| node(field("root")));
            let messages = widget_prompt(root.as_ref(), text("request"), field("selected").as_str());
            Value::Arr(messages.iter().map(|(role, content)| pairs(&[("role", Value::text(role.as_str())), ("content", Value::text(content.as_str()))])).collect())
        }
        "color" => linear_color(input).map_or(Value::Null, Value::text),
        "style" => ops(expand_style(&object(field("op")), text("cls"), *field("inCanvas") == Value::Bool(true), text("parentCls"))),
        "clean" => {
            let class_of = |key: &str, name: &str| field(key).get(name).and_then(Value::as_str).map(str::to_string);
            let given = list(input.get("ops")).iter().map(object).collect();
            ops(clean_widget_ops(given, &|n| class_of("classOf", n), &|n| class_of("parentClassOf", n)))
        }
        "parse" => match parse_ops(input.as_str().expect("an answer")) {
            Ok((found, note)) => pairs(&[("ops", ops(found)), ("note", Value::text(note))]),
            Err(error) => pairs(&[("error", Value::text(error))]),
        },
        "slices" => {
            let (clock, yields) = (Cell::new(0_u64), Cell::new(0_u32));
            let tick = || {
                clock.set(clock.get() + 1);
                clock.get()
            };
            let written = stringify_in_slices(input, &tick, &|| yields.set(yields.get() + 1));
            pairs(&[("text", Value::text(written)), ("yields", Value::number(f64::from(yields.get())))])
        }
        other => panic!("unknown case {other}"),
    }
}

#[test]
fn widget_edit_and_json_slices_match_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("widget_edit") {
        let fn_name = case.get("fn").and_then(Value::as_str).expect("fn");
        let got = answer(fn_name, case.get("in").expect("in"));
        if got.write() != case.get("out").expect("out").write() {
            wrong.push(format!("{}\n  rust: {}", line.chars().take(160).collect::<String>(), got.write().chars().take(400).collect::<String>()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}
