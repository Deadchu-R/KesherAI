//! Compare the tool definitions, calls and results with the TypeScript golden fixture.

use std::cell::RefCell;
use std::sync::atomic::AtomicBool;

use kesher_base::json::{Value, Wire};
use kesher_core::engines::vision::Ground;
use kesher_tools::vision_find_tools::{
    BrowserFindHost, ComputerFindHost, ControlHit, GroundResult, Grounding, Picture, SnapshotHit, VisionMissing,
    browser_find_tool, computer_find_tool, match_snapshot, missing_text, offer_mark, snapshot_elements,
};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/vision_find_tools.jsonl");
const TREE: &str = "- heading \"Shop\"\n  - button \"Search\" [ref=e1]\n  - link \"Help\" [ref=e2]\n  - button [ref=e3]";

fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or_else(|| panic!("missing field {name}"))
}

fn text<'a>(value: &'a Value, name: &str) -> &'a str {
    field(value, name).as_str().expect("string field")
}

struct Host<'a> {
    path: &'a str,
    stop: AtomicBool,
    calls: RefCell<Vec<Value>>,
}

impl Host<'_> {
    fn call(&self, name: &str, args: impl IntoIterator<Item = Value>) {
        self.calls.borrow_mut().push(Value::Arr(std::iter::once(Value::text(name)).chain(args).collect()));
    }

    fn same_stop(&self, stop: &AtomicBool) -> Value {
        Value::Bool(std::ptr::eq(stop, &self.stop))
    }

    fn vision_service(&self) -> Option<&dyn Grounding> {
        self.call("vision", []);
        (self.path != "fallback").then_some(self)
    }

    fn picture(&self, width: f64, height: f64) -> Result<Picture, String> {
        if self.path == "shot-error" {
            return Err("Screenshot failed.".into());
        }
        Ok(Picture { png: b"sample png".to_vec(), width, height })
    }

    fn crop(&self, x: f64, y: f64) -> Result<Option<Vec<u8>>, String> {
        match self.path {
            "crop-error" => Err("Crop failed.".into()),
            "empty-crop" => Ok(Some(vec![])),
            _ => Ok(Some(format!("crop {x},{y}").into_bytes())),
        }
    }
}

impl Grounding for Host<'_> {
    fn model_available(&self) -> bool {
        self.call("model", []);
        self.path != "missing"
    }

    fn missing(&self) -> VisionMissing {
        self.call("missing", []);
        VisionMissing { install_id: "sample-vision".into(), name: "מודל לדוגמה".into(), size_gb: 3.25, saved_in: "sample models".into() }
    }

    fn ground(&self, picture: Picture, query: &str, stop: &AtomicBool) -> Result<GroundResult, String> {
        self.call("ground", [
            Value::number(picture.width),
            Value::number(picture.height),
            Value::text(String::from_utf8(picture.png).unwrap()),
            Value::text(query),
            self.same_stop(stop),
        ]);
        if self.path == "ground-error" {
            return Err("Vision failed.".into());
        }
        let point = if self.path == "none" {
            Err("No suitable control.".into())
        } else {
            Ok(Ground { x: picture.width / 2.0, y: picture.height / 2.0, bbox: None })
        };
        let (ms, confidence) = match self.path {
            "low" => (250.0, Some(0.31)),
            "none" | "crop-error" => (100.0, None),
            _ => (100.0, Some(0.9)),
        };
        Ok(GroundResult { model: "sample".into(), ms, confidence, point })
    }
}

impl ComputerFindHost for Host<'_> {
    fn gate(&self) -> Result<(), String> {
        self.call("gate", []);
        if self.path == "off" {
            return Err("Computer control is off.".into());
        }
        Ok(())
    }

    fn shoot(&self) -> Result<Picture, String> {
        self.call("shoot", []);
        self.picture(1000.0, 600.0)
    }

    fn tree_match(&self, query: &str, stop: &AtomicBool) -> Result<Option<ControlHit>, String> {
        self.call("tree", [Value::text(query), self.same_stop(stop)]);
        match self.path {
            "vision" => Err("Tree failed.".into()),
            "tree" => Ok(Some(ControlHit { x: 10.0, y: 20.0, label: "Button \"Save\"".into(), reference: "u3".into() })),
            _ => Ok(None),
        }
    }

    fn around(&self, x: f64, y: f64) -> Result<Option<Vec<u8>>, String> {
        self.call("around", [Value::number(x), Value::number(y)]);
        self.crop(x, y)
    }

    fn record(&self, action: &[u16], ok: bool, note: Option<&str>) {
        let action = String::from_utf16(action).map_or_else(
            |_| Value::Arr(action.iter().map(|unit| Value::number(f64::from(*unit))).collect()),
            Value::text,
        );
        self.call("record", [action, Value::Bool(ok), note.map_or(Value::Null, Value::text)]);
    }

    fn vision(&self) -> Option<&dyn Grounding> {
        self.vision_service()
    }
}

impl BrowserFindHost for Host<'_> {
    fn snapshot_match(&self, input: &Value, query: &str, stop: &AtomicBool) -> Result<Option<SnapshotHit>, String> {
        self.call("snapshot", [input.clone(), Value::text(query), self.same_stop(stop)]);
        if self.path == "crop-error" {
            return Err("Snapshot failed.".into());
        }
        Ok(match_snapshot(TREE, query))
    }

    fn shot(&self, input: &Value, stop: &AtomicBool) -> Result<Picture, String> {
        self.call("shot", [input.clone(), self.same_stop(stop)]);
        self.picture(800.0, 400.0)
    }

    fn around(&self, input: &Value, x: f64, y: f64, stop: &AtomicBool) -> Result<Option<Vec<u8>>, String> {
        if self.path == "vision" {
            return Ok(None);
        }
        self.call("around", [input.clone(), Value::number(x), Value::number(y), self.same_stop(stop)]);
        self.crop(x, y)
    }

    fn vision(&self) -> Option<&dyn Grounding> {
        self.vision_service()
    }

    fn tab_arg(&self) -> Vec<(String, Value)> {
        vec![
            ("tabId".into(), object([("type", Value::text("number"))])),
            ("browser".into(), object([("type", Value::text("string"))])),
        ]
    }
}

fn run(case: &Value) -> Value {
    let host = Host { path: text(case, "path"), stop: AtomicBool::new(false), calls: RefCell::default() };
    let input = field(case, "input");
    let (risk, spec, result) = match text(case, "kind") {
        "computer" => {
            let tool = computer_find_tool(&host);
            (tool.risk, tool.spec.to_value(), tool.run(input, &host.stop))
        }
        "browser" => {
            let tool = browser_find_tool(&host);
            (tool.risk, tool.spec.to_value(), tool.run(input, &host.stop))
        }
        kind => panic!("unknown tool {kind}"),
    };
    let (key, result) = match result {
        Ok(output) => ("result", output.to_value()),
        Err(error) => ("error", Value::text(error)),
    };
    object([
        ("definition", object([("risk", Value::text(risk)), ("spec", spec)])),
        ("calls", Value::Arr(host.calls.into_inner())),
        (key, result),
    ])
}

#[test]
fn vision_find_tools_identity() {
    for (index, line) in FIXTURE.lines().enumerate() {
        let case = Value::parse(line).expect("JSONL case");
        let op = text(&case, "op");
        let actual = match op {
            "offer" => Value::text(offer_mark(text(&case, "id"))),
            "missing" => {
                let model = field(&case, "model");
                Value::text(missing_text(&VisionMissing {
                    install_id: text(model, "installId").into(),
                    name: text(model, "name").into(),
                    size_gb: field(model, "sizeGb").as_f64().unwrap(),
                    saved_in: text(model, "where").into(),
                }))
            }
            "elements" => Value::Arr(snapshot_elements(text(&case, "tree")).into_iter().map(|element| object([
                ("ref", Value::text(element.reference)),
                ("role", Value::text(element.role)),
                ("name", Value::text(element.name)),
            ])).collect()),
            "match" => match_snapshot(text(&case, "tree"), text(&case, "query")).map_or(Value::Null, |hit| object([
                ("ref", Value::text(hit.reference)),
                ("label", Value::text(hit.label)),
            ])),
            "run" => run(&case),
            _ => panic!("unknown operation {op}"),
        };
        assert_eq!(actual.write(), field(&case, "expected").write(), "case {} ({op})", index + 1);
    }
}
