//! `applyBpOps` of packages/shared/src/unreal-bp.ts (K141, the shared graph operations): the changes to a saved
//! Blueprint graph with Unreal closed. Pure: the Blueprint and the operations are [`Value`]s, so members the code does
//! not know keep their place. The palette's common nodes and the engine classes' parents are in `bp_common.json`,
//! written by tools/identity/fixtures/bp-ops.ts from the TypeScript.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use crate::agent::js;
use crate::json::Value;

fn data() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| Value::parse(include_str!("bp_common.json")).expect("bp_common.json is JSON"))
}

pub(super) fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

pub(super) fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(super) fn text(s: impl Into<String>) -> Value {
    Value::text(s)
}

pub(super) fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

/// `o[key] = value`.
pub(super) fn set(o: &mut Value, key: &str, value: Value) {
    if let Value::Obj(members) = o {
        match members.iter_mut().find(|(k, _)| k == key) {
            Some(member) => member.1 = value,
            None => members.push((key.to_string(), value)),
        }
    }
}

/// `delete o[key]`.
pub(super) fn remove(o: &mut Value, key: &str) {
    if let Value::Obj(members) = o {
        members.retain(|(k, _): &(String, Value)| k != key);
    }
}

fn member<'a>(o: &'a mut Value, key: &str) -> Option<&'a mut Value> {
    match o {
        Value::Obj(members) => members.iter_mut().find(|(k, _)| k == key).map(|(_, v)| v),
        _ => None,
    }
}

pub(super) fn list<'a>(o: &'a mut Value, key: &str) -> Option<&'a mut Vec<Value>> {
    match member(o, key) {
        Some(Value::Arr(items)) => Some(items),
        _ => None,
    }
}

/// `String(v)`.
pub(super) fn js_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Num(n) => match n.parse::<f64>() {
            Ok(f64::INFINITY) => "Infinity".into(),
            Ok(f64::NEG_INFINITY) => "-Infinity".into(),
            Ok(number) => Value::number(number).write(),
            Err(_) => n.clone(),
        },
        Value::Str(s) => s.clone(),
        Value::Arr(a) => a.iter().map(|x| if *x == Value::Null { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        Value::Obj(_) => "[object Object]".into(),
    }
}

/// `v ?? …`: absent and `null` are the same.
pub(super) fn given<'a>(o: &'a Value, key: &str) -> Option<&'a Value> {
    o.get(key).filter(|v| **v != Value::Null)
}

/// `String(o[key] ?? fallback)`.
pub(super) fn string_or(o: &Value, key: &str, fallback: &str) -> String {
    given(o, key).map_or_else(|| fallback.to_string(), js_string)
}

pub(super) fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Num(n)) => n.parse::<f64>().is_ok_and(|n| n != 0.0),
        Some(Value::Str(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// `Number(s)`.
fn number_of_text(s: &str) -> f64 {
    let s = js::trim(s);
    if s.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0o", 8), ("0b", 2)] {
        if s.len() > 2 && s.get(..2).is_some_and(|p| p.eq_ignore_ascii_case(prefix)) {
            return number_of_radix(&s[2..], radix);
        }
    }
    match s {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        // Rust also reads "inf" and "nan", which JavaScript does not.
        _ if s.chars().all(|c| c.is_ascii_digit() || "+-.eE".contains(c)) => s.parse().unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// Reads the unsigned binary, octal and hex forms of `Number`.
fn number_of_radix(digits: &str, radix: u32) -> f64 {
    // Retain the 53 significant bits and track the rest for ties-to-even rounding.
    let mut significand = 0_u64;
    let mut bits = 0;
    let mut guard = false;
    let mut sticky = false;
    for c in digits.chars() {
        let Some(digit) = c.to_digit(radix) else { return f64::NAN };
        for shift in (0..radix.trailing_zeros()).rev() {
            let bit = u64::from(digit >> shift & 1);
            if bits == 0 && bit == 0 {
                continue;
            }
            bits += 1;
            match bits {
                1..=53 => significand = (significand << 1) | bit,
                54 => guard = bit != 0,
                _ => sticky |= bit != 0,
            }
        }
    }
    if guard && (sticky || significand & 1 != 0) {
        significand += 1;
    }
    significand as f64 * 2.0_f64.powi((bits - 53).max(0))
}

/// `Number(v ?? …) || fallback`.
pub(super) fn number_or(v: Option<&Value>, fallback: f64) -> f64 {
    let n = match v {
        None | Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => f64::from(u8::from(*b)),
        Some(Value::Num(n)) => n.parse().unwrap_or(f64::NAN),
        Some(v) => number_of_text(&js_string(v)),
    };
    if n.is_nan() || n == 0.0 {
        fallback
    } else {
        n
    }
}

/// `Math.round`.
fn round(n: f64) -> f64 {
    let floor = n.floor();
    if n - floor >= 0.5 { floor + 1.0 } else { floor }
}

fn class_name(c: &str) -> &str {
    let c = c.rsplit(['/', '.']).next().unwrap_or(c);
    c.strip_suffix("_C").unwrap_or(c)
}

/// Whether one class is the other or a child of it; `None` when the classes are not known here.
fn is_child_class(child: &str, parent: &str, parents: &Value) -> Option<bool> {
    let want = class_name(parent);
    if want == "Object" {
        return Some(true);
    }
    let mut at = class_name(child).to_string();
    let mut seen = HashSet::new();
    while !at.is_empty() && !seen.contains(&at) {
        if at == want {
            return Some(true);
        }
        seen.insert(at.clone());
        let up = given(parents, &at).or_else(|| given(parents, &format!("{at}_C"))).or_else(|| data().get("parents").and_then(|p| p.get(&at)));
        at = up.and_then(Value::as_str).map_or_else(String::new, |u| class_name(u).to_string());
    }
    seen.contains("Object").then_some(false)
}

const NUMBERS: [&str; 6] = ["int", "int64", "byte", "real", "float", "double"];

/// A pin type's category, sub type and whether it is a list.
fn pin_parts(kind: &str) -> (String, &str, bool) {
    let (t, list) = match kind.strip_suffix("[]") {
        Some(t) => (t, true),
        None => (kind, false),
    };
    let (cat, sub) = t.split_once(':').unwrap_or((t, ""));
    (cat.to_lowercase(), sub, list)
}

/// Whether a wire from an output pin's type fits an input pin's (Unreal's K2 schema), and in short why.
pub fn pins_fit(from: &str, to: &str, parents: &Value) -> (bool, String) {
    let (a, a_sub, a_list) = pin_parts(from);
    let (b, b_sub, b_list) = pin_parts(to);
    let yes = |why: String| (true, why);
    let no = |why: String| (false, why);
    let differ = || format!("{from} ≠ {to}");
    let subs = || format!("{a_sub} ≠ {b_sub}");
    let (a, b) = (a.as_str(), b.as_str());
    if (a == "exec") != (b == "exec") {
        return no("Exec ≠ value".into());
    }
    if a == "exec" {
        return yes(String::new());
    }
    if a == "wildcard" || b == "wildcard" {
        if a_list != b_list && !(a == "wildcard" && b == "wildcard") {
            return no(if a_list { "A list into a single value" } else { "A single value into a list" }.into());
        }
        return yes(if a == b { String::new() } else { format!("→ {}", if a == "wildcard" { to } else { from }) });
    }
    if a_list != b_list {
        return no(differ());
    }
    if from == to {
        return yes(String::new());
    }
    if NUMBERS.contains(&a) && NUMBERS.contains(&b) {
        if !a_sub.is_empty() && !b_sub.is_empty() && a_sub != b_sub {
            return no(subs());
        }
        return yes(if a == b { String::new() } else { format!("{a} → {b}") });
    }
    if a == "enum" && b == "enum" {
        return if a_sub == b_sub || a_sub.is_empty() || b_sub.is_empty() { yes(String::new()) } else { no(subs()) };
    }
    let to_string = NUMBERS.contains(&a) || ["bool", "name", "text"].contains(&a);
    let struct_to_string = a == "struct" && ["Vector", "Vector2D", "Rotator", "Transform", "LinearColor", "IntPoint", "IntVector"].contains(&a_sub);
    if !a_list && b == "string" && (to_string || struct_to_string) {
        return yes(format!("{} → string", if a_sub.is_empty() { a } else { a_sub }));
    }
    if !a_list && matches!((a, b), ("string", "name" | "text") | ("name", "text")) {
        return yes(format!("{a} → {b}"));
    }
    if a == "struct" && b == "struct" {
        return if a_sub.is_empty() || b_sub.is_empty() || a_sub == b_sub { yes(String::new()) } else { no(subs()) };
    }
    let family = |c: &str| match c {
        "object" | "softobject" | "interface" => "object",
        "class" | "softclass" => "class",
        _ => "",
    };
    if !family(a).is_empty() && family(a) == family(b) {
        if b == "interface" || a == "interface" {
            return yes(if a == b { String::new() } else { "checked by Unreal".into() });
        }
        let conversion = if a == b { String::new() } else { format!("{a} → {b}") };
        if a_sub.is_empty() || b_sub.is_empty() {
            return yes(conversion);
        }
        return match is_child_class(a_sub, b_sub, parents) {
            Some(false) => no(format!("{} is not a {}", class_name(a_sub), class_name(b_sub))),
            None if conversion.is_empty() => yes("checked by Unreal".into()),
            _ => yes(conversion),
        };
    }
    if a == b && (a_sub.is_empty() || b_sub.is_empty() || a_sub == b_sub) {
        return yes(String::new());
    }
    no(differ())
}

fn pin(name: &str, dir: &str, kind: &str, label: Option<&str>) -> Value {
    let mut members = vec![("name", text(name)), ("dir", text(dir)), ("type", text(kind))];
    if let Some(label) = label {
        members.push(("label", text(label)));
    }
    object(members)
}

fn exec_in() -> Value {
    pin("execute", "in", "exec", None)
}

fn exec_out() -> Value {
    pin("then", "out", "exec", None)
}

/// "PrintString" → "Print String".
pub(super) fn spaced(s: &str) -> String {
    let mut out = String::new();
    let mut last = ' ';
    for c in s.replace('_', " ").chars() {
        if c.is_ascii_uppercase() && (last.is_ascii_lowercase() || last.is_ascii_digit()) {
            out.push(' ');
        }
        out.push(c);
        last = c;
    }
    js::trim(&out).to_string()
}

/// The common node of a type, told apart by one more member (`function`, `event` or `macro`).
fn common(kind: &str, by: Option<(&str, &str)>) -> Option<&'static Value> {
    items(data().get("nodes")).iter().find(|c| str_of(c, "type") == kind && by.is_none_or(|(key, value)| c.get(key).and_then(Value::as_str) == Some(value)))
}

/// The title, class and pins of a node added with Unreal closed.
fn template(op: &Value, doc: &Value) -> Result<(String, String, Vec<Value>), String> {
    let kind = string_or(op, "type", "");
    let pins_given = match op.get("pins") {
        Some(Value::Arr(pins)) => Some(
            pins.iter()
                .filter(|p| p.get("name").and_then(Value::as_str).is_some())
                .map(|p| {
                    let label = p.get("label").filter(|l| truthy(Some(l))).map(js_string);
                    let mut out = pin(str_of(p, "name"), if str_of(p, "dir") == "out" { "out" } else { "in" }, &string_or(p, "type", "wildcard"), label.as_deref());
                    if let Some(default) = p.get("default") {
                        set(&mut out, "default", text(js_string(default)));
                    }
                    out
                })
                .collect::<Vec<_>>(),
        ),
        _ => None,
    };
    let known = |c: Option<&Value>| c.and_then(|c| c.get("pins")).map(|p| items(Some(p)).to_vec());
    let title = |c: Option<&Value>| c.map(|c| str_of(c, "title").to_string());
    let done = |title: String, class: &str, pins: Vec<Value>| Ok((title, class.to_string(), pins));
    match kind.as_str() {
        "call" => {
            let function = string_or(op, "function", "");
            let short = function.rsplit(':').next().unwrap_or(&function);
            let c = common("call", Some(("function", &function)));
            done(title(c).unwrap_or_else(|| spaced(short.strip_prefix("K2_").unwrap_or(short))), "K2Node_CallFunction", pins_given.or_else(|| known(c)).unwrap_or_else(|| vec![exec_in(), exec_out()]))
        }
        "event" => {
            let event = string_or(op, "event", "");
            let c = common("event", Some(("event", &event)));
            let shown = event.strip_prefix("Receive").unwrap_or(&event);
            done(title(c).unwrap_or_else(|| format!("Event {shown}")), "K2Node_Event", pins_given.or_else(|| known(c)).unwrap_or_else(|| vec![exec_out()]))
        }
        "custom_event" => done(string_or(op, "name", "NewEvent"), "K2Node_CustomEvent", vec![exec_out()]),
        "macro" => {
            let name = string_or(op, "macro", "");
            let c = common("macro", Some(("macro", &name)));
            let pins = pins_given.or_else(|| known(c)).unwrap_or_else(|| vec![pin("Exec", "in", "exec", None), pin("Completed", "out", "exec", None)]);
            done(title(c).unwrap_or_else(|| spaced(&name)), "K2Node_MacroInstance", pins)
        }
        "cast" => {
            let class = string_or(op, "class", "Actor");
            let short = class_name(&class);
            let object_type = if class.starts_with('/') { format!("object:{short}_C") } else { format!("object:{short}") };
            let pins = vec![
                exec_in(),
                pin("Object", "in", "object:Object", None),
                exec_out(),
                pin("CastFailed", "out", "exec", Some("Cast Failed")),
                pin(&format!("As{short}"), "out", &object_type, Some(&format!("As {short}"))),
            ];
            done(format!("Cast To {short}"), "K2Node_DynamicCast", pins)
        }
        "get" | "set" => {
            let name = string_or(op, "variable", "");
            let variable = items(doc.get("variables")).iter().find(|v| v.get("name").and_then(Value::as_str) == Some(&name));
            // The plugin's `type` has no list mark; `ptype` has it.
            let t = variable.map_or_else(
                || "wildcard".to_string(),
                |v| {
                    let full = str_of(v, "type");
                    let base = full.strip_suffix("[]").unwrap_or(full);
                    if str_of(v, "ptype").ends_with("[]") || full.ends_with("[]") {
                        format!("{base}[]")
                    } else {
                        base.to_string()
                    }
                },
            );
            if kind == "get" {
                done(name.clone(), "K2Node_VariableGet", vec![pin(&name, "out", &t, None)])
            } else {
                done(format!("Set {name}"), "K2Node_VariableSet", vec![exec_in(), pin(&name, "in", &t, None), exec_out(), pin("Output_Get", "out", &t, None)])
            }
        }
        _ => {
            let Some(c) = common(&kind, None) else { return Err(format!("Unknown node type {kind}")) };
            let title = if kind == "timeline" { string_or(op, "name", "Timeline") } else { str_of(c, "title").to_string() };
            done(title, str_of(c, "class"), known(Some(c)).unwrap_or_default())
        }
    }
}

/// Why a typed value cannot go into a pin of this type.
fn bad_value(kind: &str, value: &str) -> Option<&'static str> {
    let (cat, _, list) = pin_parts(kind);
    let trimmed = js::trim(value);
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    match cat.as_str() {
        _ if list => Some("A list has no value to type: wire one in"),
        "bool" if !value.eq_ignore_ascii_case("true") && !value.eq_ignore_ascii_case("false") => Some("Type true or false"),
        "int" | "int64" if !digits(trimmed.strip_prefix('-').unwrap_or(trimmed)) => Some("Type a whole number"),
        "real" | "float" | "double" if !number_of_text(trimmed).is_finite() => Some("Type a number"),
        "exec" => Some("An execution pin has no value"),
        _ => None,
    }
}

/// A function or event name: letters, digits and `_`.
fn word(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
}

fn comment_text(op: &Value, fallback: &str) -> String {
    let raw = string_or(op, "text", fallback);
    let units: Vec<u16> = raw.encode_utf16().take(300).collect();
    // Match the JSON reader's treatment of a surrogate split at the boundary.
    String::from_utf16_lossy(&units)
}

pub(super) fn key(node: &str, pin: &str) -> String {
    format!("{node}:{pin}")
}

fn split(link: &str) -> (&str, &str) {
    link.split_once(':').unwrap_or_else(|| {
        // Without a colon, TypeScript uses slice(0, -1) and slice(0).
        let end = link.char_indices().next_back().map_or(0, |(i, _)| i);
        (&link[..end], link)
    })
}

pub(super) fn links(pin: &Value) -> Vec<String> {
    items(pin.get("links")).iter().map(js_string).collect()
}

/// Sets a pin's wires, leaving none as no member.
pub(super) fn set_links(pin: &mut Value, mut wires: Vec<String>) {
    let mut seen = HashSet::new();
    wires.retain(|w| seen.insert(w.clone()));
    write_links(pin, wires);
}

fn write_links(pin: &mut Value, wires: Vec<String>) {
    if wires.is_empty() {
        remove(pin, "links");
    } else {
        set(pin, "links", Value::Arr(wires.into_iter().map(Value::Str).collect()));
    }
}

/// A place of a pin: its node's and its own.
pub(super) type At = (usize, usize);

pub(super) fn pin_at(nodes: &[Value], (n, p): At) -> &Value {
    &items(nodes[n].get("pins"))[p]
}

pub(super) fn pin_mut(nodes: &mut [Value], (n, p): At) -> &mut Value {
    &mut list(&mut nodes[n], "pins").expect("a pin found before")[p]
}

/// The pin with this name and another direction than `dir`, of the node with this id.
fn other_end(nodes: &[Value], node: &str, name: &str, dir: &str) -> Option<At> {
    let n = nodes.iter().position(|x| str_of(x, "id") == node)?;
    let p = items(nodes[n].get("pins")).iter().position(|x| str_of(x, "name") == name && str_of(x, "dir") != dir)?;
    Some((n, p))
}

/// Takes a pin's wires off (or one of them), at both ends.
pub(super) fn unlink(nodes: &mut [Value], at: At, only: Option<&str>) {
    let here = key(str_of(&nodes[at.0], "id"), str_of(pin_at(nodes, at), "name"));
    let dir = str_of(pin_at(nodes, at), "dir").to_string();
    let wires = links(pin_at(nodes, at));
    for wire in wires.iter().filter(|w| only.is_none_or(|o| *w == o)) {
        let (node, name) = split(wire);
        if let Some(there) = other_end(nodes, node, name, &dir) {
            if pin_at(nodes, there).get("links").is_some() {
                let mut left = links(pin_at(nodes, there));
                left.retain(|x| *x != here);
                write_links(pin_mut(nodes, there), left);
            }
        }
    }
    let left = only.map_or_else(Vec::new, |o| wires.into_iter().filter(|w| w != o).collect());
    write_links(pin_mut(nodes, at), left);
}

/// The state of one `apply` over its operations.
struct Ops<'a> {
    refs: HashMap<String, String>,
    counter: usize,
    tab: usize,
    parents: &'a Value,
}

fn graphs(doc: &Value) -> &[Value] {
    items(doc.get("graphs"))
}

fn nodes_of(graph: &Value) -> &[Value] {
    items(graph.get("nodes"))
}

fn tab_nodes(doc: &mut Value, tab: usize) -> &mut Vec<Value> {
    let graph = &mut list(doc, "graphs").expect("the tab was found")[tab];
    if list(graph, "nodes").is_none() {
        set(graph, "nodes", Value::Arr(Vec::new()));
    }
    list(graph, "nodes").expect("just set")
}

impl Ops<'_> {
    /// The id asked for when it is free, else a new one.
    fn id(&mut self, doc: &Value, want: Option<&Value>) -> String {
        let used: HashSet<&str> = graphs(doc).iter().flat_map(nodes_of).map(|n| str_of(n, "id")).collect();
        if let Some(want) = want.and_then(Value::as_str).filter(|w| !w.is_empty() && !used.contains(w)) {
            return want.to_string();
        }
        let count = nodes_of(&graphs(doc)[self.tab]).len();
        loop {
            self.counter += 1;
            let id = format!("new-{}", count + self.counter);
            if !used.contains(id.as_str()) {
                return id;
            }
        }
    }

    /// The node an operation names (an id or an earlier `ref`).
    fn node(&self, nodes: &[Value], id: Option<&Value>) -> Option<usize> {
        let s = id.filter(|v| **v != Value::Null).map_or_else(String::new, js_string);
        let real = self.refs.get(&s).unwrap_or(&s);
        nodes.iter().position(|n| n.get("id").and_then(Value::as_str) == Some(real))
    }

    /// The pin of a name or label, any case; "exec"/"then" and such name the first exec pin.
    fn pin(&self, nodes: &[Value], node: Option<usize>, name: Option<&Value>, dir: &str) -> Option<At> {
        let n = node?;
        let s = name.filter(|v| **v != Value::Null).map_or_else(String::new, js_string).to_lowercase();
        let pins: Vec<(usize, &Value)> = items(nodes[n].get("pins")).iter().enumerate().filter(|(_, p)| str_of(p, "dir") == dir).collect();
        let named = pins.iter().find(|(_, p)| str_of(p, "name").to_lowercase() == s || p.get("label").and_then(Value::as_str).is_some_and(|l| l.to_lowercase() == s));
        let exec = || ["exec", "execute", "then", "in", "out"].contains(&s.as_str()).then(|| pins.iter().find(|(_, p)| str_of(p, "type") == "exec")).flatten();
        named.or_else(exec).map(|(p, _)| (n, *p))
    }

    /// One operation on `doc`; the node it made.
    fn apply(&mut self, doc: &mut Value, op: &Value, kind: &str) -> Result<Option<String>, String> {
        let tab = self.tab;
        let gone = || "Node not found".to_string();
        let missing_pin = || format!("Pin not found: {}", string_or(op, "pin", ""));
        let nodes = nodes_of(&graphs(doc)[tab]);
        match kind {
            "add" => return self.add(doc, op),
            "delete" => {
                let n = self.node(nodes, op.get("node")).ok_or_else(gone)?;
                let class = str_of(&nodes[n], "class");
                if class.contains("FunctionEntry") || class.contains("FunctionResult") {
                    return Err("A function's entry and return nodes stay".into());
                }
                let nodes = tab_nodes(doc, tab);
                for p in 0..items(nodes[n].get("pins")).len() {
                    unlink(nodes, (n, p), None);
                }
                nodes.remove(n);
            }
            "move" => {
                let n = self.node(nodes, op.get("node")).ok_or_else(gone)?;
                let node = &mut tab_nodes(doc, tab)[n];
                for axis in ["x", "y"] {
                    if let Some(v) = op.get(axis) {
                        set(node, axis, Value::number(round(number_or(Some(v), 0.0))));
                    }
                }
            }
            "resize" => {
                let n = self.node(nodes, op.get("node")).filter(|&n| str_of(&nodes[n], "class") == "EdGraphNode_Comment").ok_or("Comment box not found")?;
                let node = &mut tab_nodes(doc, tab)[n];
                for (side, fallback) in [("width", 400.0), ("height", 200.0)] {
                    let value = number_or(given(op, side).or_else(|| node.get(side)), fallback);
                    set(node, side, Value::number(value.clamp(64.0, 8000.0)));
                }
            }
            "comment" => {
                let n = self.node(nodes, op.get("node")).ok_or_else(gone)?;
                let node = &mut tab_nodes(doc, tab)[n];
                let comment = comment_text(op, "");
                let is_box = str_of(node, "class") == "EdGraphNode_Comment";
                set(node, "comment", text(comment.clone()));
                if is_box {
                    set(node, "title", text(comment.clone()));
                }
                if comment.is_empty() {
                    remove(node, "comment");
                }
                if let (Some(color), true) = (op.get("color").and_then(Value::as_str), is_box) {
                    set(node, "color", text(color));
                }
            }
            "set" => {
                let n = self.node(nodes, op.get("node"));
                let at = self.pin(nodes, n, op.get("pin"), "in").ok_or_else(missing_pin)?;
                let value = string_or(op, "value", "");
                let target = pin_at(nodes, at);
                let kind = str_of(target, "type").to_string();
                if let Some(bad) = bad_value(&kind, &value) {
                    return Err(format!("{}: {bad}", target.get("label").and_then(Value::as_str).unwrap_or_else(|| str_of(target, "name"))));
                }
                let value = if pin_parts(&kind).0 == "bool" { value.to_lowercase() } else { value };
                set(pin_mut(tab_nodes(doc, tab), at), "default", text(value));
            }
            "disconnect" => {
                let n = self.node(nodes, op.get("node"));
                let at = self.pin(nodes, n, op.get("pin"), "in").or_else(|| self.pin(nodes, n, op.get("pin"), "out")).ok_or_else(missing_pin)?;
                let link = op.get("link").and_then(Value::as_str).filter(|l| !l.is_empty());
                if link.is_some_and(|l| !links(pin_at(nodes, at)).iter().any(|w| w == l)) {
                    return Err("That wire was not found".into());
                }
                unlink(tab_nodes(doc, tab), at, link);
            }
            "connect" => self.connect(doc, op)?,
            "collapse" => return self.collapse(doc, op).map(Some),
            _ => return Err(format!("Unknown operation {kind}")),
        }
        Ok(None)
    }

    fn add(&mut self, doc: &mut Value, op: &Value) -> Result<Option<String>, String> {
        let kind = string_or(op, "type", "");
        if kind.is_empty() {
            return Err("Which node?".into());
        }
        let x = Value::number(round(number_or(op.get("x"), 0.0)));
        let y = Value::number(round(number_or(op.get("y"), 0.0)));
        let made = if kind == "comment_box" {
            let id = self.id(doc, op.get("id"));
            let comment = comment_text(op, "Comment");
            let comment = match comment.as_str() {
                "" => "Comment",
                short => short,
            };
            let size = |side: &str, fallback: f64| Value::number(number_or(given(op, side), fallback).clamp(64.0, 8000.0));
            let mut members = vec![
                ("id", text(id.clone())),
                ("title", text(comment)),
                ("comment", text(comment)),
                ("class", text("EdGraphNode_Comment")),
                ("x", x),
                ("y", y),
                ("width", size("width", 400.0)),
                ("height", size("height", 200.0)),
            ];
            if let Some(color) = op.get("color").and_then(Value::as_str) {
                members.push(("color", text(color)));
            }
            members.push(("pins", Value::Arr(Vec::new())));
            tab_nodes(doc, self.tab).push(object(members));
            id
        } else {
            if kind == "call" && !truthy(op.get("function")) {
                return Err("Which function?".into());
            }
            let variable = string_or(op, "variable", "");
            if (kind == "get" || kind == "set") && !items(doc.get("variables")).iter().any(|v| v.get("name").and_then(Value::as_str) == Some(&variable)) {
                return Err(format!("No variable {variable}"));
            }
            if kind == "custom_event" && !word(&string_or(op, "name", "")) {
                return Err("A custom event needs a name (letters, digits, _)".into());
            }
            if kind == "timeline" {
                let name = string_or(op, "name", "Timeline");
                if graphs(doc).iter().flat_map(nodes_of).any(|n| str_of(n, "class") == "K2Node_Timeline" && str_of(n, "title") == name) {
                    return Err(format!("A timeline named {name} already exists"));
                }
                if str_of(&graphs(doc)[self.tab], "kind") != "event" {
                    return Err("Timelines go in the event graph (not in a function)".into());
                }
            }
            let (title, class, pins) = template(op, doc)?;
            // Unreal keeps one node per overridden event: adding it again gives the one there.
            let existing = (kind == "event")
                .then(|| graphs(doc).iter().flat_map(nodes_of).find(|n| str_of(n, "class") == "K2Node_Event" && str_of(n, "title") == title))
                .flatten()
                .map(|n| str_of(n, "id").to_string());
            match existing {
                Some(id) => id,
                None => {
                    let id = self.id(doc, op.get("id"));
                    let mut members = vec![("id", text(id.clone())), ("title", text(title)), ("class", text(class)), ("x", x), ("y", y), ("pins", Value::Arr(pins))];
                    if kind == "call" {
                        members.push(("function", text(string_or(op, "function", ""))));
                    }
                    if kind == "get" || kind == "set" {
                        members.push(("variable", text(variable)));
                    }
                    tab_nodes(doc, self.tab).push(object(members));
                    id
                }
            }
        };
        if let Some(name) = op.get("ref").and_then(Value::as_str).filter(|r| !r.is_empty()) {
            self.refs.insert(name.to_string(), made.clone());
        }
        Ok(Some(made))
    }

    fn connect(&mut self, doc: &mut Value, op: &Value) -> Result<(), String> {
        if !truthy(op.get("from")) || !truthy(op.get("to")) {
            return Err("connect needs from and to".into());
        }
        let none = Value::Null;
        let (from, to) = (op.get("from").unwrap_or(&none), op.get("to").unwrap_or(&none));
        let nodes = nodes_of(&graphs(doc)[self.tab]);
        let (a, b) = (self.node(nodes, from.get("node")), self.node(nodes, to.get("node")));
        let (Some(pa), Some(pb)) = (self.pin(nodes, a, from.get("pin"), "out"), self.pin(nodes, b, to.get("pin"), "in")) else {
            let part = |end: &Value, key: &str| end.get(key).map_or_else(|| "undefined".to_string(), js_string);
            return Err(format!("Pin not found: {}.{} → {}.{}", part(from, "node"), part(from, "pin"), part(to, "node"), part(to, "pin")));
        };
        if pa.0 == pb.0 {
            return Err("A node does not connect to itself".into());
        }
        let (from_type, to_type) = (str_of(pin_at(nodes, pa), "type").to_string(), str_of(pin_at(nodes, pb), "type").to_string());
        let (ok, why) = pins_fit(&from_type, &to_type, self.parents);
        if !ok {
            return Err(format!("These pins cannot be connected: {} → {} ({why})", str_of(pin_at(nodes, pa), "name"), str_of(pin_at(nodes, pb), "name")));
        }
        let nodes = tab_nodes(doc, self.tab);
        // One wire into a data input and one out of an exec output: the new one replaces it.
        if to_type != "exec" {
            unlink(nodes, pb, None);
        }
        if from_type == "exec" {
            unlink(nodes, pa, None);
        }
        for (end, other) in [(pa, pb), (pb, pa)] {
            let wire = key(str_of(&nodes[other.0], "id"), str_of(pin_at(nodes, other), "name"));
            let mut wires = links(pin_at(nodes, end));
            wires.push(wire);
            set_links(pin_mut(nodes, end), wires);
        }
        remove(pin_mut(nodes, pb), "default");
        // A wildcard takes the type wired to it, with the node's other wildcard pins.
        let settle = if pin_parts(&to_type).0 == "wildcard" {
            Some((pb.0, from_type))
        } else if pin_parts(&from_type).0 == "wildcard" {
            Some((pa.0, to_type))
        } else {
            None
        };
        if let Some((n, concrete)) = settle.filter(|(_, c)| pin_parts(c).0 != "wildcard") {
            let plain = concrete.strip_suffix("[]").unwrap_or(&concrete);
            for p in list(&mut nodes[n], "pins").into_iter().flatten() {
                let (cat, _, is_list) = pin_parts(str_of(p, "type"));
                if cat == "wildcard" {
                    set(p, "type", text(if is_list { format!("{plain}[]") } else { plain.to_string() }));
                }
            }
        }
        Ok(())
    }

    /// Collapse to Function: the chosen nodes move into a new function graph between its entry and return nodes, and a
    /// call node takes their place; every wire that crossed goes through a parameter.
    fn collapse(&mut self, doc: &mut Value, op: &Value) -> Result<String, String> {
        let name = js::trim(&string_or(op, "name", "")).to_string();
        let ids: Vec<String> = items(op.get("nodes")).iter().map(js_string).map(|s| self.refs.get(&s).cloned().unwrap_or(s)).collect();
        let nodes = nodes_of(&graphs(doc)[self.tab]);
        let chosen: Vec<usize> = (0..nodes.len()).filter(|&i| ids.iter().any(|id| id == str_of(&nodes[i], "id")) && str_of(&nodes[i], "class") != "EdGraphNode_Comment").collect();
        if chosen.is_empty() {
            return Err("Choose the nodes to collapse".into());
        }
        if !word(&name) {
            return Err("A function needs a name (letters, digits, _)".into());
        }
        if graphs(doc).iter().any(|g| str_of(g, "name") == name) {
            return Err(format!("The Blueprint already has a function named {name}"));
        }
        let stays = |n: &Value| ["Event", "FunctionEntry", "FunctionResult", "Tunnel", "Timeline"].iter().any(|c| str_of(n, "class").contains(c)) || str_of(n, "function") == "KismetSystemLibrary:Delay";
        if chosen.iter().any(|&i| stays(&nodes[i])) {
            return Err("These nodes cannot go into a function (an event, the function's entry, or a latent node like Delay is among them)".into());
        }
        let inside: HashSet<String> = chosen.iter().map(|&i| str_of(&nodes[i], "id").to_string()).collect();
        let at = |axis: &str| chosen.iter().map(|&i| number_or(nodes[i].get(axis), 0.0)).collect::<Vec<_>>();
        let (xs, ys) = (at("x"), at("y"));
        let min = |v: &[f64]| v.iter().copied().fold(f64::INFINITY, f64::min);
        let max = |v: &[f64]| v.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        let mean = |v: &[f64]| round(v.iter().sum::<f64>() / v.len() as f64);
        let (entry_x, result_x, top, mid_x, mid_y) = (min(&xs) - 300.0, max(&xs) + 300.0, min(&ys), mean(&xs), mean(&ys));
        // The three new nodes wait at the end of a copy of the list, so wires are changed in one place.
        let ids = [self.id(doc, None), self.id(doc, None), self.id(doc, None)];
        let end = |id: &str, title: &str, class: &str, x: f64| {
            object(vec![("id", text(id)), ("title", text(title)), ("class", text(class)), ("x", Value::number(x)), ("y", Value::number(top)), ("pins", Value::Arr(Vec::new()))])
        };
        let mut all = std::mem::take(tab_nodes(doc, self.tab));
        let count = all.len();
        let (entry, result, call) = (count, count + 1, count + 2);
        all.push(end(&ids[0], &name, "K2Node_FunctionEntry", entry_x));
        all.push(end(&ids[1], "Return Node", "K2Node_FunctionResult", result_x));
        all.push(object(vec![
            ("id", text(ids[2].clone())),
            ("title", text(spaced(&name))),
            ("class", text("K2Node_CallFunction")),
            ("function", text(name.clone())),
            ("x", Value::number(mid_x)),
            ("y", Value::number(mid_y)),
            ("pins", Value::Arr(Vec::new())),
        ]));
        for &n in &chosen {
            for p in 0..items(all[n].get("pins")).len() {
                cross_wires(&mut all, count, &inside, (n, p), (entry, result, call));
            }
        }
        // A function has exec in and out unless everything inside is pure.
        let pure = chosen.iter().all(|&i| is_pure(&all[i]));
        if !pure {
            for (n, name, dir, place) in [(entry, "then", "out", 0), (result, "execute", "in", 0), (call, "execute", "in", 0), (call, "then", "out", 1)] {
                let pins = list(&mut all[n], "pins").expect("made with pins");
                if !pins.iter().any(|p| str_of(p, "name") == name) {
                    pins.insert(place.min(pins.len()), pin(name, dir, "exec", None));
                }
            }
        }
        let mut made = all.split_off(count);
        let call = made.pop().expect("three were pushed");
        let result = made.pop().expect("three were pushed");
        let entry = made.pop().expect("three were pushed");
        let mut body = vec![entry];
        let mut left = Vec::new();
        for (i, node) in all.into_iter().enumerate() {
            if chosen.contains(&i) {
                body.push(node);
            } else if !inside.contains(str_of(&node, "id")) {
                left.push(node);
            }
        }
        body.push(result);
        let call_id = str_of(&call, "id").to_string();
        left.push(call);
        *tab_nodes(doc, self.tab) = left;
        list(doc, "graphs").expect("the tab was found").push(object(vec![("name", text(name)), ("kind", text("function")), ("nodes", Value::Arr(body))]));
        Ok(call_id)
    }
}

fn is_pure(node: &Value) -> bool {
    let class = str_of(node, "class");
    !["Comment", "Knot", "Event", "FunctionEntry", "FunctionResult", "Tunnel"].iter().any(|c| class.contains(c)) && !items(node.get("pins")).iter().any(|p| str_of(p, "type") == "exec")
}

/// Takes the wires of one pin of a collapsed node that lead outside through the entry or return node and the call.
/// `count` is the number of the graph's own nodes: those after it are the new ones.
fn cross_wires(all: &mut [Value], count: usize, inside: &HashSet<String>, at: At, (entry, result, call): (usize, usize, usize)) {
    let pin_here = pin_at(all, at).clone();
    let outside = |all: &[Value], id: &str| !inside.contains(id) && all[..count].iter().any(|n| str_of(n, "id") == id);
    let wires = links(&pin_here);
    let cross: Vec<String> = wires.iter().filter(|w| outside(all, split(w).0)).cloned().collect();
    if cross.is_empty() {
        return;
    }
    let (kind, dir, name) = (str_of(&pin_here, "type"), str_of(&pin_here, "dir"), str_of(&pin_here, "name"));
    let label = pin_here.get("label").and_then(Value::as_str).filter(|l| !l.is_empty());
    let exec = kind == "exec";
    let into = dir == "in";
    // Into the nodes: entry → pin inside, outside → call. Out of them: pin → return inside, call → outside.
    let side = if into { entry } else { result };
    let side_dir = if into { "out" } else { "in" };
    let unique = |all: &[Value], n: usize, want: &str, dir: &str| {
        let taken = |s: &str| items(all[n].get("pins")).iter().any(|p| str_of(p, "name") == s && str_of(p, "dir") == dir);
        let mut s = want.to_string();
        let mut i = 2;
        while taken(&s) {
            s = format!("{want}_{i}");
            i += 1;
        }
        s
    };
    let inner = if exec { if into { "then" } else { "execute" }.to_string() } else { unique(all, side, name, side_dir) };
    let outer = if exec { if into { "execute" } else { "then" }.to_string() } else { unique(all, call, name, dir) };
    let place = |all: &mut [Value], n: usize, wanted: &str, dir: &str, label: Option<&str>| {
        let pins = list(&mut all[n], "pins").expect("made with pins");
        let p = pins.iter().position(|p| str_of(p, "name") == wanted).unwrap_or_else(|| {
            pins.push(pin(wanted, dir, kind, label));
            pins.len() - 1
        });
        (n, p)
    };
    let side_pin = place(all, side, &inner, side_dir, label);
    let call_pin = place(all, call, &outer, dir, label.filter(|_| !exec));
    let here = key(str_of(&all[at.0], "id"), name);
    let call_wire = key(str_of(&all[call], "id"), &outer);
    for wire in &cross {
        let (node, other) = split(wire);
        if let Some(there) = other_end(&all[..count], node, other, dir) {
            let mut kept = links(pin_at(all, there));
            kept.retain(|x| *x != here);
            kept.push(call_wire.clone());
            set_links(pin_mut(all, there), kept);
        }
        let mut wires = links(pin_at(all, call_pin));
        wires.push(wire.clone());
        set_links(pin_mut(all, call_pin), wires);
    }
    let mut kept: Vec<String> = wires.into_iter().filter(|w| !cross.contains(w)).collect();
    kept.push(key(str_of(&all[side], "id"), &inner));
    // As the TypeScript: this list is not made unique.
    set(pin_mut(all, at), "links", Value::Arr(kept.into_iter().map(Value::Str).collect()));
    let mut side_wires = links(pin_at(all, side_pin));
    side_wires.push(here);
    set_links(pin_mut(all, side_pin), side_wires);
}

/// Applies operations to one graph of a Blueprint (the first when the name is not found), as `applyBpOps` does:
/// the changed copy and one result per operation; a failed one changes nothing. `parents` is an object of Blueprint
/// classes' parents.
pub fn apply_bp_ops(doc: &Value, graph: &str, ops: &[Value], parents: &Value) -> (Value, Vec<Value>) {
    let mut copy = crate::engines::js::normal(doc);
    let tab = graphs(&copy).iter().position(|g| str_of(g, "name") == graph).or_else(|| (!graphs(&copy).is_empty()).then_some(0));
    let answer = |kind: &str, outcome: Result<Option<String>, String>| {
        let mut members = vec![("op", text(kind)), ("ok", Value::Bool(outcome.is_ok()))];
        match outcome {
            Ok(Some(node)) => members.push(("node", text(node))),
            Ok(None) => {}
            Err(error) => members.push(("error", text(error))),
        }
        object(members)
    };
    let Some(tab) = tab else {
        let results = ops.iter().map(|op| answer(&string_or(op, "op", ""), Err("The Blueprint has no graphs".into()))).collect();
        return (copy, results);
    };
    let mut state = Ops { refs: HashMap::new(), counter: 0, tab, parents };
    let results = ops
        .iter()
        .map(|op| {
            let kind = string_or(op, "op", "");
            // Each operation works on its own copy, so a failed one changes nothing.
            let mut work = copy.clone();
            let outcome = state.apply(&mut work, op, &kind);
            if outcome.is_ok() {
                copy = work;
            }
            answer(&kind, outcome)
        })
        .collect();
    (copy, results)
}
