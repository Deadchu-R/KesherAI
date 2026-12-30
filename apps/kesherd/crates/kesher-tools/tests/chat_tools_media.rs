use kesher_base::json::Value;
use kesher_tools::chat_tools_media::*;

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or_default()
}

fn truth(value: &Value, key: &str) -> bool {
    match field(value, key) {
        Value::Bool(value) => *value,
        Value::Str(value) => !value.is_empty(),
        _ => false,
    }
}

fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn catalog(tools: Vec<Value>, notes: Vec<String>) -> Value {
    object([
        ("tools", Value::Arr(tools)),
        ("notes", Value::Arr(notes.into_iter().map(Value::text).collect())),
    ])
}

struct Fixtures<'a> {
    settings: &'a Value,
    delegated: &'a [Value],
    request: RefCell<Option<Value>>,
}

fn resolve(id: &str) -> Result<Model, String> {
    if id == "bad" {
        return Err("unknown model".into());
    }
    Ok(Model {
        provider_model_id: "m".into(),
        generate_image: true,
        local: true,
        comfy: false,
    })
}

impl Fixtures<'_> {
    fn tool(&self, name: &str) -> Option<Value> {
        self.delegated.iter().find(|tool| text(field(tool, "spec"), "name") == name).cloned()
    }
}

impl ToolFactories for Fixtures<'_> {
    fn resolve(&self, id: &str) -> Result<Model, String> {
        resolve(id)
    }

    fn edit_image(&self, _active_image: &dyn Fn() -> Option<String>) -> Value {
        self.tool("edit_image").unwrap()
    }

    fn editor(&self, path: &str) -> Option<Value> {
        let name = match path {
            "ui/texture-denoise.js" => "texture_denoise",
            "ui/layer-styles.js" => "style_image",
            "ui/retouch.js" => "heal_image",
            "ui/liquify.js" => "liquify_image",
            "ui/export-presets.js" => "export_image",
            "ui/refine.js" => "refine_edge",
            "ui/layer-effects.js" => "effect_image",
            _ => panic!("unexpected editor file {path}"),
        };
        self.tool(name)
    }

    fn flows(&self, _notes: &mut Vec<String>) -> Vec<Value> {
        Vec::new()
    }

    fn guard(&self, _tools: &mut [Value], _local: &dyn Fn(&str) -> bool) {}

    fn pbr(&self, _comfy: bool, _checkpoint: &dyn Fn() -> Option<String>, generate: Option<&Value>) -> Vec<Value> {
        generate.and_then(|_| self.tool("make_ui_sprite")).into_iter().collect()
    }
}

impl MediaServices for Fixtures<'_> {
    fn active_image(&self) -> Option<String> {
        field(self.settings, "image").as_str().map(str::to_owned)
    }

    fn resolve(&self, id: &str) -> Result<Model, String> {
        resolve(id)
    }

    fn ensure_image(&self) -> Result<ModelReady, String> {
        Ok(match field(self.settings, "ensure") {
            Value::Bool(true) => ModelReady { model: Some("replacement".into()), message: None },
            Value::Str(_) => ModelReady { model: None, message: Some("Fetching image".into()) },
            _ => ModelReady::default(),
        })
    }

    fn ensure_video(&self) -> Result<ModelReady, String> {
        Ok(if text(self.settings, "video") == "waiting" {
            ModelReady { model: None, message: Some("Fetching video".into()) }
        } else {
            ModelReady { model: Some("video-model".into()), message: None }
        })
    }

    fn translate(&self, _prompt: &str) -> Option<EnglishPrompt> {
        truth(self.settings, "translate").then(|| EnglishPrompt {
            prompt: "a monkey on a tree".into(),
            translated: true,
        })
    }

    fn seed(&self) -> u32 {
        1
    }

    fn generate_image(&self, request: &ImageRequest) -> Result<Vec<MediaFile>, String> {
        assert_eq!(request.provider_model_id, "m");
        assert_eq!(request.steps, 0);
        let mut fields = vec![("providerModelId", Value::text(&request.provider_model_id))];
        fields.extend(capture_prompt(&request.prompt));
        fields.extend([
            ("width", Value::number(request.width)),
            ("height", Value::number(request.height)),
            ("steps", Value::number(f64::from(request.steps))),
        ]);
        self.request.replace(Some(object(fields)));
        if truth(self.settings, "reject") {
            return Err("Still downloading 1%".into());
        }
        Ok(vec![MediaFile { data: vec![1], mime_type: "image/png".into(), meta: None }])
    }

    fn generate_video(&self, path: &str, request: &VideoRequest) -> Result<MediaFile, String> {
        assert_eq!(path, "video-model");
        let mut fields = capture_prompt(&request.prompt);
        fields.push(("seconds", Value::number(request.seconds)));
        self.request.replace(Some(object(fields)));
        Ok(MediaFile { data: vec![1], mime_type: "video/mp4".into(), meta: None })
    }

    fn save(&self, _file: MediaFile, _source_model: &str) -> Result<String, String> {
        Ok("a1".into())
    }
}

fn capture_prompt(prompt: &GenerationPrompt) -> Vec<(&'static str, Value)> {
    assert_eq!(prompt.seed, 1);
    let mut fields = vec![("prompt", Value::text(&prompt.prompt))];
    if let Some(negative) = &prompt.negative_prompt {
        fields.push(("negativePrompt", Value::text(negative)));
    }
    fields
}

struct Look {
    current: Value,
    cleaned: Value,
}

impl LookServices for Look {
    fn get(&self) -> Value {
        self.current.clone()
    }

    fn set(&mut self, appearance: Value) -> Result<(), String> {
        self.current = appearance;
        Ok(())
    }

    fn undo(&mut self) -> Result<bool, String> {
        Ok(false)
    }

    fn clean(&self, _candidate: &Value) -> Value {
        self.cleaned.clone()
    }

    fn pictures(&self, _: &str, _: bool, _: &[&str]) -> Result<StylePictures, String> {
        panic!("identity cases use no picture lookup")
    }
}

fn run_case(kind: &str, input: &Value) -> Value {
    match kind {
        "nonEnglishPrompt" => Value::Bool(non_english_prompt(input.as_str().unwrap())),
        "englishPromptVia" => {
            let mode = text(input, "mode");
            let result = english_prompt_via(text(input, "prompt"), |_| {
                matches!(mode, "translate" | "unchanged").then(|| EnglishPrompt {
                    prompt: "a monkey on a tree".into(),
                    translated: mode == "translate",
                })
            });
            result.map_or(Value::Null, |en| object([
                ("prompt", Value::text(en.prompt)),
                ("translated", Value::Bool(en.translated)),
            ]))
        }
        "IMAGE_SUPPORT_FILE" => {
            let path = match input {
                Value::Arr(items) => items.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(","),
                Value::Str(text) => text.clone(),
                value => value.write(),
            };
            Value::Bool(image_support_file(&path))
        }
        "musicLanguage" => Value::text(music_language(input)),
        "musicKey" => music_key(input).map_or(Value::Null, Value::text),
        "mediaTools" => {
            let settings = field(input, "settings");
            let Value::Arr(delegated) = field(input, "delegated") else { panic!("missing delegated tools") };
            let parts = object([
                ("images", field(settings, "images").clone()),
                ("video", field(settings, "videoOn").clone()),
            ]);
            let result = media_tools(&MediaConfig {
                image: field(settings, "image").as_str(),
                parts: Some(&parts),
                ensure_image: truth(settings, "ensure"),
                video: truth(settings, "video"),
                look: truth(settings, "look"),
                ..MediaConfig::default()
            }, &Fixtures { settings, delegated, request: RefCell::default() });
            catalog(result.tools, result.notes)
        }
        "lookTools" => {
            let mut notes = vec!["existing".into()];
            let tools = look_tools(input == &Value::Bool(true), &mut notes);
            catalog(tools, notes)
        }
        "generate_image" | "generate_video" => {
            let services = Fixtures {
                settings: field(input, "settings"),
                delegated: &[],
                request: RefCell::default(),
            };
            let params = field(input, "params");
            let result = if kind == "generate_image" {
                generate_image(params, text(input, "lastUser"), &services)
            } else {
                generate_video(params, &services)
            };
            object([
                ("result", result.unwrap_or_else(|error| object([("error", Value::text(error))]))),
                ("request", services.request.into_inner().unwrap_or(Value::Null)),
            ])
        }
        "change_look" => {
            let mut services = Look { current: field(input, "before").clone(), cleaned: field(input, "cleaned").clone() };
            let response = change_look(field(input, "params"), &mut services).unwrap();
            object([("response", response), ("current", services.current)])
        }
        _ => panic!("unknown fixture kind {kind}"),
    }
}

#[test]
fn matches_typescript_including_key_order() {
    let fixture = include_str!("../../kesher-core/tests/fixtures/chat_tools_media.jsonl");
    assert!(!fixture.is_empty());
    for (line, row) in fixture.lines().enumerate() {
        let row = Value::parse(row).unwrap();
        let kind = text(&row, "kind");
        let actual = run_case(kind, field(&row, "input"));
        assert_eq!(actual.write(), field(&row, "result").write(), "line {}: {kind}", line + 1);
    }
}
use std::cell::RefCell;

