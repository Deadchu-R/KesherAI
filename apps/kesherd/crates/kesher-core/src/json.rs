//! A JSON value that keeps the order of an object's members and the text of a number, so what the TypeScript wrote with
//! `JSON.stringify` is written back byte for byte. Reading uses the reader of [`crate::sessions_usage`]. The interface
//! files ([`crate::tasks::api`] and the other `api` modules) share it; [`Wire`] maps a Rust type to and from a
//! [`Value`], and [`record!`](crate::record) and [`string_union!`](crate::string_union) write that mapping.

use crate::sessions_usage::{Bad, Json};

/// One JSON value.
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    /// `null`.
    Null,
    /// `true` or `false`.
    Bool(bool),
    /// A number, as its text.
    Num(String),
    /// A string. Half a surrogate pair is read as U+FFFD.
    Str(String),
    /// An array.
    Arr(Vec<Value>),
    /// An object: its members in order.
    Obj(Vec<(String, Value)>),
}

impl Value {
    /// The value of one whole JSON text; `None` when it is not JSON or is too deep.
    pub fn parse(text: &str) -> Option<Value> {
        let mut json = Json { b: text.as_bytes(), at: 0, depth: 0 };
        let value = read(&mut json).ok()?;
        json.peek().is_none().then_some(value)
    }

    /// A number written as JavaScript writes it (`null` when it is not finite).
    pub fn number(x: f64) -> Value {
        if !x.is_finite() {
            return Value::Null;
        }
        let text = if x == 0.0 {
            "0".to_string()
        } else if x.abs() >= 1e21 {
            format!("{x:e}").replace('e', "e+")
        } else if x.abs() < 1e-6 {
            format!("{x:e}")
        } else {
            // Two shortest forms can read back to the same number; JavaScript writes the one nearest to it (ties to the
            // even digit), which fixed-precision formatting gives.
            let shortest = x.to_string();
            let digits = shortest.split_once('.').map_or(0, |(_, fraction)| fraction.len());
            let nearest = format!("{x:.digits$}");
            if nearest.parse() == Ok(x) { nearest } else { shortest }
        };
        Value::Num(text)
    }

    /// A string value.
    pub fn text(s: impl Into<String>) -> Value {
        Value::Str(s.into())
    }

    /// A member of an object.
    pub fn get(&self, key: &str) -> Option<&Value> {
        match self {
            Value::Obj(members) => members.iter().find(|(k, _)| k == key).map(|(_, v)| v),
            _ => None,
        }
    }

    /// The string, when it is one.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    /// The number, when it is one.
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Value::Num(n) => n.parse().ok(),
            _ => None,
        }
    }

    /// The JSON text, as `JSON.stringify` writes it.
    pub fn write(&self) -> String {
        let mut out = String::new();
        self.write_to(&mut out);
        out
    }

    fn write_to(&self, out: &mut String) {
        match self {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Num(n) => out.push_str(n),
            Value::Str(s) => write_string(s, out),
            Value::Arr(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write_to(out);
                }
                out.push(']');
            }
            Value::Obj(members) => {
                out.push('{');
                for (i, (key, value)) in members.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_string(key, out);
                    out.push(':');
                    value.write_to(out);
                }
                out.push('}');
            }
        }
    }
}

/// `JSON.stringify`'s escapes (not those of [`crate::protocol::json_string`], which has no short forms).
fn write_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            c => out.push(c),
        }
    }
    out.push('"');
}

fn read(json: &mut Json<'_>) -> Result<Value, Bad> {
    Ok(match json.peek() {
        Some(b'"') => Value::Str(json.string()?.into_owned()),
        Some(b'{') => {
            let mut members = Vec::new();
            json.object(&mut |json, key| {
                let value = read(json)?;
                members.push((key.to_string(), value));
                Ok(())
            })?;
            Value::Obj(members)
        }
        Some(b'[') => {
            let mut items = Vec::new();
            json.array(&mut |json| {
                items.push(read(json)?);
                Ok(())
            })?;
            Value::Arr(items)
        }
        first => {
            let start = json.at;
            json.skip()?;
            match first {
                Some(b't') => Value::Bool(true),
                Some(b'f') => Value::Bool(false),
                Some(b'n') => Value::Null,
                _ => Value::Num(String::from_utf8_lossy(&json.b[start..json.at]).into_owned()),
            }
        }
    })
}

/// A Rust type with a JSON form. `from_value` is `None` for a value of another shape.
pub trait Wire: Sized {
    /// Reads the value.
    fn from_value(value: &Value) -> Option<Self>;
    /// Writes the value.
    fn to_value(&self) -> Value;
}

impl Wire for Value {
    fn from_value(value: &Value) -> Option<Self> {
        Some(value.clone())
    }
    fn to_value(&self) -> Value {
        self.clone()
    }
}

impl Wire for String {
    fn from_value(value: &Value) -> Option<Self> {
        value.as_str().map(str::to_string)
    }
    fn to_value(&self) -> Value {
        Value::Str(self.clone())
    }
}

impl Wire for bool {
    fn from_value(value: &Value) -> Option<Self> {
        match value {
            Value::Bool(b) => Some(*b),
            _ => None,
        }
    }
    fn to_value(&self) -> Value {
        Value::Bool(*self)
    }
}

impl Wire for f64 {
    fn from_value(value: &Value) -> Option<Self> {
        value.as_f64()
    }
    fn to_value(&self) -> Value {
        Value::number(*self)
    }
}

impl<T: Wire> Wire for Vec<T> {
    fn from_value(value: &Value) -> Option<Self> {
        match value {
            Value::Arr(items) => items.iter().map(T::from_value).collect(),
            _ => None,
        }
    }
    fn to_value(&self) -> Value {
        Value::Arr(self.iter().map(Wire::to_value).collect())
    }
}

/// A member that is always there and may be `null` (TypeScript's `T | null`).
#[derive(Debug, Clone, PartialEq)]
pub struct Nullable<T>(pub Option<T>);

impl<T: Wire> Wire for Nullable<T> {
    fn from_value(value: &Value) -> Option<Self> {
        match value {
            Value::Null => Some(Nullable(None)),
            v => T::from_value(v).map(|v| Nullable(Some(v))),
        }
    }
    fn to_value(&self) -> Value {
        self.0.as_ref().map_or(Value::Null, Wire::to_value)
    }
}

/// One member of a [`record!`](crate::record): required, or left out when it is `None`.
pub trait Member: Sized {
    /// Reads the member, which may be absent.
    fn read_member(value: Option<&Value>) -> Option<Self>;
    /// Adds the member.
    fn write_member(&self, name: &str, out: &mut Vec<(String, Value)>);
}

impl<T: Wire> Member for T {
    fn read_member(value: Option<&Value>) -> Option<Self> {
        T::from_value(value?)
    }
    fn write_member(&self, name: &str, out: &mut Vec<(String, Value)>) {
        out.push((name.to_string(), self.to_value()));
    }
}

impl<T: Wire> Member for Option<T> {
    fn read_member(value: Option<&Value>) -> Option<Self> {
        match value {
            None => Some(None),
            Some(v) => T::from_value(v).map(Some),
        }
    }
    fn write_member(&self, name: &str, out: &mut Vec<(String, Value)>) {
        if let Some(v) = self {
            out.push((name.to_string(), v.to_value()));
        }
    }
}

/// A struct that is a JSON object. Members are written in the order declared (declare them in the TypeScript's order);
/// an unknown member is refused, so nothing is dropped without a word.
#[macro_export]
macro_rules! record {
    ($(#[$meta:meta])* $name:ident { $($(#[$fmeta:meta])* $field:ident: $type:ty => $key:literal,)+ }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq)]
        pub struct $name { $($(#[$fmeta])* pub $field: $type,)+ }

        impl $crate::json::Wire for $name {
            fn from_value(value: &$crate::json::Value) -> Option<Self> {
                let $crate::json::Value::Obj(members) = value else { return None };
                if members.iter().any(|(k, _)| ![$($key),+].contains(&k.as_str())) {
                    return None;
                }
                Some($name { $($field: $crate::json::Member::read_member(value.get($key))?,)+ })
            }
            fn to_value(&self) -> $crate::json::Value {
                let mut out = Vec::new();
                $($crate::json::Member::write_member(&self.$field, $key, &mut out);)+
                $crate::json::Value::Obj(out)
            }
        }
    };
}

/// An enum that is one of some strings (a TypeScript union of literals).
#[macro_export]
macro_rules! string_union {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $text:literal,)+ }) => {
        $(#[$meta])*
        #[allow(missing_docs)]
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $name { $($variant,)+ }

        impl $name {
            /// The string.
            pub fn as_str(self) -> &'static str {
                match self { $($name::$variant => $text,)+ }
            }
        }

        impl $crate::json::Wire for $name {
            fn from_value(value: &$crate::json::Value) -> Option<Self> {
                match value.as_str()? {
                    $($text => Some($name::$variant),)+
                    _ => None,
                }
            }
            fn to_value(&self) -> $crate::json::Value {
                $crate::json::Value::text(self.as_str())
            }
        }
    };
}

#[cfg(test)]
pub(crate) mod test_lines {
    use super::{Value, Wire};

    /// The fixture lines of one `type`, each checked to read and write back byte for byte through `T`.
    pub(crate) fn round_trip<T: Wire>(fixtures: &str, kind: &str) -> usize {
        let mut seen = 0;
        for line in fixtures.lines() {
            let value = Value::parse(line).expect("JSON");
            assert_eq!(value.write(), line);
            if value.get("type").and_then(Value::as_str) != Some(kind) {
                continue;
            }
            let v = value.get("v").expect("v");
            let typed = T::from_value(v).unwrap_or_else(|| panic!("{kind} does not read {line}"));
            assert_eq!(typed.to_value().write(), v.write());
            seen += 1;
        }
        assert!(seen > 0, "no fixture of {kind}");
        seen
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_as_json_stringify() {
        let text = r#"{"b":1.5e+21,"a":[null,true,-0.5,"é\n\b\u0001/"],"":{}}"#;
        assert_eq!(Value::parse(text).unwrap().write(), text);
        assert_eq!(Value::number(3.0).write(), "3");
        assert_eq!(Value::number(-0.0).write(), "0");
        assert_eq!(Value::number(1e-7).write(), "1e-7");
        assert_eq!(Value::number(1e21).write(), "1e+21");
        assert!(Value::parse("{\"a\":1,}").is_none() && Value::parse("1 2").is_none());
    }
}
