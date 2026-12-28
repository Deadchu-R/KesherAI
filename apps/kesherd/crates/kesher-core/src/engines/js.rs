//! The few JavaScript behaviours the engine ports copy: the order of an object's members, truthiness,
//! `encodeURIComponent` and `String.slice`.

pub use crate::js_coerce::as_parsed;
use crate::json::Value;

/// The members as `Object.entries` walks them: array-index keys ascending, then the others as written.
pub fn entries(value: &Value) -> Vec<(&str, &Value)> {
    let Value::Obj(members) = value else { return Vec::new() };
    let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k);
    let mut out: Vec<(&str, &Value)> = members.iter().map(|(k, v)| (k.as_str(), v)).collect();
    out.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
    out
}

/// The value as `JSON.parse` then `JSON.stringify` leave it: members in JavaScript's order, numbers rewritten.
pub fn normal(value: &Value) -> Value {
    match value {
        Value::Obj(_) => Value::Obj(entries(value).into_iter().map(|(k, v)| (k.to_string(), normal(v))).collect()),
        Value::Arr(items) => Value::Arr(items.iter().map(normal).collect()),
        Value::Num(_) => Value::number(value.as_f64().unwrap_or(f64::NAN)),
        other => other.clone(),
    }
}

/// Whether JavaScript takes the value as true.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Num(_) => value.as_f64().is_some_and(|n| n != 0.0),
        Value::Str(s) => !s.is_empty(),
        Value::Arr(_) | Value::Obj(_) => true,
    }
}

/// `encodeURIComponent`.
pub fn encode_component(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            out.push(char::from(b));
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `s.slice(0, max)` in UTF-16 units; half a surrogate pair at the end is dropped.
pub fn head(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (at, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..at];
        }
    }
    s
}

/// `s.replace(/[\p{Cc}\s]+/gu, " ").trim()`.
pub fn one_line(s: &str) -> String {
    s.split(|c: char| c.is_control() || c.is_whitespace() || c == '\u{feff}').filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Value {
        Value::parse(text).unwrap()
    }

    #[test]
    fn members_come_in_javascripts_order() {
        let value = parse(r#"{"b":1,"10":2,"a":3,"2":4,"01":5,"4294967295":6}"#);
        let keys: Vec<&str> = entries(&value).into_iter().map(|(k, _)| k).collect();
        // Array indexes first, by number; "01" and 2^32-1 are not indexes.
        assert_eq!(keys, ["2", "10", "b", "a", "01", "4294967295"]);
        assert!(entries(&parse("[1]")).is_empty());
    }

    #[test]
    fn normal_rewrites_numbers_and_order_at_every_depth() {
        assert_eq!(normal(&parse(r#"[{"b":1.50,"1":1e2}]"#)).write(), r#"[{"1":100,"b":1.5}]"#);
    }

    #[test]
    fn truthiness_is_javascripts() {
        for no in ["null", "false", "0", "-0", r#""""#] {
            assert!(!truthy(&parse(no)), "{no}");
        }
        for yes in ["true", "1", r#""0""#, r#""false""#, "[]", "{}"] {
            assert!(truthy(&parse(yes)), "{yes}");
        }
    }

    #[test]
    fn text_helpers_match_javascript() {
        assert_eq!(encode_component("a b/?&=#-_.!~*'()"), "a%20b%2F%3F%26%3D%23-_.!~*'()");
        assert_eq!(encode_component("א"), "%D7%90");
        assert_eq!(head("a😀b", 2), "a");
        assert_eq!(head("a😀b", 3), "a😀");
        assert_eq!(one_line("\u{feff} a\r\n\t\u{1}b\u{0}  c "), "a b c");
    }
}
