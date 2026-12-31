//! R40: replay the TypeScript Fab and PBR cases with in-memory services.

use std::cell::{Cell, RefCell};

use kesher_core::fab_tools::{
    AlbedoRequest, BackgroundRemover, FAB_NOTE, FabBrowser, PBR_NOTE, PbrAssets, PbrComfy,
    PbrDeps, PbrImages, Picture, PictureFile, Progress, SET_MAPS, SeamRequest, SpriteGenerator,
    TextureServices, Tool, fab_listings, fab_search_path, fab_tools, pbr_tools,
};
use kesher_core::json::Value;

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn array(values: impl IntoIterator<Item = Value>) -> Value {
    Value::Arr(values.into_iter().collect())
}

fn texts<'a>(values: impl IntoIterator<Item = &'a str>) -> Value {
    array(values.into_iter().map(Value::text))
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or(&Value::Null)
}

struct Fake<'a> {
    scenario: &'a Value,
    scores: &'a Value,
    trace: RefCell<Vec<Value>>,
    saved: Cell<u32>,
}

impl Fake<'_> {
    fn option(&self, name: &str) -> &Value {
        field(self.scenario, name)
    }

    fn enabled(&self, name: &str) -> bool {
        self.option(name) == &Value::Bool(true)
    }

    fn record(&self, event: impl IntoIterator<Item = Value>) {
        self.trace.borrow_mut().push(array(event));
    }

    fn pbr<'a>(&'a self, active: &'a dyn Fn() -> Option<String>) -> Vec<Tool<'a>> {
        pbr_tools(PbrDeps {
            assets: self,
            texture: self.enabled("texture").then_some(TextureServices {
                comfy: self,
                images: self,
                active_checkpoint: Some(active),
            }),
            generate: self.enabled("generate").then_some(self),
            remove_background: self.enabled("remover").then_some(self),
        })
    }

    fn run(&self, tool: &Tool<'_>, input: &Value) -> Value {
        let result = tool.run(input, &mut |phase, step, steps| {
            self.record([
                Value::text("progress"),
                Value::text(phase),
                Value::number(f64::from(step)),
                Value::number(f64::from(steps)),
            ]);
        });
        let mut fields = vec![match result {
            Ok(value) => ("result".into(), value),
            Err(error) => ("error".into(), Value::text(error)),
        }];
        if let Some(preview) = tool.preview {
            fields.push(("preview".into(), Value::text(preview(input))));
        }
        if let Some(scope) = tool.scope {
            fields.push(("scope".into(), Value::text(scope)));
        }
        fields.push(("trace".into(), array(self.trace.borrow().iter().cloned())));
        Value::Obj(fields)
    }
}

impl FabBrowser for Fake<'_> {
    fn has_pane(&self) -> bool {
        self.option("pane") != &Value::Bool(false)
    }

    fn call(&self, operation: &str, input: Value) -> Result<Value, String> {
        self.record([Value::text(operation), input]);
        match self.option("error").as_str() {
            Some(error) => Err(error.into()),
            None => Ok(self.option("reply").clone()),
        }
    }
}

fn file(picture: &str) -> PictureFile {
    PictureFile {
        data: picture.as_bytes().to_vec(),
        mime_type: "application/octet-stream".into(),
        filename: "picture.PNG".into(),
    }
}

impl PbrComfy for Fake<'_> {
    fn allowed(&self) -> bool {
        self.option("allowed") != &Value::Bool(false)
    }

    fn installed(&self) -> bool {
        self.option("installed") != &Value::Bool(false)
    }

    fn nodes(&self) -> Result<Vec<String>, String> {
        let Value::Arr(nodes) = self.option("nodes") else {
            panic!("texture fixture must specify nodes");
        };
        Ok(nodes.iter().map(|node| node.as_str().unwrap().into()).collect())
    }

    fn checkpoints(&self) -> Result<Vec<String>, String> {
        let Value::Arr(checkpoints) = self.option("checkpoints") else {
            panic!("texture fixture must specify checkpoints");
        };
        Ok(checkpoints.iter().map(|name| name.as_str().unwrap().into()).collect())
    }

    fn albedo(
        &self,
        request: AlbedoRequest<'_>,
        progress: &mut Progress<'_>,
    ) -> Result<Vec<PictureFile>, String> {
        self.record([
            Value::text("albedo"),
            Value::text(request.checkpoint),
            Value::number(request.count as f64),
            Value::Bool(request.tiling),
        ]);
        progress("sampling", 1, 2);
        let picture = self.option("picture").as_str().unwrap_or("flat");
        Ok(if picture == "none" {
            Vec::new()
        } else {
            (0..request.count).map(|_| file(picture)).collect()
        })
    }

    fn fix_seam(
        &self,
        request: SeamRequest<'_>,
        progress: &mut Progress<'_>,
    ) -> Result<Vec<PictureFile>, String> {
        assert_eq!(request.data, b"seam");
        assert_eq!((request.width, request.height), (8, 8));
        self.record(["fix", request.checkpoint, "seam.png"].map(Value::text));
        progress("sampling", 1, 2);
        Ok(vec![file("flat")])
    }
}

impl PbrImages for Fake<'_> {
    fn read(&self, png: &[u8]) -> Option<Picture> {
        let kind = std::str::from_utf8(png).unwrap();
        self.scores.get(kind).map(|score| Picture {
            width: 8,
            height: 8,
            score: score.as_f64().unwrap(),
            pixels: Vec::new(),
        })
    }

    fn derive_maps(&self, _picture: &Picture) -> [Vec<u8>; 4] {
        std::array::from_fn(|_| Vec::new())
    }
}

impl PbrAssets for Fake<'_> {
    fn save_png(&self, _data: &[u8], source: &str, meta: Value) -> Result<String, String> {
        self.record([Value::text("save"), Value::text(source), meta]);
        let next = self.saved.get() + 1;
        self.saved.set(next);
        Ok(format!("asset-{next}"))
    }

    fn get(&self, id: &str) -> Result<Option<Vec<u8>>, String> {
        self.record([Value::text("get"), Value::text(id)]);
        Ok((!self.enabled("missingAsset")).then(|| b"flat".to_vec()))
    }
}

impl SpriteGenerator for Fake<'_> {
    fn generate(&self, input: Value, _progress: &mut Progress<'_>) -> Result<Value, String> {
        self.record([Value::text("generate"), input]);
        Ok(self.scenario.get("generated").cloned().unwrap_or_else(|| {
            object([("output", Value::text("image made")), ("assetIds", texts(["original"]))])
        }))
    }
}

impl BackgroundRemover for Fake<'_> {
    fn ready(&self) -> bool {
        true
    }

    fn remove(&self, data: &[u8]) -> Result<Vec<u8>, String> {
        assert_eq!(data, b"flat");
        self.record([Value::text("remove")]);
        Ok(b"cutout".to_vec())
    }
}

fn named_run(fake: &Fake<'_>, tools: &[Tool<'_>], name: &str, input: &Value) -> Value {
    let tool = tools.iter().find(|tool| {
        field(field(&tool.metadata, "spec"), "name").as_str() == Some(name)
    }).expect("fixture names a tool that must be available");
    fake.run(tool, input)
}

#[test]
fn typescript_identity() {
    for (index, line) in include_str!("fixtures/fab_tools.jsonl").lines().enumerate() {
        let case = Value::parse(line).expect("TypeScript fixture is JSON");
        let name = field(&case, "name").as_str().expect("fixture has a name");
        let input = field(&case, "input");
        let fake = Fake {
            scenario: field(&case, "scenario"),
            scores: field(&case, "scores"),
            trace: RefCell::default(),
            saved: Cell::default(),
        };
        let active = || fake.option("active").as_str().map(str::to_owned);
        let actual = match name {
            "FAB_NOTE" => Value::text(FAB_NOTE),
            "PBR_NOTE" => Value::text(PBR_NOTE),
            "SET_MAPS" => texts(SET_MAPS),
            "fabSearchPath" => Value::text(fab_search_path(input)),
            "fabListings" => fab_listings(input),
            "fabTools" => array(fab_tools(&fake).into_iter().map(|tool| tool.metadata)),
            "pbrTools" => array(fake.pbr(&active).into_iter().map(|tool| tool.metadata)),
            "fab_search" | "fab_open" => named_run(&fake, &fab_tools(&fake), name, input),
            "make_pbr_texture" | "make_ui_sprite" => named_run(&fake, &fake.pbr(&active), name, input),
            _ => panic!("unknown fixture case: {name}"),
        };
        assert_eq!(actual.write(), field(&case, "want").write(), "line {} ({name})", index + 1);
    }
}
