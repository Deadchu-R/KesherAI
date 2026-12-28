//! What identity tests share to compare answers: readers of a case's members, and objects in one order.

#![allow(dead_code)]

use kesher_core::json::Value;

pub fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("a text `{key}`: {}", v.write()))
}

pub fn num(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("a number `{key}`: {}", v.write()))
}

pub fn flag(v: &Value, key: &str) -> bool {
    matches!(v.get(key), Some(Value::Bool(true)))
}

pub fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    let Some(Value::Arr(items)) = v.get(key) else { panic!("a list `{key}`: {}", v.write()) };
    items
}

pub fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key).iter().map(|x| x.as_str().expect("a text").to_string()).collect()
}

pub fn s(text: &str) -> Value {
    Value::text(text)
}

pub fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

pub fn sorted(v: &Value) -> Value {
    match v {
        Value::Arr(items) => Value::Arr(items.iter().map(sorted).collect()),
        Value::Obj(m) => {
            let mut m: Vec<(String, Value)> = m.iter().map(|(k, v)| (k.clone(), sorted(v))).collect();
            m.sort_by(|a, b| a.0.cmp(&b.0));
            Value::Obj(m)
        }
        other => other.clone(),
    }
}
