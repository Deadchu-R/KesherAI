//! ComfyUI flows (K133), as packages/core/src/comfy-edit.ts and comfy-flows.ts have them: change them together.
//! `tests/engine_speech.rs` replays what the TypeScript writes. The ready-made graphs are `ready_flows.json`, written
//! from `readyFlows()` by the same generator. [`object_info`] asks the running ComfyUI for its nodes; the downloads are not ported.

use std::time::Duration;

use crate::net::loopback::{Limits, Loopback};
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

/// The members in the order JavaScript walks an object: array-index keys ascending, then the others as written.
fn js_order(members: &[(String, Value)]) -> Vec<&(String, Value)> {
    let index = |k: &str| k.parse::<u32>().ok().filter(|n| *n != u32::MAX && n.to_string() == k);
    let mut out: Vec<&(String, Value)> = members.iter().collect();
    out.sort_by_key(|(k, _)| index(k).map_or((1, 0), |n| (0, n)));
    out
}

/// The problems of a flow against the nodes ComfyUI has (`/object_info`), empty when it fits.
pub fn check_flow(flow: &Value, nodes: &Value) -> Vec<String> {
    let Value::Obj(all) = flow else { return vec!["The answer is not a flow object (node id → { class_type, inputs }).".to_string()] };
    let mut problems = Vec::new();
    for (id, n) in js_order(all) {
        let (Some(class), Some(Value::Obj(inputs))) = (n.get("class_type").and_then(Value::as_str), n.get("inputs")) else {
            problems.push(format!("Node {id} has no class_type and inputs."));
            continue;
        };
        let Some(info) = nodes.get(class) else {
            problems.push(format!("Node {id}: ComfyUI has no node \"{class}\"."));
            continue;
        };
        let (required, optional) = (member(info.get("input"), "required"), member(info.get("input"), "optional"));
        for (name, _) in js_order(members(required)) {
            if !inputs.iter().any(|(k, _)| k == name) {
                problems.push(format!("Node {id} ({class}) is missing the input \"{name}\"."));
            }
        }
        for (name, v) in js_order(inputs) {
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

/// Nodes worth offering a small model when it needs to add one.
const COMMON: &str = "LoraLoader LoraLoaderModelOnly CheckpointLoaderSimple CLIPTextEncode KSampler KSamplerAdvanced EmptyLatentImage VAEDecode VAEEncode LoadImage SaveImage PreviewImage ImageScale ImageScaleBy LatentUpscale LatentUpscaleBy UpscaleModelLoader ImageUpscaleWithModel ControlNetLoader ControlNetApplyAdvanced CLIPSetLastLayer VAELoader UNETLoader CLIPLoader DualCLIPLoader ModelSamplingSD3 FluxGuidance EmptySD3LatentImage EmptyHunyuanLatentVideo SaveAnimatedWEBP ImageInvert ImageBlur ImageSharpen SetLatentNoiseMask InpaintModelConditioning";

/// JavaScript's `String(x)` of a parsed JSON value.
fn js_string(v: &Value) -> String {
    match v {
        Value::Str(s) => s.clone(),
        Value::Obj(_) => "[object Object]".to_string(),
        Value::Arr(a) => a.iter().map(|x| if *x == Value::Null { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","),
        other => other.write(),
    }
}

/// The input names and choices of a node, shortened for a prompt.
fn describe(name: &str, info: &Value) -> String {
    let part = |o: Option<&Value>| {
        js_order(members(o))
            .iter()
            .map(|(k, v)| {
                // An empty list is `undefined` in the TypeScript.
                let spec = match v {
                    Value::Arr(a) => a.first(),
                    other => Some(other),
                };
                match spec {
                    Some(Value::Arr(choices)) => {
                        let shown = choices.iter().take(12).map(Value::write).collect::<Vec<_>>().join(", ");
                        format!("{k}: one of [{shown}{}]", if choices.len() > 12 { ", …" } else { "" })
                    }
                    Some(other) => format!("{k}: {}", js_string(other)),
                    None => format!("{k}: undefined"),
                }
            })
            .collect::<Vec<_>>()
            .join("; ")
    };
    let input = info.get("input");
    let optional = match member(input, "optional") {
        Some(o) if *o != Value::Null => format!(" | optional: {}", part(Some(o))),
        _ => String::new(),
    };
    let out = info.get("output").and_then(|o| match o {
        Value::Arr(a) => Some(a.iter().map(js_string).collect::<Vec<_>>().join(", ")),
        _ => None,
    });
    format!("{name} (in: {}{optional}) → out: [{}]", part(member(input, "required")), out.unwrap_or_default())
}

/// The value as `JSON.stringify` writes it after JavaScript parsed it: object keys in JavaScript's order.
fn normalized(v: &Value) -> Value {
    match v {
        Value::Arr(a) => Value::Arr(a.iter().map(normalized).collect()),
        Value::Obj(m) => Value::Obj(js_order(m).into_iter().map(|(k, v)| (k.clone(), normalized(v))).collect()),
        other => other.clone(),
    }
}

/// One message to the chat model: its role and text.
pub type Message = (&'static str, String);

/// The first messages of a change in words.
pub fn edit_messages(flow: &Value, request: &str, nodes: &Value) -> Vec<Message> {
    let mut used: Vec<&str> = Vec::new();
    for (_, n) in js_order(members(Some(flow))) {
        if let Some(class) = n.get("class_type").and_then(Value::as_str) {
            if !used.contains(&class) {
                used.push(class);
            }
        }
    }
    let list = |names: &mut dyn Iterator<Item = &str>| names.filter_map(|n| nodes.get(n).map(|info| describe(n, info))).collect::<Vec<_>>().join("\n");
    let here = list(&mut used.iter().copied());
    let extra = list(&mut COMMON.split(' ').filter(|n| !used.contains(n)));
    let system = format!(
        "You edit ComfyUI flows. A flow is JSON in ComfyUI's API format: {{ \"<node id>\": {{ \"class_type\": \"<node>\", \"inputs\": {{ \"<name>\": <value or [\"<other node id>\", <output index>]> }} }} }}.\n\
Change the flow the way the user asks, keep everything else as it is, and answer with ONE JSON object: {{ \"note\": \"<one short sentence, in the user's language, saying what you changed>\", \"flow\": <the whole changed flow> }}.\n\
Use only nodes and choices listed below. New nodes get new string ids (numbers not used yet). Prompts inside CLIPTextEncode are written in English.\n\n\
Nodes in this flow:\n{here}\n\nOther nodes you may add:\n{extra}"
    );
    vec![("system", system), ("user", format!("The flow:\n{}\n\nWhat to change: {request}", normalized(flow).write()))]
}

/// Changes a flow as the user asked: asks the chat model, checks its answer and asks once more with the mistakes.
/// Answers the changed flow and the model's note; the error is `None` when the answer still does not fit, else the
/// model's own failure.
pub fn edit_flow<E>(flow: &Value, request: &str, nodes: &Value, ask: &mut dyn FnMut(&[Message]) -> Result<String, E>) -> Result<(Value, String), Option<E>> {
    let mut messages = edit_messages(flow, request, nodes);
    for _ in 0..2 {
        let answer = ask(&messages).map_err(Some)?;
        let problems = match json_from(&answer) {
            Some(parsed) if parsed != Value::Null => {
                let changed = parsed.get("flow");
                let problems = check_flow(changed.unwrap_or(&Value::Null), nodes);
                if let (true, Some(changed)) = (problems.is_empty(), changed) {
                    let note = parsed.get("note").and_then(Value::as_str).unwrap_or_default();
                    return Ok((changed.clone(), note.to_string()));
                }
                problems
            }
            _ => vec!["The answer was not valid JSON.".to_string()],
        };
        let listed = problems.iter().take(12).cloned().collect::<Vec<_>>().join("\n- ");
        messages.push(("assistant", answer));
        messages.push(("user", format!("That flow does not work in ComfyUI:\n- {listed}\nFix it and answer again with the JSON object only.")));
    }
    Err(None)
}

/// The ready-made flows as written from `readyFlows()`, with every seed 0.
const READY: &str = include_str!("ready_flows.json");

fn seeded(v: &mut Value, seed: &mut dyn FnMut() -> u64) {
    match v {
        Value::Arr(a) => a.iter_mut().for_each(|x| seeded(x, seed)),
        Value::Obj(m) => {
            for (key, x) in m {
                if key == "seed" && matches!(x, Value::Num(_)) {
                    *x = Value::Num(seed().to_string());
                } else {
                    seeded(x, seed);
                }
            }
        }
        _ => {}
    }
}

/// The ready-made flows; `seed` gives each sampler its seed (the app draws one below 2^48).
pub fn ready_flows(seed: &mut dyn FnMut() -> u64) -> Vec<Value> {
    let Some(Value::Arr(mut flows)) = Value::parse(READY.trim_end()) else { return Vec::new() };
    flows.iter_mut().for_each(|f| seeded(f, seed));
    flows
}

/// Whether a flow's files are there, whether any is downloading, and how many GB are missing. `have` and
/// `loading` get a file's `rel` path under the models folder.
pub fn flow_state(flow: &Value, have: &dyn Fn(&str) -> bool, loading: &dyn Fn(&str) -> bool) -> (bool, bool, f64) {
    let Some(Value::Arr(files)) = flow.get("files") else { return (true, false, 0.0) };
    let missing: Vec<&Value> = files.iter().filter(|f| !f.get("rel").and_then(Value::as_str).is_some_and(have)).collect();
    let downloading = missing.iter().any(|f| f.get("rel").and_then(Value::as_str).is_some_and(loading));
    let gb: f64 = missing.iter().filter_map(|f| f.get("gb").and_then(Value::as_f64)).sum();
    (missing.is_empty(), downloading, (gb * 10.0 + 0.5).floor() / 10.0)
}

/// What the running ComfyUI says about its nodes (`GET /object_info`), for [`check_flow`] and [`edit_flow`]. Only a
/// loopback address is asked.
pub fn object_info(base: &str) -> Result<Value, String> {
    let limits = Limits { timeout: Duration::from_secs(15), max: 64 * 1024 * 1024 };
    let answer = Loopback::parse(base)?.request("GET", "/object_info", &[], &[], limits)?;
    Value::parse(&String::from_utf8_lossy(&answer.body)).ok_or_else(|| "ComfyUI's node list is not JSON.".to_string())
}
