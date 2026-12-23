//! K131: the Hebrew voice is asked for as the TypeScript asks (tools/identity/fixtures/engine-voice.ts writes the
//! fixture). Paths are of the Unix layout.

mod golden;

use kesher_core::engines::hebrew_tts::*;
#[cfg(unix)]
use kesher_core::json::Value;

#[cfg(unix)]
fn strings(v: &Value) -> Vec<&str> {
    match v {
        Value::Arr(a) => a.iter().filter_map(Value::as_str).collect(),
        _ => Vec::new(),
    }
}

#[cfg(unix)]
fn index(i: usize) -> Value {
    Value::number(i as f64)
}

#[cfg(unix)]
fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    match function {
        "constants" => {
            let voices = KOKORO_VOICES.iter().map(|(id, name)| Value::Arr(vec![Value::number(f64::from(*id)), Value::text(*name)])).collect();
            Value::Arr(vec![Value::text(F5_REPO), Value::number(F5_ENGINE_GB), Value::number(F5_MODEL_GB), Value::Arr(voices)])
        }
        "classify" => {
            let Some(Value::Arr(list)) = i.get("found") else { panic!("found") };
            let found: Vec<(&str, &str)> = list.iter().map(|f| (f.get("path").and_then(Value::as_str).unwrap(), f.get("name").and_then(Value::as_str).unwrap())).collect();
            let m = classify_speech_models(&found);
            Value::Arr(vec![m.f5.map_or(Value::Null, index), Value::Arr(m.zonos.into_iter().map(index).collect()), Value::Arr(m.other_stt.into_iter().map(index).collect())])
        }
        "vocab" => vocab_beside(text("checkpoint").unwrap(), &strings(i.get("files").unwrap())).map_or(Value::Null, Value::text),
        "line" => parse_worker_line(text("line").unwrap()).unwrap_or(Value::Null),
        "speak" => {
            let speed = i.get("speed").and_then(Value::as_f64).unwrap();
            let (say, speed) = said(text("text").unwrap(), speed).expect("text");
            let voice = i.get("ref").and_then(|r| Some((r.get("wav")?.as_str()?, r.get("text")?.as_str()?)));
            let config = worker_config(text("model"), text("vocab")).write();
            let env = worker_env("/e").into_iter().map(|(k, v)| Value::Arr(vec![Value::text(k), Value::Str(v)])).collect();
            let started = Value::Arr(vec![Value::Str(python("/e", false)), Value::Arr(vec![Value::text("/e/worker.py"), Value::Str(config)]), Value::Arr(env)]);
            Value::Arr(vec![started, Value::Str(request_line("ID", &say, speed, "/e/say-ID.wav", voice))])
        }
        other => panic!("unknown function {other}"),
    }
}

#[cfg(unix)]
#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-voice") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn a_fake_worker_is_asked_and_its_answer_read() {
    let lines = "warming up\nLOADED cpu\nKESHER {\"id\":\"old\",\"ok\":true}\nKESHER {\"id\":\"a\",\"ok\":true}\nKESHER {\"id\":\"b\",\"ok\":false,\"error\":\"no voice\"}\n";
    let mut from = std::io::Cursor::new(lines);
    let (mut to, mut loaded, mut log) = (Vec::new(), false, Vec::new());
    let request = request_line("a", "hi", 1.0, "o.wav", None);
    assert_eq!(ask_worker(&mut to, &mut from, &request, "a", &mut loaded, &mut |l| log.push(l.to_string())), Ok(()));
    assert!(loaded);
    assert_eq!(to, request.as_bytes());
    assert_eq!(log, ["warming up", "LOADED cpu"]);
    assert_eq!(ask_worker(&mut to, &mut from, &request, "b", &mut loaded, &mut |_| ()), Err("no voice".to_string()));
    assert_eq!(ask_worker(&mut to, &mut from, &request, "c", &mut loaded, &mut |_| ()), Err("The Hebrew voice stopped.".to_string()));
}

#[test]
fn the_set_up_installs_the_build_of_the_card() {
    let steps = install_steps("/e", "uv", false, false, true, false);
    assert_eq!(steps.len(), 3);
    let venv = std::path::Path::new("/e").join("venv").to_string_lossy().into_owned();
    assert_eq!(steps[0].1, ["venv", "--python", "3.11", "--seed", venv.as_str()]);
    assert_eq!(steps[1].1[steps[1].1.len() - 2..], ["--index-url".to_string(), "https://download.pytorch.org/whl/cu128".to_string()]);
    assert_eq!(install_steps("/e", "uv", false, true, false, true)[0].1.len(), 6);
    assert_eq!((setup_gb(false, false, false), setup_gb(true, true, false), setup_gb(false, false, true)), (4.9, 0.0, 3.6));
    assert_eq!((kokoro_download_mb(true, true), kokoro_download_mb(true, false), kokoro_download_mb(false, true)), (0, 130, 160));
    assert!(WORKER.contains("F5TTS_v1_Base"));
}
