//! K124, K125: llama-server's arguments and log lines are made and read as packages/core's llamacpp.ts does
//! (tools/identity/fixtures/engine-llama.ts writes the fixture).

mod golden;

use kesher_core::engines::llama_args::*;
use kesher_core::engines::llama_status::*;
use kesher_core::json::{Value, Wire};

fn number(x: Option<f64>) -> Value {
    x.map_or(Value::Null, Value::number)
}

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let num = |k: &str| i.get(k).and_then(Value::as_f64);
    let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
    let switch = |k: &str| i.get(k).map(|v| v == &Value::Bool(true));
    let args = || i.get("args").and_then(Vec::<String>::from_value).expect("args");
    match function {
        "args" => {
            let a = args();
            let (temp, strict) = spec_hints(&a);
            Value::Arr(vec![number(slot_from_args(&a).map(|n| n as f64)), Value::number(slots_in(&a) as f64), fit_args(&a).to_value(), number(temp), Value::Bool(strict)])
        }
        "build" => {
            let (a, v) = (args(), text("version"));
            let build = v.and_then(|v| v.get(1..)).and_then(|d| d.parse().ok()).unwrap_or(0);
            Value::Arr(vec![gpu_args(&a, v).to_value(), hybrid_args(text("model").unwrap(), &a, v).to_value(), kind_slot_args(&a, build, true).to_value(), Value::Bool(fits(v))])
        }
        "server" => server_args(&args(), true, num("parallel").unwrap() as u64, flag("fits"), 2048, "q8_0").to_value(),
        "sampling" => sampling_args(text("model").unwrap(), &args()).to_value(),
        "speed" => {
            let o = Speed {
                lookup: switch("lookup"),
                vision: flag("vision"),
                ram_cache: switch("ramCache"),
                ram_gib: num("ramGiB").unwrap(),
                kind_slots: flag("kindSlots"),
                draft_model: text("draftModel"),
                temp: num("temp"),
                strict_json: flag("strictJson"),
            };
            let (add, features) = speed_args(&args(), text("version"), &o);
            Value::Arr(vec![add.to_value(), features.to_value()])
        }
        "log" => {
            let line = text("line").unwrap();
            let slot = slot_from_log(line).map_or(Value::Null, |(t, own)| Value::Arr(vec![Value::number(t as f64), Value::Bool(own)]));
            Value::Arr(vec![slot, number(prompt_speed(line))])
        }
        "modelArgs" => {
            let list = |k: &str| i.get(k).and_then(Vec::<String>::from_value).expect("list");
            with_model_args(&list("engine"), &list("model")).to_value()
        }
        "timeout" => Value::number(load_timeout_ms(num("bytes").unwrap() as u64) as f64),
        "kvAuto" => {
            let user_args = i.get("userArgs").and_then(Vec::<String>::from_value).expect("userArgs");
            let o = KvAuto { user_args: &user_args, kv_type: None, kv_auto: None, budget_gb: num("budgetGb").unwrap(), weights_gb: num("weightsGb").unwrap(), parallel: num("parallel").unwrap() as u64, fits: flag("fits") };
            kv_auto_choice(&o).map_or(Value::Null, |(extra, why)| Value::Arr(vec![extra.to_value(), Value::Str(why)]))
        }
        "load" => {
            let kind = text("kind").unwrap();
            match load_allowed(kind, flag("byUser"), num("hour").unwrap() as u32, true, flag("gameRunning")) {
                Ok(()) => Value::Null,
                Err(why) => Value::Str(refusal_text("m.gguf", kind, why)),
            }
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-llama") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn the_log_is_read_as_it_arrives() {
    let mut log = ServerLog::default();
    log.push(false, "n_ctx_seq = 4096\r\nnew slot n_ctx_slot = 49");
    assert_eq!((log.slot_tokens, log.has_slot_line(), log.lines.len()), (Some(4096), false, 1));
    log.push(true, "error: invalid argument: --cache-ram\n");
    log.push(false, "152\nprompt processing done, 12.34 tokens per second\n\n");
    assert_eq!((log.slot_tokens, log.has_slot_line(), log.prompt_tps), (Some(49152), true, Some(12.3)));
    assert!(log.speed_refused());
    assert_eq!(log.not_ready_error(300_000), "llama-server did not become ready in 5 minutes; it last said: new slot n_ctx_slot = 49152 | prompt processing done, 12.34 tokens per second");
    assert!(log.stopped_error(1).starts_with("llama-server stopped (code 1): n_ctx_seq = 4096 | error"));
    for n in 0..LOG_LINES {
        log.push(false, &format!("{n}\n"));
    }
    assert_eq!((log.lines.len(), log.lines[0].as_str()), (LOG_LINES, "0"));
    assert_eq!(ended_line(Some(0), None, Some("x")), "KesherAI: llama-server ended (exit code 0).");
    assert_eq!(ended_line(None, Some("SIGTERM"), Some("unused")), "KesherAI: llama-server ended (stopped: unused).");
}
