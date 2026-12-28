//! The part of zod the design scenarios use (SD5.5): a schema as data, and a parse that answers as zod 4 does with its
//! first issue (the same path and words) and the same output: members in the schema's order, unknown ones dropped,
//! defaults filled in.

use std::sync::Arc;

use kesher_base::js;

use crate::js_exp::Exp;
use crate::json::Value;

pub(crate) enum Check {
    Min(usize),
    Max(usize),
    /// The expression, and the words of the issue.
    Pattern(Exp, String),
}

pub(crate) enum Kind {
    Text(Vec<Check>),
    Int(f64, f64),
    Bool,
    Choice(&'static [&'static str]),
    Unknown,
    Record,
    List(Arc<Schema>, usize, usize),
    Object(Vec<(&'static str, Arc<Schema>)>, bool),
    Union(Vec<Arc<Schema>>),
}

pub(crate) enum Missing {
    Required,
    Optional,
    Default(Value),
}

pub(crate) struct Schema {
    pub(crate) kind: Kind,
    pub(crate) missing: Missing,
}

/// The first issue of a failed parse, and whether any issue stops zod from going on (what a union looks at).
pub(crate) struct Fail {
    pub(crate) path: Vec<String>,
    pub(crate) message: String,
    pub(crate) aborted: bool,
}

#[derive(Default)]
struct Issues(Option<Fail>);

impl Issues {
    fn add(&mut self, fail: Fail) {
        match &mut self.0 {
            Some(first) => first.aborted |= fail.aborted,
            None => self.0 = Some(fail),
        }
    }

    fn check(&mut self, message: String) {
        self.add(Fail { path: Vec::new(), message, aborted: false });
    }

    fn under(&mut self, key: &str, mut fail: Fail) {
        fail.path.insert(0, key.into());
        self.add(fail);
    }
}

fn wrong<T>(message: String) -> Result<T, Fail> {
    Err(Fail { path: Vec::new(), message, aborted: true })
}

fn expected<T>(what: &str, got: Option<&Value>) -> Result<T, Fail> {
    let got = match got {
        None => "undefined",
        Some(Value::Null) => "null",
        Some(Value::Bool(_)) => "boolean",
        Some(Value::Num(_)) => "number",
        Some(Value::Str(_)) => "string",
        Some(Value::Arr(_)) => "array",
        Some(Value::Obj(_)) => "object",
    };
    wrong(format!("Invalid input: expected {what}, received {got}"))
}

const SAFE: f64 = 9_007_199_254_740_991.0;

/// `schema.parse(value)`, `None` being `undefined`.
pub(crate) fn parse(schema: &Schema, value: Option<&Value>) -> Result<Option<Value>, Fail> {
    if value.is_none() {
        match &schema.missing {
            Missing::Optional => return Ok(None),
            Missing::Default(v) => return Ok(Some(v.clone())),
            Missing::Required => {}
        }
    }
    let mut issues = Issues::default();
    let out = match &schema.kind {
        Kind::Text(checks) => {
            let Some(Value::Str(s)) = value else { return expected("string", value) };
            for check in checks {
                match check {
                    Check::Min(n) if js::len(s) < *n => issues.check(format!("Too small: expected string to have >={n} characters")),
                    Check::Max(n) if js::len(s) > *n => issues.check(format!("Too big: expected string to have <={n} characters")),
                    Check::Pattern(re, words) if !re.is_match(s) => issues.check(words.clone()),
                    _ => {}
                }
            }
            Value::Str(s.clone())
        }
        Kind::Int(low, high) => {
            let Some(x) = value.and_then(Value::as_f64) else { return expected("number", value) };
            if x.fract() != 0.0 {
                return wrong("Invalid input: expected int, received number".into());
            }
            if x > SAFE {
                issues.check(format!("Too big: expected int to be <={SAFE}"));
            } else if x < -SAFE {
                issues.check(format!("Too small: expected int to be >=-{SAFE}"));
            }
            if x < *low {
                issues.check(format!("Too small: expected number to be >={low}"));
            }
            if x > *high {
                issues.check(format!("Too big: expected number to be <={high}"));
            }
            Value::number(x)
        }
        Kind::Bool => match value {
            Some(Value::Bool(b)) => Value::Bool(*b),
            _ => return expected("boolean", value),
        },
        Kind::Choice(all) => match value.and_then(Value::as_str).filter(|s| all.contains(s)) {
            Some(s) => Value::text(s),
            None => return wrong(format!("Invalid option: expected one of {}", all.iter().map(|o| format!("\"{o}\"")).collect::<Vec<_>>().join("|"))),
        },
        Kind::Unknown => return Ok(value.cloned()),
        Kind::Record => match value {
            Some(Value::Obj(m)) => Value::Obj(m.clone()),
            _ => return expected("record", value),
        },
        Kind::List(item, low, high) => {
            let Some(Value::Arr(items)) = value else { return expected("array", value) };
            let mut out = Vec::new();
            for (i, x) in items.iter().enumerate() {
                match parse(item, Some(x)) {
                    Ok(v) => out.extend(v),
                    Err(fail) => issues.under(&i.to_string(), fail),
                }
            }
            if items.len() < *low {
                issues.check(format!("Too small: expected array to have >={low} items"));
            }
            if items.len() > *high {
                issues.check(format!("Too big: expected array to have <={high} items"));
            }
            Value::Arr(out)
        }
        Kind::Object(fields, strict) => {
            let Some(whole @ Value::Obj(m)) = value else { return expected("object", value) };
            let mut out = Vec::new();
            for (key, field) in fields {
                match parse(field, whole.get(key)) {
                    Ok(v) => out.extend(v.map(|v| (key.to_string(), v))),
                    Err(fail) => issues.under(key, fail),
                }
            }
            let unknown: Vec<String> = m.iter().filter(|(k, _)| *strict && !fields.iter().any(|(f, _)| f == k)).map(|(k, _)| format!("\"{k}\"")).collect();
            if !unknown.is_empty() {
                issues.check(format!("Unrecognized key{}: {}", if unknown.len() > 1 { "s" } else { "" }, unknown.join(", ")));
            }
            Value::Obj(out)
        }
        Kind::Union(options) => {
            let mut going = Vec::new();
            for option in options {
                match parse(option, value) {
                    Ok(v) => return Ok(v),
                    Err(fail) if !fail.aborted => going.push(fail),
                    Err(_) => {}
                }
            }
            return match going.pop() {
                Some(only) if going.is_empty() => Err(only),
                _ => wrong("Invalid input".into()),
            };
        }
    };
    match issues.0 {
        Some(fail) => Err(fail),
        None => Ok(Some(out)),
    }
}
