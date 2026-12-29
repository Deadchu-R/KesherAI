//! video_setup.rs against the TypeScript (packages/core/src/video-setup.identity.test.ts writes the cases): the same
//! downloads, settings and messages from the same made-up world.

mod golden;

use std::cell::RefCell;

use kesher_core::json::Value;
use kesher_core::video_setup::*;

const WAN: [&str; 3] = [
    "video/Comfy-Org/Wan_2.1_ComfyUI_repackaged/split_files/diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors",
    "text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors",
    "vae/wan_2.1_vae.safetensors",
];

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn shown(path: &str) -> String {
    path.replace('\\', "/")
}

struct World {
    files: Vec<String>,
    jobs: Vec<(String, String)>,
    chosen: Option<String>,
    engine: String,
    gb: f64,
    log: RefCell<Vec<Value>>,
}

impl VideoHost for World {
    fn exists(&self, path: &str) -> bool {
        self.files.contains(&shown(path))
    }

    fn downloads(&self) -> Vec<(String, String)> {
        // Destinations as the module writes them on this platform.
        self.jobs.iter().map(|(d, s)| (d.split('/').collect::<std::path::PathBuf>().to_string_lossy().into_owned(), s.clone())).collect()
    }

    fn enqueue(&mut self, job: Download) -> String {
        let mut members = vec![("url", Value::text(job.url)), ("dest", Value::text(shown(&job.dest))), ("size", Value::number(job.size))];
        members.extend(job.sha256.map(|s| ("sha256", Value::text(s))));
        members.push(("label", Value::text(job.label)));
        self.log.borrow_mut().push(object(vec![("enqueue", object(members))]));
        "job".to_string()
    }

    fn hub_files(&mut self, repo: &str) -> Result<Vec<HubFile>, String> {
        let file = |path: &str, size: f64, sha256: Option<&str>| HubFile { path: path.to_string(), url: format!("https://huggingface.co/{repo}/resolve/main/{path}"), size, sha256: sha256.map(String::from) };
        Ok(vec![
            file(RECOMMENDED_VIDEO_MODEL.file, 3e9, None),
            file("split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors", 6.7e9, Some("ab12")),
            file("split_files/vae/wan_2.1_vae.safetensors", 2.5e8, None),
        ])
    }

    fn engine_ready(&mut self, model: &str) -> Result<bool, String> {
        self.log.borrow_mut().push(object(vec![("ready", Value::text(shown(model)))]));
        if self.engine == "throws" { Err("no engine".into()) } else { Ok(self.engine == "yes") }
    }

    fn prepare(&mut self, model: &str) -> f64 {
        self.log.borrow_mut().push(object(vec![("prepare", Value::text(shown(model)))]));
        self.gb
    }

    fn chosen_model(&self) -> Option<String> {
        self.chosen.clone()
    }

    fn choose_model(&mut self, path: &str) -> Result<(), String> {
        self.chosen = Some(path.to_string());
        self.log.borrow_mut().push(object(vec![("save", Value::text(shown(path)))]));
        Ok(())
    }
}

fn world(input: &Value) -> World {
    let list = |k: &str| match input.get(k) {
        Some(Value::Arr(items)) => items.clone(),
        _ => vec![],
    };
    World {
        files: list("files").iter().map(|f| format!("MODELS/{}", f.as_str().unwrap())).collect(),
        jobs: list("jobs")
            .iter()
            .map(|j| match j {
                Value::Arr(pair) => (format!("MODELS/{}", WAN[pair[0].as_f64().unwrap() as usize]), pair[1].as_str().unwrap().to_string()),
                _ => panic!("a job is a pair"),
            })
            .collect(),
        chosen: input.get("chosen").and_then(Value::as_str).map(String::from),
        engine: input.get("engine").and_then(Value::as_str).unwrap().to_string(),
        gb: input.get("gb").and_then(Value::as_f64).unwrap(),
        log: RefCell::new(vec![]),
    }
}

fn status(s: VideoStatus) -> Value {
    let mut members = vec![("ready", Value::Bool(s.ready)), ("downloading", Value::Bool(s.downloading))];
    members.extend(s.model.map(|m| ("model", Value::text(m))));
    object(vec![("ok", object(members))])
}

fn ensure(setup: &mut VideoSetup, host: &mut World) -> Value {
    match setup.ensure_video_model("MODELS", host) {
        Ok(Ensured::Path(p)) => object(vec![("ok", object(vec![("path", Value::text(shown(&p)))]))]),
        Ok(Ensured::Message(m)) => object(vec![("ok", object(vec![("message", Value::text(m))]))]),
        Err(e) => object(vec![("error", Value::text(e))]),
    }
}

#[test]
fn same_as_typescript() {
    let mut seen = 0;
    for (_, case) in golden::cases("video_setup") {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, want) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = if name == "model" {
            let m = RECOMMENDED_VIDEO_MODEL;
            object(vec![("id", Value::text(m.id)), ("name", Value::text(m.name)), ("repo", Value::text(m.repo)), ("file", Value::text(m.file))])
        } else {
            let mut host = world(input);
            let mut setup = VideoSetup::default();
            let results = match name {
                "status" => {
                    let (ready, gb) = comfy_wan_status("MODELS", &host);
                    vec![object(vec![("ok", object(vec![("ready", Value::Bool(ready)), ("missingGb", Value::number(gb))]))])]
                }
                "setup" => vec![match setup_comfy_wan("MODELS", &mut host) {
                    Ok(n) => object(vec![("ok", Value::number(n as f64))]),
                    Err(e) => object(vec![("error", Value::text(e))]),
                }],
                "video" => vec![status(setup.video_status("MODELS", &mut host))],
                "ensure" => {
                    let first = ensure(&mut setup, &mut host);
                    // The TypeScript's test ends the download it started, if it started one (as failed).
                    if first.write().contains("started downloading") {
                        setup.download_finished("MODELS", false, &mut host);
                    }
                    vec![first]
                }
                "twice" => {
                    let done = input.get("finish") == Some(&Value::Bool(true));
                    let mut out = vec![ensure(&mut setup, &mut host), ensure(&mut setup, &mut host), status(setup.video_status("MODELS", &mut host))];
                    setup.download_finished("MODELS", done, &mut host);
                    out.push(status(setup.video_status("MODELS", &mut host)));
                    out
                }
                other => panic!("unknown case {other}"),
            };
            object(vec![("results", Value::Arr(results)), ("log", Value::Arr(host.log.into_inner()))])
        };
        assert_eq!(got.write(), want.write(), "{name}: {}", input.write());
        seen += 1;
    }
    assert!(seen > 100);
}
