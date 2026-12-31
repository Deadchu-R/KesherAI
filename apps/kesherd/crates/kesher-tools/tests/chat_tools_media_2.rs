//! The flow tools give what `chat-tools-media.ts` gives (fixture written by `chat-tools-media-2.identity.test.ts`).

use kesher_base::json::Value;
use kesher_tools::chat_tools_media::*;
use kesher_tools::chat_tools_media_2::*;
use std::cell::RefCell;
use std::path::Path;

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or_default()
}

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn list(value: &Value) -> &[Value] {
    match value {
        Value::Arr(items) => items,
        _ => &[],
    }
}

fn bytes(value: &Value) -> Vec<u8> {
    list(value).iter().map(|byte| byte.as_f64().unwrap_or(0.0) as u64 as u8).collect()
}

fn number(value: usize) -> Value {
    Value::number(value as f64)
}

struct Fake<'a> {
    settings: &'a Value,
    log: RefCell<Vec<Value>>,
}

impl<'a> Fake<'a> {
    fn new(settings: &'a Value) -> Self {
        Fake { settings, log: RefCell::new(Vec::new()) }
    }

    fn record(&self, parts: Vec<Value>) {
        self.log.borrow_mut().push(Value::Arr(parts));
    }

    fn off(&self, key: &str) -> bool {
        field(self.settings, key) == &Value::Bool(false)
    }

    fn parts(&self) -> Value {
        let parts = ["images", "nodes"]
            .into_iter()
            .filter_map(|key| Some((key.to_string(), self.settings.get(key)?.clone())));
        Value::Obj(parts.collect())
    }
}

impl MediaServices for Fake<'_> {
    fn active_image(&self) -> Option<String> {
        self.settings.get("image").and_then(Value::as_str).map(Into::into)
    }
    fn resolve(&self, id: &str) -> Result<Model, String> {
        if id == "bad" {
            return Err("unknown model".into());
        }
        Ok(Model { provider_model_id: "m".into(), generate_image: !self.off("draws"), local: false, comfy: false })
    }
    fn ensure_image(&self) -> Result<ModelReady, String> {
        unreachable!("the flow tools do not download image models")
    }
    fn ensure_video(&self) -> Result<ModelReady, String> {
        unreachable!("the flow tools do not download video models")
    }
    fn translate(&self, _prompt: &str) -> Option<EnglishPrompt> {
        (field(self.settings, "translate") == &Value::Bool(true))
            .then(|| EnglishPrompt { prompt: "in English".into(), translated: true })
    }
    fn seed(&self) -> u32 {
        0
    }
    fn generate_image(&self, request: &ImageRequest) -> Result<Vec<MediaFile>, String> {
        self.record(vec![
            Value::text("image"),
            object([
                ("providerModelId", Value::text(&request.provider_model_id)),
                ("prompt", Value::text(&request.prompt.prompt)),
                ("width", Value::number(request.width)),
                ("height", Value::number(request.height)),
                ("steps", number(request.steps as usize)),
            ]),
        ]);
        if text(self.settings, "draws") == "nothing" {
            return Ok(Vec::new());
        }
        Ok(vec![MediaFile { data: vec![1], mime_type: "image/png".into(), meta: None }])
    }
    fn generate_video(&self, _path: &str, _request: &VideoRequest) -> Result<MediaFile, String> {
        unreachable!("the flow tools use flows for video")
    }
    fn save(&self, file: MediaFile, source_model: &str) -> Result<String, String> {
        self.record(vec![
            Value::text("save"),
            Value::text(file.mime_type),
            Value::text(source_model),
            file.meta.unwrap_or(Value::Null),
        ]);
        Ok(format!("a{}", self.log.borrow().len()))
    }
}

impl FlowServices for Fake<'_> {
    fn state(&self, id: &str) -> FlowState {
        let ready = match field(self.settings, "ready") {
            Value::Arr(ids) => ids.iter().any(|ready| ready.as_str() == Some(id)),
            ready => ready != &Value::Bool(false),
        };
        FlowState {
            allowed: !self.off("allowed"),
            installed: !self.off("installed"),
            ready,
            downloading: field(self.settings, "downloading") == &Value::Bool(true),
            missing_gb: Value::number(7.7),
        }
    }
    fn setup(&self, id: &str) {
        self.record(vec![Value::text("setup"), Value::text(id)]);
    }
    fn run(
        &self,
        id: &str,
        patch: &mut dyn FnMut(&mut Upload<'_>) -> Result<Vec<Edit>, String>,
    ) -> Result<Vec<FlowFile>, String> {
        self.record(vec![Value::text("run"), Value::text(id)]);
        let edits = patch(&mut |data, name, folder| {
            self.record(vec![
                Value::text("upload"),
                number(data.len()),
                Value::text(name),
                folder.map_or(Value::Null, Value::text),
            ]);
            Ok(name.into())
        })?;
        for (node, input, value) in edits {
            self.record(vec![Value::text("set"), Value::text(node), Value::text(input), value]);
        }
        if field(self.settings, "fail") == &Value::Bool(true) {
            return Err("ComfyUI stopped".into());
        }
        let names: Vec<&str> = match self.settings.get("files") {
            Some(files) => list(files).iter().filter_map(Value::as_str).collect(),
            None => vec!["a.flac", "a.mp4", "a.glb"],
        };
        Ok(names
            .into_iter()
            .map(|name| FlowFile {
                data: vec![9],
                filename: name.into(),
                mime_type: match name.rsplit('.').next() {
                    Some("flac") => "audio/flac",
                    Some("mp4") => "video/mp4",
                    Some("bin") => "model/gltf-binary",
                    _ => "application/octet-stream",
                }
                .into(),
            })
            .collect())
    }
    fn upload_number(&self) -> u32 {
        0
    }
    fn now_ms(&self) -> u64 {
        0
    }
}

fn path_result(made: Result<Result<String, String>, String>) -> Value {
    match made.expect("the fake runner does not fail here") {
        Ok(path) => object([("path", Value::text(path))]),
        Err(error) => object([("error", Value::text(error))]),
    }
}

fn run(case: &Value, workspace: &Path) -> Value {
    let settings = field(case, "settings");
    let input = field(case, "input");
    let fake = Fake::new(settings);
    let folder = (field(input, "noWorkspace") != &Value::Bool(true)).then_some(workspace);
    let parts = fake.parts();
    let made = match text(case, "tool") {
        "make_music" => make_music(input, text(case, "lastUser"), Some(&parts), &fake),
        "make_sound" => make_sound(input, &fake),
        "animate_picture" => animate_picture(input, folder, &fake),
        _ => make_3d(input, folder, &fake),
    };
    let result = made.unwrap_or_else(|error| object([("error", Value::text(error))]));
    object([("result", result), ("log", Value::Arr(fake.log.into_inner()))])
}

#[test]
fn flow_tools_match_typescript() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/chat_tools_media_2.jsonl");
    let dir = std::env::temp_dir().join(format!("kesher-media2-rs-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let workspace = dir.join("chat");
    std::fs::create_dir_all(&workspace).unwrap();
    std::fs::write(dir.join("outside.png"), [0x89, 0x50, 0x4e, 0x47]).unwrap();

    let mut seen = 0;
    for (index, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let input = field(&case, "input");
        let actual = match text(&case, "kind") {
            "files" => {
                let Value::Obj(files) = input else { panic!("files") };
                for (name, content) in files {
                    let file = workspace.join(name.as_str());
                    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                    std::fs::write(file, bytes(content)).unwrap();
                }
                Value::Null
            }
            "pictureSize" => picture_size(&bytes(input)).map_or(Value::Null, |(w, h)| {
                object([("w", number(w as usize)), ("h", number(h as usize))])
            }),
            "pickMusicFlow" => Value::text(pick_music_flow(|id| {
                list(input).iter().any(|ready| ready.as_str() == Some(id))
            })),
            "catalog" => {
                let fake = Fake::new(input);
                let mut notes = Vec::new();
                let has_flows = field(input, "noFlows") != &Value::Bool(true);
                let tools = flow_tools(has_flows, Some(&fake.parts()), &mut notes);
                let notes = notes.into_iter().map(Value::text).collect();
                object([("tools", Value::Arr(tools)), ("notes", Value::Arr(notes))])
            }
            "askFirst" => {
                let fake = Fake::new(field(input, "settings"));
                ask_first(text(input, "tool"), field(input, "input"), &fake)
                    .map_or(Value::Null, Value::text)
            }
            "run" => run(input, &workspace),
            "songCover" => {
                let fake = Fake::new(field(input, "settings"));
                let parts = fake.parts();
                let id = song_cover(Some(&parts), text(input, "tags"), Some(text(input, "title")), &fake)
                    .unwrap()
                    .map_or(Value::Null, Value::text);
                object([("id", id), ("log", Value::Arr(fake.log.into_inner()))])
            }
            "paintModel" => {
                let fake = Fake::new(field(input, "settings"));
                let made = paint_model(&workspace, text(input, "model"), text(input, "look"), &fake);
                object([("result", path_result(made)), ("log", Value::Arr(fake.log.into_inner()))])
            }
            "pictureTo3d" => {
                let settings = Value::Obj(Vec::new());
                let fake = Fake::new(&settings);
                let colours = field(input, "colours") == &Value::Bool(true);
                let made = picture_to_3d(&workspace, text(input, "image"), colours, &fake);
                object([("result", path_result(made)), ("log", Value::Arr(fake.log.into_inner()))])
            }
            other => panic!("unknown kind {other}"),
        };
        assert_eq!(actual.write(), field(&case, "result").write(), "line {}", index + 1);
        seen += 1;
    }
    std::fs::remove_dir_all(&dir).unwrap();
    assert!(seen > 100, "only {seen} cases");
}
