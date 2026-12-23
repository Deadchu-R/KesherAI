//! K131, K133: whisper's output and ComfyUI's flows are read as the TypeScript reads them
//! (tools/identity/fixtures/engine-speech.ts writes the fixture).

mod golden;

use kesher_core::engines::comfy_flows::*;
use kesher_core::engines::speech::*;
use kesher_core::json::{Value, Wire};

fn parts(list: &[Part]) -> Value {
    Value::Arr(list.iter().map(|p| Value::Obj(vec![("start".into(), Value::number(p.start)), ("end".into(), Value::number(p.end)), ("text".into(), Value::text(&p.text))])).collect())
}

fn answer(function: &str, i: &Value) -> Value {
    let text = || i.get("text").and_then(Value::as_str).expect("text");
    match function {
        "asset" => {
            let names = i.get("names").and_then(Vec::<String>::from_value).expect("names");
            let names: Vec<&str> = names.iter().map(String::as_str).collect();
            pick_whisper_asset(&names, i.get("nvidia") == Some(&Value::Bool(true))).map_or(Value::Null, Value::text)
        }
        "transcript" => {
            let t = text();
            let words = parse_words(t);
            let attached = Value::Arr(attach_words(&speech_parts(t), &words).iter().map(|(p, w)| Value::Arr(vec![Value::text(&p.text), Value::Arr(w.iter().map(|w| Value::text(&w.text)).collect())])).collect());
            let language = detected_language(t).map_or(Value::Null, Value::Str);
            Value::Arr(vec![Value::Str(clean_transcript(t)), Value::Str(timed_transcript(t)), parts(&speech_parts(t)), parts(&words), attached, language])
        }
        "wav" => {
            let samples: Vec<f32> = i.get("samples").and_then(Vec::<f64>::from_value).expect("samples").iter().map(|x| *x as f32).collect();
            Value::Arr(wav_from(&samples, 16000).iter().map(|b| Value::number(f64::from(*b))).collect())
        }
        "checkFlow" => check_flow(i.get("flow").expect("flow"), i.get("nodes").expect("nodes")).to_value(),
        "jsonFrom" => json_from(text()).unwrap_or(Value::Null),
        "withCheckpoints" => {
            let Some(Value::Obj(flow)) = i.get("flow") else { panic!("flow") };
            let available = i.get("available").and_then(Vec::<String>::from_value).expect("available");
            let names = [("2", "vae_name", "vae", "v.pt"), ("1", "x", "none", "v.pt")];
            let listed = |folder: &str| if folder == "vae" { vec!["deep/v.pt".to_string()] } else { vec![] };
            Value::Obj(with_checkpoints(flow, &[("1", "m.safetensors"), ("7", "m.safetensors")], &names, &available, &listed))
        }
        "editFlow" => {
            let mut answers = i.get("answers").and_then(Vec::<String>::from_value).expect("answers").into_iter();
            let mut sent = Vec::new();
            let result = edit_flow::<()>(i.get("flow").expect("flow"), "bigger", i.get("nodes").expect("nodes"), &mut |m| {
                sent.push(Value::Arr(m.iter().map(|(role, text)| Value::Arr(vec![Value::text(*role), Value::text(text)])).collect()));
                answers.next().ok_or(())
            });
            Value::Arr(vec![Value::Arr(sent), result.map_or(Value::Null, |(flow, note)| Value::Arr(vec![flow, Value::Str(note)]))])
        }
        "flowState" => {
            let id = i.get("id").expect("id");
            let flow = ready_flows(&mut || 7).into_iter().find(|f| f.get("id") == Some(id)).expect("flow");
            let (ready, downloading, gb) = flow_state(&flow, &|_| false, &|_| false);
            Value::Arr(vec![Value::Bool(ready), Value::Bool(downloading), Value::number(gb)])
        }
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("engine-speech") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{line}\n  rust: {}", got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
    assert_eq!(whisper_args("m", "f", "HE!", false, &[], 16), ["-m", "m", "-f", "f", "-l", "auto", "-nt", "-np", "-t", "8"]);
}
