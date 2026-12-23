//! The ComfyUI jobs against comfy-jobs.ts and comfy-manager.ts (K134): the same calls and the same answers.

mod golden;

use std::path::{Path, PathBuf};

use kesher_core::engines::comfy_jobs::*;
use kesher_core::json::Value;
use kesher_core::providers::api::FakeTransport;

fn fake(input: &Value) -> FakeTransport {
    let mut transport = FakeTransport::default();
    let Some(Value::Arr(answers)) = input.get("answers") else { return transport };
    for a in answers {
        // A null answer is a server that is gone: status 0 is not a success.
        let status = a.get("status").and_then(Value::as_f64).unwrap_or(0.0) as u16;
        let body = a.get("body").map_or_else(|| "nope".to_string(), Value::write);
        transport.answers.push_back((status, vec![body.into_bytes()]));
    }
    transport
}

fn sent(transport: &FakeTransport) -> Value {
    let row = |r: &kesher_core::providers::api::HttpRequest| {
        Value::Arr(vec![Value::text(r.method), Value::text(&r.url), Value::text(String::from_utf8_lossy(&r.body))])
    };
    Value::Arr(transport.sent.iter().map(row).collect())
}

#[test]
fn matches_typescript() {
    for (line, case) in golden::cases("engine-comfy-jobs") {
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |k: &str| input.get(k).and_then(Value::as_str);
        let flag = |k: &str| input.get(k) == Some(&Value::Bool(true));
        let base = (!flag("down")).then_some("http://127.0.0.1:8188");
        let mut transport = fake(input);
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "kind" => {
                let Some(Value::Arr(files)) = input.get("files") else { panic!("files") };
                Value::text(job_kind_of(&files.iter().filter_map(Value::as_str).collect::<Vec<_>>()))
            }
            "title" => Value::text(job_title_of(input.get("graph"))),
            "torch" => Value::Arr(torch_index(flag("nvidia"), flag("amd"), Platform::Linux).into_iter().map(Value::text).collect()),
            name => {
                let result = match name {
                    "read" => read_comfy_jobs(base, &mut transport).map_or(Value::Null, Value::Arr),
                    "cancel" => cancel_comfy_job(base, &mut transport, text("id").unwrap()),
                    _ => retry_comfy_job(base, &mut transport, text("id").unwrap(), text("blocked")),
                };
                Value::Obj(vec![("result".into(), result), ("sent".into(), sent(&transport))])
            }
        };
        assert_eq!(got.write(), want.write(), "{line}");
    }
}

#[test]
fn start_and_install_commands() {
    let dir = Path::new("engines");
    let own = dir.join("ComfyUI");
    let has = |wanted: Vec<PathBuf>| move |p: &Path| wanted.iter().any(|w| w == p);
    assert_eq!(comfy_folder(None, dir, &has(vec![own.join("main.py")])), Some(own.clone()));
    assert_eq!(comfy_folder(Some(Path::new("mine")), dir, &has(vec![PathBuf::from("mine")])), Some(PathBuf::from("mine")));
    assert_eq!(comfy_folder(Some(Path::new("gone")), dir, &has(vec![])), None);

    let (cmd, args) = comfy_python(dir, &own, Platform::Linux, &has(vec![own.join("main.py"), dir.join("venv").join("bin/python")]));
    assert_eq!((cmd, args.len()), (dir.join("venv").join("bin/python"), 1));
    let portable = own.join("python_embeded").join("python.exe");
    let (cmd, args) = comfy_python(dir, &own, Platform::Windows, &has(vec![portable.clone()]));
    assert_eq!((cmd, args[0].as_str(), args[2].as_str()), (portable, "-s", "--windows-standalone-build"));
    assert_eq!(comfy_python(dir, &own, Platform::Windows, &has(vec![])).0, PathBuf::from("python"));

    let args = start_args(&["main.py".into()], 8188, "p.yaml", false, Platform::Linux);
    assert_eq!(args.join(" "), "main.py --listen 127.0.0.1 --port 8188 --extra-model-paths-config p.yaml --cpu");
    assert!(!start_args(&[], 1, "p", false, Platform::Mac).contains(&"--cpu".to_string()));
    assert_eq!(start_env(Some(1)).len(), 3);
    assert!(torch_index(false, false, Platform::Mac).is_empty());
    assert!(model_paths_yaml("C:\\models").contains("base_path: \"C:\\\\models\"\n"));
    let steps = install_steps(dir, Platform::Linux, true, false);
    assert_eq!((steps.len(), steps[1].last().unwrap().as_str()), (3, "https://download.pytorch.org/whl/cu128"));
}
