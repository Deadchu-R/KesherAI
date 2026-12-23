//! K21: the Rust reading and sorting of llama-server processes gives what packages/core's llama-procs.ts gives
//! (tools/identity/fixtures/engine-procs.ts writes the fixture).

mod golden;

use kesher_core::engines::supervise::{arg_of, classify_procs, own_program, parse_ps_procs, parse_win_procs, ClassifyContext};
use kesher_core::json::{Value, Wire};
use kesher_core::tasks::api::LlamaProc;

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let list = |k: &str| i.get(k).and_then(Vec::<String>::from_value).expect("strings");
    match function {
        "parseWinProcs" => parse_win_procs(text("out").expect("out")).to_value(),
        "parsePsProcs" => parse_ps_procs(text("out").expect("out")).to_value(),
        "argOf" => {
            let flags = list("flags");
            let flags: Vec<&str> = flags.iter().map(String::as_str).collect();
            arg_of(text("cmd").expect("cmd"), &flags).map_or(Value::Null, Value::Str)
        }
        "ownProgram" => Value::Bool(own_program(&list("dirs"), i.get("linux") == Some(&Value::Bool(true)), text("cmd"))),
        "classifyProcs" => {
            let procs = i.get("procs").and_then(Vec::<LlamaProc>::from_value).expect("procs");
            let Some(Value::Arr(pool)) = i.get("pool") else { panic!("pool") };
            let alive = i.get("alive").and_then(Vec::<f64>::from_value).expect("alive");
            let dirs = list("ours");
            let context = ClassifyContext {
                self_pid: i.get("selfPid").and_then(Value::as_f64).expect("selfPid"),
                pool_pids: pool.iter().map(|p| (p.get("pid").and_then(Value::as_f64).expect("pid") as u32, p.get("role").and_then(Value::as_str).expect("role").to_string())).collect(),
                alive: &|pid| alive.contains(&f64::from(pid)),
                role_of_model: &|file| (file == "code.gguf").then(|| "code".to_string()),
                ours: &|cmd| own_program(&dirs, true, cmd),
            };
            classify_procs(&procs, &context).to_value()
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_processes_are_read_and_sorted_as_the_typescript_does() {
    for (line, case) in golden::cases("engine-procs") {
        let function = case.get("fn").and_then(Value::as_str).expect("fn");
        let got = answer(function, case.get("in").expect("in"));
        assert_eq!(&got, case.get("out").expect("out"), "{line}");
    }
}
