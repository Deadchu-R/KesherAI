//! A model's settings and measurements (K62): the engine's switches, a model's own load settings, the fit check, the
//! speed test, the model test and calibration.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use super::calc;
use super::engine::load_model;
use super::host::*;
use crate::json::Value;

const ONLY: &str = "Only models in KesherAI's models folder or a folder you added";

/// The engine's switches: the request's member, its setter, the reading of its value and what it says when wrong.
type Switch = (&'static str, &'static str, fn(&Value) -> Option<Value>, &'static str);

fn whole(value: &Value, low: f64, high: f64) -> Option<Value> {
    let n = js_number(value);
    (n.fract() == 0.0 && n >= low && n <= high).then(|| num(n))
}

fn switch(value: &Value) -> Option<Value> {
    matches!(value, Value::Bool(_)).then(|| value.clone())
}

fn kv(value: &Value) -> Option<Value> {
    value.as_str().filter(|k| ["f16", "q8_0", "q4_0"].contains(k)).map(text)
}

const SWITCHES: [Switch; 8] = [
    ("parallel", "setParallel", |v| whole(v, 1.0, 8.0), "Chats at once: a number from 1 to 8."),
    ("mtpDraft", "setMtpDraft", |v| whole(v, 0.0, 16.0), "Guesses ahead: a number from 0 to 16."),
    ("lookup", "setLookup", switch, "Lookup decoding: on or off."),
    ("ramCache", "setRamCache", switch, "RAM prompt cache: on or off."),
    ("kindSlots", "setKindSlots", switch, "Slot per agent kind: on or off."),
    ("fitTargetMiB", "setFitTarget", |v| whole(v, 512.0, 16384.0), "Memory to leave free: 512 to 16384 MB."),
    ("kvType", "setKvType", kv, "Context memory: f16, q8_0 or q4_0."),
    ("kvAuto", "setKvAuto", switch, "Automatic context memory: true or false."),
];

/// `PUT /api/engines/llamacpp/settings`.
fn engine_settings(host: &dyn Host, call: &Call) -> Reply {
    let mut reload = false;
    let mut apply = |key: &str, setter: &str, value: Option<Value>| {
        reload |= at(&host.config(), &["engines", key]) != value.as_ref();
        host.set(&["engines", key], value.clone());
        host.setting(setter, value.unwrap_or(Value::Null));
    };
    for (key, setter, read, wrong) in SWITCHES {
        let Some(sent) = call.field(key) else { continue };
        // `null` is the default, except for the number of chats, which has none.
        let value = match sent {
            Value::Null if key != "parallel" => None,
            sent => match read(sent) {
                Some(value) => Some(value),
                None => return refuse(400, wrong),
            },
        };
        apply(key, setter, value);
    }
    if let Some(sent) = call.field("draftModel") {
        let value = Some(sent).filter(|v| **v != Value::Null);
        if value.is_some_and(|v| !v.as_str().is_some_and(|p| host.local_models().iter().any(|m| m == p))) {
            return refuse(400, "Draft model: one of the local models KesherAI lists, or none.");
        }
        apply("draftModel", "setDraftModel", value.cloned());
    }
    host.save();
    let status = host.status();
    if let Some(path) = str_at(&status, &["modelPath"]).filter(|p| reload && !p.is_empty() && truthy(status.get("running"))) {
        host.start(Job::Reload(path.to_string()));
    }
    let config = host.config();
    let setting = |key: &str, or: Value| at(&config, &["engines", key]).cloned().unwrap_or(or);
    let mut out = host.status();
    for (key, or) in [("mtpDraft", Value::Null), ("fitTargetMiB", num(2048.0)), ("kvType", text("q8_0")), ("kvAuto", Value::Bool(true)), ("draftModel", Value::Null)] {
        out = with(out, key, setting(key, or));
    }
    (200, out)
}

/// What a model's sampling line says, with the engine's own arguments counted as the user's.
fn sampling(host: &dyn Host, name: &str, saved: Option<&Value>) -> Value {
    let config = host.config();
    let extra: Vec<&str> = list(at(&config, &["engines", "llamaServerArgs"])).iter().chain(list(saved.and_then(|s| s.get("extra")))).filter_map(Value::as_str).collect();
    calc::sampling_summary(name, truthy(saved.and_then(|s| s.get("samplingOff"))), &extra)
}

fn read_settings(host: &dyn Host, call: &Call) -> Reply {
    let path = call.query("path").unwrap_or("");
    if !allowed(host, path) {
        return refuse(400, ONLY);
    }
    let name = base_name(path);
    let saved = at(&host.config(), &["engines", "modelSettings", name]).cloned();
    let summary = sampling(host, name, saved.as_ref());
    (200, obj(vec![("settings", saved.unwrap_or(Value::Obj(Vec::new()))), ("sampling", summary)]))
}

/// The settings a request sends, keeping only what it set.
fn clean_settings(raw: &Value) -> Value {
    let mut out = Vec::new();
    let number = |key: &str| raw.get(key).filter(|v| **v != Value::Null).map(|v| num(js_number(v)));
    if let Some(ctx) = number("ctx") {
        out.push(("ctx", ctx));
    }
    if let Some(kv) = raw.get("kv").filter(|v| truthy(Some(v))) {
        out.push(("kv", kv.clone()));
    }
    if let Some(moe) = number("cpuMoe") {
        out.push(("cpuMoe", moe));
    }
    if let Some(flash) = raw.get("flash").filter(|v| truthy(Some(v))) {
        out.push(("flash", flash.clone()));
    }
    let extra = list(raw.get("extra"));
    if !extra.is_empty() {
        out.push(("extra", Value::Arr(extra.iter().map(|v| text(v.as_str().map_or_else(|| v.write(), str::to_string))).collect())));
    }
    if raw.get("samplingOff") == Some(&Value::Bool(true)) {
        out.push(("samplingOff", Value::Bool(true)));
    }
    obj(out)
}

fn save_settings(host: &dyn Host, call: &Call) -> Reply {
    let path = call.string("path");
    if !allowed(host, path) {
        return refuse(400, ONLY);
    }
    let settings = clean_settings(call.field("settings").unwrap_or(&Value::Null));
    if let Some(wrong) = calc::check_load_settings(&settings, &host.catalog()) {
        return refuse(400, &wrong);
    }
    let name = base_name(path);
    let empty = matches!(&settings, Value::Obj(m) if m.is_empty());
    host.set(&["engines", "modelSettings", name], (!empty).then(|| settings.clone()));
    host.save();
    let status = host.status();
    let reloading = truthy(call.field("reload")) && truthy(status.get("running")) && str_at(&status, &["modelPath"]) == Some(path);
    if reloading {
        host.start(Job::Reload(path.to_string()));
    }
    let summary = sampling(host, name, Some(&settings));
    (200, obj(vec![("settings", settings), ("reloading", Value::Bool(reloading)), ("sampling", summary)]))
}

/// A GGUF file in an allowed folder, or the refusal in these words.
fn model<'a>(host: &dyn Host, call: &'a Call, verb: &str, kind: &str) -> Result<&'a str, Reply> {
    let path = call.string("modelPath");
    if !allowed(host, path) {
        return Err(refuse(400, &format!("{ONLY} can be {verb}")));
    }
    if !is_gguf(host, path) {
        return Err(refuse(400, &format!("{kind} on GGUF files")));
    }
    Ok(path)
}

/// Loads the model for a measurement when another one runs.
fn loaded(host: &dyn Host, path: &str) -> Result<(), String> {
    let status = host.status();
    if str_at(&status, &["modelPath"]) != Some(path) || !truthy(status.get("running")) {
        load_model(host, path, None, "benchmark")?;
    }
    Ok(())
}

fn speed_test(host: &dyn Host, path: &str) -> Result<Value, String> {
    loaded(host, path)?;
    let (base, key) = host.endpoint();
    let body = obj(vec![("prompt", text("Write a short story about a lighthouse keeper, in plain English.")), ("n_predict", num(200.0)), ("temperature", num(0.7)), ("cache_prompt", Value::Bool(false))]);
    let root = base.strip_suffix("/v1").unwrap_or(&base);
    let (status, answer) = host.post_json(&format!("{root}/completion"), &key, &body, 300_000)?;
    if !(200..300).contains(&status) {
        return Err(format!("The engine answered {status}"));
    }
    let timing = |key: &str| num_at(&answer, &["timings", key]).unwrap_or(0.0);
    let (n, ms) = (timing("predicted_n"), timing("predicted_ms"));
    if n == 0.0 || ms == 0.0 {
        return Err("The engine did not report its speed.".into());
    }
    host.record_speed(base_name(path), n, ms);
    // Then the fixed questions, at temperature 0 with thinking off.
    let catalog = host.catalog();
    let questions = list(catalog.get("benchSet"));
    let mut right = 0;
    for q in questions {
        let message = |role: &str, content: &str| obj(vec![("role", text(role)), ("content", text(content))]);
        let body = obj(vec![
            ("messages", Value::Arr(vec![message("system", str_at(&catalog, &["benchSystem"]).unwrap_or("")), message("user", str_at(q, &["q"]).unwrap_or(""))])),
            ("temperature", num(0.0)),
            ("max_tokens", num(96.0)),
            ("cache_prompt", Value::Bool(false)),
            ("chat_template_kwargs", obj(vec![("enable_thinking", Value::Bool(false))])),
        ]);
        let said = match host.post_json(&format!("{base}/chat/completions"), &key, &body, 120_000) {
            Ok((200..=299, v)) => list(v.get("choices")).first().and_then(|c| str_at(c, &["message", "content"])).unwrap_or("").to_string(),
            _ => String::new(),
        };
        if calc::bench_right(&said, str_at(q, &["a"]).unwrap_or("")) {
            right += 1;
        }
    }
    Ok(obj(vec![
        ("tps", num(round1(n / (ms / 1000.0)))),
        ("promptTps", num(round(timing("prompt_per_second")))),
        ("tokens", num(n)),
        ("right", num(f64::from(right))),
        ("of", num(questions.len() as f64)),
    ]))
}

fn benchmark(host: &dyn Host, call: &Call) -> Reply {
    let path = match model(host, call, "measured", "Speed tests run") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    if busy(&host.status()) {
        return refuse(409, BUSY);
    }
    match speed_test(host, path) {
        Ok(result) => (200, result),
        Err(e) => refuse(500, &e),
    }
}

fn start_harness(host: &dyn Host, call: &Call) -> Reply {
    let path = match model(host, call, "tested", "The test runs") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    if busy(&host.status()) {
        return refuse(409, BUSY);
    }
    let name = base_name(path);
    if !host.harness_start(name, path) {
        return refuse(409, "Another model test is running. Wait for it to finish.");
    }
    (202, host.harness_state(name))
}

fn fit(host: &dyn Host, state: &State, call: &Call) -> Reply {
    let path = match model(host, call, "checked", "The memory check runs") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    let now = host.now_ms();
    if let Some((_, plan)) = state.fits.lock().expect("the fit plans").get(path).filter(|(at, _)| now.saturating_sub(*at) < 60_000) {
        return (200, plan.clone());
    }
    let mut plan = match host.fit_preview(path) {
        Ok(plan) => plan,
        Err(e) => return refuse(500, &e),
    };
    let (free, total) = host.memory();
    let status = host.status();
    let loaded = if truthy(status.get("running")) { text(base_name(str_at(&status, &["modelPath"]).unwrap_or(""))) } else { Value::Null };
    plan = with(plan, "ramFreeMiB", num(round(free / (1024.0 * 1024.0))));
    plan = with(plan, "ramTotalMiB", num(round(total / (1024.0 * 1024.0))));
    plan = with(plan, "loadedNow", loaded);
    plan = with(plan, "marginMiB", at(&host.config(), &["engines", "fitTargetMiB"]).cloned().unwrap_or_else(|| num(2048.0)));
    state.fits.lock().expect("the fit plans").insert(path.to_string(), (now, plan.clone()));
    (200, plan)
}

fn calibration_view(state: &State) -> Value {
    let calibration = state.calibration.lock().expect("the calibration");
    let Some(c) = calibration.as_ref() else { return Value::Null };
    let mut out = vec![("model", text(c.model.clone())), ("status", text(c.status)), ("step", num(c.step as f64)), ("steps", num(2.0)), ("rows", Value::Arr(c.rows.clone()))];
    if let Some(advice) = &c.advice {
        out.push(("advice", advice.clone()));
    }
    if let Some(error) = &c.error {
        out.push(("error", text(error.clone())));
    }
    out.push(("startedAt", text(c.started_at.clone())));
    obj(out)
}

fn calibrations(host: &dyn Host, state: &State) -> Value {
    let config = host.config();
    let setting = |key: &str, or: Value| at(&config, &["engines", key]).cloned().unwrap_or(or);
    obj(vec![("run", calibration_view(state)), ("kvType", setting("kvType", text("q8_0"))), ("saved", setting("calibrations", Value::Obj(Vec::new())))])
}

fn start_calibration(host: &dyn Host, state: &State, call: &Call) -> Reply {
    let path = match model(host, call, "calibrated", "Calibration runs") {
        Ok(path) => path,
        Err(refusal) => return refusal,
    };
    let status = host.status();
    {
        let mut calibration = state.calibration.lock().expect("the calibration");
        if calibration.as_ref().is_some_and(|c| c.status == "running") {
            return refuse(409, "A calibration is already running.");
        }
        if busy(&status) || host.chats_running() {
            return refuse(409, "A chat or self-work is answering now. Calibrate when it is quiet (it needs the whole graphics card for about 5 minutes).");
        }
        *calibration = Some(Calibration {
            model: base_name(path).to_string(),
            status: "running",
            step: 0,
            rows: Vec::new(),
            advice: None,
            error: None,
            started_at: host.now_iso(),
            stop: Arc::new(AtomicBool::new(false)),
        });
    }
    let before = str_at(&status, &["modelPath"]).filter(|_| truthy(status.get("running"))).map(str::to_string);
    let view = calibration_view(state);
    host.start(Job::Calibrate { path: path.to_string(), before });
    (200, obj(vec![("run", view)]))
}

/// The run itself: the chat model aside, llama-bench at 8 and 16 bits, the advice saved, the model back.
pub(super) fn calibrate(host: &dyn Host, state: &State, path: &str, before: Option<&str>) {
    let Some(stop) = state.calibration.lock().expect("the calibration").as_ref().map(|c| c.stop.clone()) else { return };
    let edit = |change: &dyn Fn(&mut Calibration)| {
        if let Some(c) = state.calibration.lock().expect("the calibration").as_mut() {
            change(c);
        }
    };
    let measure = || -> Result<(), String> {
        host.stop();
        let mut gpu = String::new();
        for kv in ["q8_0", "f16"] {
            host.touch_guard();
            // 48K deep may not fit with 16-bit context on a smaller card: then the shallower depths only.
            let out = match host.bench(path, kv, &[0, 16384, 49152], &stop) {
                Ok(out) => out,
                Err((e, lost)) if lost || stop.load(Ordering::SeqCst) => return Err(e),
                Err(_) => host.bench(path, kv, &[0, 16384], &stop).map_err(|e| e.0)?,
            };
            if gpu.is_empty() {
                gpu = calc::gpu_info(&out);
            }
            let rows = calc::parse_bench(&out);
            edit(&|c| {
                c.rows.extend(rows.iter().cloned());
                c.step += 1;
            });
        }
        let (model, rows) = state.calibration.lock().expect("the calibration").as_ref().map(|c| (c.model.clone(), c.rows.clone())).unwrap_or_default();
        let advice = calc::advise(&rows);
        edit(&|c| {
            c.advice = Some(advice.clone());
            c.status = "done";
        });
        let saved = obj(vec![("at", text(host.now_iso())), ("gpu", text(gpu)), ("rows", Value::Arr(rows)), ("kv", advice.get("kv").cloned().unwrap_or(Value::Null))]);
        host.set(&["engines", "calibrations", &model], Some(saved));
        host.save();
        Ok(())
    };
    if let Err(e) = measure() {
        edit(&|c| {
            c.status = if stop.load(Ordering::SeqCst) { "stopped" } else { "failed" };
            c.error = Some(e.clone());
        });
    }
    if let Some(before) = before {
        if let Err(e) = load_model(host, before, None, "calibration") {
            host.fail(&e);
        }
    }
}

pub(super) fn answer(host: &dyn Host, state: &State, call: &Call) -> Option<Reply> {
    Some(match (call.method.as_str(), call.path.as_str()) {
        ("PUT", "/api/engines/llamacpp/settings") => engine_settings(host, call),
        ("GET", "/api/models/load-settings") => read_settings(host, call),
        ("PUT", "/api/models/load-settings") => save_settings(host, call),
        ("POST", "/api/models/fit") => fit(host, state, call),
        ("POST", "/api/models/benchmark") => benchmark(host, call),
        ("POST", "/api/models/harness") => start_harness(host, call),
        ("GET", "/api/models/harness") => {
            let path = call.query("path").unwrap_or("");
            if !allowed(host, path) {
                return Some(refuse(400, &format!("{ONLY} can be tested")));
            }
            (200, host.harness_state(base_name(path)))
        }
        ("GET", "/api/models/calibrate") => (200, calibrations(host, state)),
        ("POST", "/api/models/calibrate") => start_calibration(host, state, call),
        ("POST", "/api/models/calibrate/stop") => {
            if let Some(c) = state.calibration.lock().expect("the calibration").as_ref() {
                c.stop.store(true, Ordering::SeqCst);
            }
            (200, obj(vec![("run", calibration_view(state))]))
        }
        _ => return None,
    })
}
