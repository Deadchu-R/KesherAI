//! `KesherConfigSchema` of packages/core/src/config.ts (KS-01): the defaults and checks of `config.json`. The schema
//! itself is data, `settings_schema.json`, written from the TypeScript by tools/identity/fixtures/settings-schema.ts
//! (a test holds the two together); this is the reader of it.
//!
//! One difference from the TypeScript, on purpose: a member the schema does not know is kept (after the known ones),
//! where zod drops it, so kesherd never loses what a newer release wrote. `__proto__` is dropped, as nothing reads it.
//!
//! Nothing calls it yet. A refusal names the setting's place and never its value (the file holds keys).

use std::sync::OnceLock;

use crate::js_exp::Exp;
use crate::json::Value;

const DATA: &str = include_str!("settings_schema.json");

enum Node {
    Object(Vec<(String, Node)>),
    Optional(Box<Node>),
    Nullable(Box<Node>),
    /// `.catch(undefined)`: a value that does not fit is left out.
    Catch(Box<Node>),
    Default(Value, Box<Node>),
    Prefault(Value, Box<Node>),
    Text(Option<usize>, Option<Box<Exp>>),
    Number { int: bool, ge: Option<f64>, gt: Option<f64>, le: Option<f64>, zero_or: Option<(f64, f64)> },
    Bool,
    Any,
    OneOf(Vec<Value>),
    Union(Vec<Node>),
    Array(Option<usize>, Box<Node>),
    Record(Box<Node>, Box<Node>),
}

/// The data is part of the program, so a fault in it is a fault of the build (the tests read all of it).
fn node(data: &Value) -> Node {
    let get = |k: &str| data.get(k);
    let number = |k: &str| get(k).and_then(Value::as_f64);
    let of = || Box::new(node(get("of").expect("of")));
    let list = |k: &str| match get(k) {
        Some(Value::Arr(items)) => items.clone(),
        _ => panic!("settings_schema.json: {k}"),
    };
    let value = || get("v").expect("v").clone();
    match get("t").and_then(Value::as_str).expect("t") {
        "object" => Node::Object(
            list("p")
                .iter()
                .map(|pair| match pair {
                    Value::Arr(p) => (p[0].as_str().expect("a name").to_string(), node(&p[1])),
                    _ => panic!("settings_schema.json: a member"),
                })
                .collect(),
        ),
        "optional" => Node::Optional(of()),
        "nullable" => Node::Nullable(of()),
        "catch" => Node::Catch(of()),
        "default" => Node::Default(value(), of()),
        "prefault" => Node::Prefault(value(), of()),
        "string" => Node::Text(number("max").map(|n| n as usize), get("re").and_then(Value::as_str).map(|re| Box::new(Exp::new(re)))),
        "number" => Node::Number {
            int: get("int").is_some(),
            ge: number("ge"),
            gt: number("gt"),
            le: number("le"),
            zero_or: get("zeroOr").map(|v| match v {
                Value::Arr(a) => (a[0].as_f64().expect("low"), a[1].as_f64().expect("high")),
                _ => panic!("settings_schema.json: zeroOr"),
            }),
        },
        "boolean" => Node::Bool,
        "any" => Node::Any,
        "enum" | "literal" => Node::OneOf(list("v")),
        "union" => Node::Union(list("of").iter().map(node).collect()),
        "array" => Node::Array(number("max").map(|n| n as usize), of()),
        "record" => Node::Record(Box::new(node(get("key").expect("key"))), of()),
        other => panic!("settings_schema.json: {other}"),
    }
}

fn root() -> &'static [(String, Node)] {
    static ROOT: OnceLock<Node> = OnceLock::new();
    match ROOT.get_or_init(|| node(&Value::parse(DATA).expect("settings_schema.json"))) {
        Node::Object(members) => members,
        _ => panic!("settings_schema.json: not an object"),
    }
}

/// Where a value did not fit, inner name first.
struct Refused(Vec<String>);

impl Refused {
    fn at(mut self, name: &str) -> Refused {
        self.0.push(name.chars().take(60).collect());
        self
    }

    fn says(self) -> String {
        let path: Vec<String> = self.0.into_iter().rev().collect();
        if path.is_empty() {
            "the settings are not an object".into()
        } else {
            format!("the settings file: {} is not allowed", path.join("."))
        }
    }
}

fn no() -> Refused {
    Refused(Vec::new())
}

/// A member of an object: `Ok(None)` when it stays out.
fn member(node: &Node, value: Option<&Value>) -> Result<Option<Value>, Refused> {
    match (node, value) {
        (Node::Optional(_) | Node::Catch(_), None) => Ok(None),
        (Node::Default(default, _), None) => Ok(Some(default.clone())),
        (Node::Prefault(start, of), None) => member(of, Some(start)),
        (Node::Default(_, of) | Node::Prefault(_, of) | Node::Optional(of), value) => member(of, value),
        (Node::Catch(of), value) => Ok(member(of, value).unwrap_or(None)),
        (_, None) => Err(no()),
        (node, Some(value)) => parse(node, value).map(Some),
    }
}

fn object(members: &[(String, Node)], value: &Value) -> Result<Value, Refused> {
    let Value::Obj(given) = value else { return Err(no()) };
    let mut out = Vec::with_capacity(members.len());
    for (name, node) in members {
        if let Some(v) = member(node, value.get(name)).map_err(|e| e.at(name))? {
            out.push((name.clone(), v));
        }
    }
    let unknown = given.iter().filter(|(k, _)| k != "__proto__" && !members.iter().any(|(name, _)| name == k));
    out.extend(unknown.cloned());
    Ok(Value::Obj(out))
}

fn parse(node: &Node, value: &Value) -> Result<Value, Refused> {
    let fits = |yes: bool| if yes { Ok(value.clone()) } else { Err(no()) };
    match node {
        Node::Object(members) => object(members, value),
        Node::Optional(of) | Node::Default(_, of) | Node::Prefault(_, of) | Node::Catch(of) => parse(of, value),
        Node::Nullable(of) => match value {
            Value::Null => Ok(Value::Null),
            _ => parse(of, value),
        },
        // Zod measures text in code points (`codePointLength`), not UTF-16 units.
        Node::Text(max, pattern) => fits(value.as_str().is_some_and(|s| max.is_none_or(|max| s.chars().count() <= max) && pattern.as_ref().is_none_or(|p| p.is_match(s)))),
        Node::Number { int, ge, gt, le, zero_or } => fits(value.as_f64().is_some_and(|n| {
            n.is_finite()
                && (!int || (n.fract() == 0.0 && n.abs() <= 9_007_199_254_740_991.0))
                && ge.is_none_or(|low| n >= low)
                && gt.is_none_or(|low| n > low)
                && le.is_none_or(|high| n <= high)
                && zero_or.is_none_or(|(low, high)| n == 0.0 || (low..=high).contains(&n))
        })),
        Node::Bool => fits(matches!(value, Value::Bool(_))),
        Node::Any => Ok(value.clone()),
        // Numbers by value: `1.0` in a file is the number 1.
        Node::OneOf(all) => fits(all.iter().any(|one| one == value || one.as_f64().is_some_and(|n| value.as_f64() == Some(n)))),
        Node::Union(all) => all.iter().find_map(|of| parse(of, value).ok()).ok_or_else(no),
        Node::Array(max, of) => match value {
            Value::Arr(items) if max.is_none_or(|max| items.len() <= max) => {
                items.iter().enumerate().map(|(i, item)| parse(of, item).map_err(|e| e.at(&i.to_string()))).collect::<Result<_, _>>().map(Value::Arr)
            }
            _ => Err(no()),
        },
        Node::Record(key, of) => match value {
            Value::Obj(members) => {
                let mut out = Vec::with_capacity(members.len());
                for (name, v) in members.iter().filter(|(k, _)| k != "__proto__") {
                    parse(key, &Value::Str(name.clone())).map_err(|e| e.at(name))?;
                    out.push((name.clone(), parse(of, v).map_err(|e| e.at(name))?));
                }
                Ok(Value::Obj(out))
            }
            _ => Err(no()),
        },
    }
}

/// `KesherConfigSchema.parse`: the whole settings with every default filled in. `stored` is read as `JSON.parse` reads
/// it ([`crate::config_keep::parse_as_javascript`]).
///
/// # Errors
/// A setting does not fit; the message names its place.
pub fn check(stored: &Value) -> Result<Value, String> {
    object(root(), stored).map_err(Refused::says)
}

/// One top-level setting on its own (`KesherConfigSchema.shape[name]`): the checked value, `None` when it stays out.
///
/// # Errors
/// The schema has no such setting, or the value does not fit.
pub fn check_setting(name: &str, value: Option<&Value>) -> Result<Option<Value>, String> {
    let (_, node) = root().iter().find(|(n, _)| n == name).ok_or_else(|| "no such setting".to_string())?;
    member(node, value).map_err(|e| e.at(name).says())
}

/// The members a top-level section has in the schema; empty for a setting that is not a section.
pub fn fields(name: &str) -> Vec<&'static str> {
    let mut at = root().iter().find(|(n, _)| n == name).map(|(_, node)| node);
    while let Some(Node::Optional(of) | Node::Nullable(of) | Node::Catch(of) | Node::Default(_, of) | Node::Prefault(_, of)) = at {
        at = Some(of);
    }
    match at {
        Some(Node::Object(members)) => members.iter().map(|(n, _)| n.as_str()).collect(),
        _ => Vec::new(),
    }
}
