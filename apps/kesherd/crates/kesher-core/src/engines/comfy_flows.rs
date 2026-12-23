//! ComfyUI flows (K133), as `checkFlow` and `jsonFrom` of packages/core/src/comfy-edit.ts and `withCheckpoints` of
//! comfy-flows.ts have it: change them together. `tests/engine_speech.rs` replays what the TypeScript writes. The
//! ready-made graphs, their downloads and the chat model's edit loop are not ported.

use crate::json::Value;

fn member<'a>(v: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    v.and_then(|v| v.get(key))
}

fn members(v: Option<&Value>) -> &[(String, Value)] {
    match v {
        Some(Value::Obj(m)) => m,
        _ => &[],
    }
}

/// `includes` of a list: numbers by value, lists and objects never.
fn includes(choices: &[Value], v: &Value) -> bool {
    match v {
        Value::Arr(_) | Value::Obj(_) => false,
        Value::Num(_) => choices.iter().any(|c| c.as_f64().is_some() && c.as_f64() == v.as_f64()),
        _ => choices.contains(v),
    }
}

/// The problems of a flow against the nodes ComfyUI has (`/object_info`), empty when it fits.
pub fn check_flow(flow: &Value, nodes: &Value) -> Vec<String> {
    let Value::Obj(all) = flow else { return vec!["The answer is not a flow object (node id → { class_type, inputs }).".to_string()] };
    let mut problems = Vec::new();
    for (id, n) in all {
        let (Some(class), Some(Value::Obj(inputs))) = (n.get("class_type").and_then(Value::as_str), n.get("inputs")) else {
            problems.push(format!("Node {id} has no class_type and inputs."));
            continue;
        };
        let Some(info) = nodes.get(class) else {
            problems.push(format!("Node {id}: ComfyUI has no node \"{class}\"."));
            continue;
        };
        let (required, optional) = (member(info.get("input"), "required"), member(info.get("input"), "optional"));
        for (name, _) in members(required) {
            if !inputs.iter().any(|(k, _)| k == name) {
                problems.push(format!("Node {id} ({class}) is missing the input \"{name}\"."));
            }
        }
        for (name, v) in inputs {
            if let Value::Arr(link) = v {
                if let [Value::Str(from), Value::Num(_)] = link.as_slice() {
                    if !all.iter().any(|(k, _)| k == from) {
                        problems.push(format!("Node {id} input \"{name}\" links to node {from}, which is not in the flow."));
                    }
                }
                continue;
            }
            let spec = member(required, name).filter(|s| **s != Value::Null).or_else(|| member(optional, name));
            let Some(Value::Arr(spec)) = spec else { continue };
            let Some(Value::Arr(choices)) = spec.first() else { continue };
            if !includes(choices, v) {
                let shown = choices.iter().take(15).map(Value::write).collect::<Vec<_>>().join(", ");
                problems.push(format!("Node {id} input \"{name}\" is {}, but ComfyUI only has: {shown}.", v.write()));
            }
        }
    }
    problems
}

/// The JSON in a model's answer, which may have words, thinking or a code fence around it.
pub fn json_from(text: &str) -> Option<Value> {
    let mut clean = String::new();
    let mut rest = text;
    while let Some(open) = rest.find("<think>") {
        let Some(close) = rest[open..].find("</think>") else { break };
        clean.push_str(&rest[..open]);
        rest = &rest[open + close + 8..];
    }
    clean.push_str(rest);
    let fenced = clean.find("```").and_then(|open| {
        let body = &clean[open + 3..];
        let body = body.strip_prefix("json").unwrap_or(body).trim_start();
        body.find("```").map(|end| &body[..end])
    });
    let raw = match fenced {
        Some(raw) => raw,
        None => clean.get(clean.find('{')?..clean.rfind('}')? + 1)?,
    };
    Value::parse(raw)
}

/// Replaces `flow[node].inputs[input]`, when the node is there.
fn set_input(flow: &mut [(String, Value)], node: &str, input: &str, value: &str) {
    let Some((_, Value::Obj(n))) = flow.iter_mut().find(|(k, _)| k == node) else { return };
    let Some((_, Value::Obj(inputs))) = n.iter_mut().find(|(k, _)| k == "inputs") else { return };
    match inputs.iter_mut().find(|(k, _)| k == input) {
        Some(slot) => slot.1 = Value::text(value),
        None => inputs.push((input.to_string(), Value::text(value))),
    }
}

/// The flow with each model file written as ComfyUI lists it (it may be in a subfolder). `checkpoints` are
/// `(node, file)` among `available`; `names` are `(node, input, folder, file)` among what `in_folder` lists.
pub fn with_checkpoints(flow: &[(String, Value)], checkpoints: &[(&str, &str)], names: &[(&str, &str, &str, &str)], available: &[String], in_folder: &dyn Fn(&str) -> Vec<String>) -> Vec<(String, Value)> {
    let named = |list: &[String], file: &str| list.iter().find(|a| a.rsplit(['/', '\\']).next() == Some(file)).cloned();
    let mut out = flow.to_vec();
    for (node, file) in checkpoints {
        if let Some(found) = named(available, file) {
            set_input(&mut out, node, "ckpt_name", &found);
        }
    }
    for (node, input, folder, file) in names {
        if let Some(found) = named(&in_folder(folder), file) {
            set_input(&mut out, node, input, &found);
        }
    }
    out
}
