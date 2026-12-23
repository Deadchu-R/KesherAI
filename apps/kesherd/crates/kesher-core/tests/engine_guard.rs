//! K128, K129: the guard's decisions and the heavy-job gate give what packages/core's gpu-guard.ts and heavy-gate.ts
//! give (tools/identity/fixtures/engine-guard.ts writes the fixture).

mod golden;

use std::collections::HashMap;

use kesher_core::engines::gpu_guard::*;
use kesher_core::engines::heavy::{HeavyGate, Label, Turn};
use kesher_core::json::{Value, Wire};

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn readings(cards: &[GpuReading]) -> Value {
    Value::Arr(
        cards
            .iter()
            .map(|c| {
                let mut members = vec![("index", c.index), ("temp", c.temp), ("util", c.util), ("memUsed", c.mem_used), ("memTotal", c.mem_total)].into_iter().map(|(k, v)| (k, Value::number(v))).collect::<Vec<_>>();
                members.insert(1, ("name", Value::text(&c.name)));
                members.extend(c.power.map(|p| ("power", Value::number(p))));
                members.extend(c.power_limit.map(|p| ("powerLimit", Value::number(p))));
                object(members)
            })
            .collect(),
    )
}

fn gate(script: &[String]) -> Value {
    let (mut gate, mut tickets, mut names) = (HeavyGate::default(), HashMap::new(), HashMap::new());
    let mut out = Vec::new();
    for step in script {
        let (verb, name) = step.split_once(' ').unwrap_or((step, ""));
        let mut log = Vec::new();
        match verb {
            "start" => match gate.enter(Label { en: name.into(), he: name.into() }, 0) {
                Turn::Refused(_) => log.push(format!("refused {name}")),
                turn => {
                    let (Turn::Run(t) | Turn::Wait(t)) = turn else { unreachable!() };
                    if turn == Turn::Run(t) {
                        log.push(format!("run {name}"));
                    }
                    tickets.insert(name.to_string(), t);
                    names.insert(t, name.to_string());
                }
            },
            "end" => {
                for (ticket, turn) in gate.release(tickets[name], 0) {
                    let word = if matches!(turn, Turn::Run(_)) { "run" } else { "refused" };
                    log.push(format!("{word} {}", names[&ticket]));
                }
            }
            "cancel" => {
                assert!(gate.cancel(tickets[name]));
                log.push(format!("cancelled {name}"));
            }
            other => gate.set_pressure((other == "low").then(|| Label { en: "low".into(), he: "low".into() })),
        }
        let running = gate.running().map_or(Value::Null, |(l, _)| Value::text(&l.en));
        let waiting = Value::Arr(gate.waiting().map(|l| Value::text(&l.en)).collect());
        out.push(Value::Arr(vec![running, waiting, Value::Bool(gate.low_memory().is_some()), log.to_value()]));
    }
    Value::Arr(out)
}

fn answer(function: &str, i: &Value) -> Value {
    let number = |k: &str| i.get(k).and_then(Value::as_f64);
    let n = |k: &str| number(k).unwrap_or(0.0);
    let out = || i.get("out").and_then(Value::as_str).expect("out");
    match function {
        "system" => {
            let r = SystemReading { ram_used: n("ramUsed"), ram_total: n("ramTotal"), cpu: n("cpu"), cpu_temp: number("cpuTemp") };
            let l = Limits { max_ram_percent: n("maxRamPercent"), max_cpu_percent: n("maxCpuPercent"), max_cpu_temp: n("maxCpuTemp"), resume_cpu_temp: number("resumeCpuTemp"), slow_cpu_temp: number("slowCpuTemp") };
            let words = |was| system_hold(&r, &l, was).map_or(Value::Null, |(en, he)| object(vec![("en", Value::Str(en)), ("he", Value::Str(he))]));
            let stages = [CpuStage::Ok, CpuStage::Slow, CpuStage::Hold].map(|was| {
                Value::text(match cpu_stage(&r, &l, was) {
                    CpuStage::Ok => "ok",
                    CpuStage::Slow => "slow",
                    CpuStage::Hold => "hold",
                })
            });
            Value::Arr(vec![words(false), words(true), Value::Arr(stages.to_vec())])
        }
        "parseSmi" => readings(&parse_smi(out())),
        "shouldCool" => {
            let cards = parse_smi(out());
            vec![should_cool(&cards, 83.0, 75.0, false), should_cool(&cards, 83.0, 50.0, true)].to_value()
        }
        "gate" => gate(&i.get("script").and_then(Vec::<String>::from_value).expect("script")),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_guard_and_the_gate_decide_as_the_typescript_does() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-guard") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
