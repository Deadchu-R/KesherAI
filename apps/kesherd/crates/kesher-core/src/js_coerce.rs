//! JavaScript's `Number()` and `String()` of a JSON value, for code that reads saved files as the TypeScript does.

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
