//! JavaScript's `Number()`, `String()` and `JSON.parse` view of a JSON value, for code that reads saved files as the TypeScript does.

use kesher_base::js;
use kesher_base::json::Value;

/// `Number(v)` for a JSON value.
pub(crate) fn number(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Num(n) => n.parse().unwrap_or(f64::NAN),
        Value::Str(s) => number_of_text(s),
        Value::Arr(_) => number_of_text(&string(v)),
        Value::Obj(_) => f64::NAN,
    }
}

fn number_of_text(text: &str) -> f64 {
    let t = js::trim(text);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if let Some(digits) = t.get(..2).filter(|p| p.eq_ignore_ascii_case(prefix)).map(|_| &t[2..]) {
            let each = digits.chars().map(|c| c.to_digit(radix));
            return each.fold((!digits.is_empty()).then_some(0.0), |all, d| Some(all? * f64::from(radix) + f64::from(d?))).unwrap_or(f64::NAN);
        }
    }
    let unsigned = t.strip_prefix(['+', '-']).unwrap_or(t);
    // Rust also reads "inf" and "nan"; JavaScript only the whole word.
    if unsigned != "Infinity" && !unsigned.bytes().all(|b| b.is_ascii_digit() || b".eE+-".contains(&b)) {
        return f64::NAN;
    }
    t.parse().unwrap_or(f64::NAN)
}

/// `String(v)` for a JSON value.
pub(crate) fn string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(_) => match Value::number(number(v)) {
            Value::Num(text) => text,
            _ => "Infinity".into(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(items) => items.iter().map(|i| if *i == Value::Null { String::new() } else { string(i) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

/// The value as `JSON.parse` would hold it: a number as JavaScript writes it (`41.0` is `41`), whole-number keys first
/// and ascending, and a key that comes twice keeping its first place and last value.
pub(crate) fn as_parsed(v: Value) -> Value {
    match v {
        Value::Num(n) => n.parse().map_or(Value::Num(n), Value::number),
        Value::Arr(items) => Value::Arr(items.into_iter().map(as_parsed).collect()),
        Value::Obj(members) => {
            let mut out: Vec<(String, Value)> = Vec::new();
            for (k, v) in members {
                let v = as_parsed(v);
                match out.iter_mut().find(|(had, _)| *had == k) {
                    Some(had) => had.1 = v,
                    None => out.push((k, v)),
                }
            }
            out.sort_by_key(|(k, _)| k.parse::<u32>().ok().filter(|n| n.to_string() == *k && *n != u32::MAX).map_or((1, 0), |n| (0, n)));
            Value::Obj(out)
        }
        other => other,
    }
}
