use std::cell::RefCell;

use kesher_base::json::Value;
use kesher_tools::image_refine_tools::{
    MAX_BRUSH_POINTS, MAX_REFINE_PIXELS, REFINE_EDGE_NOTE, Parent, PixelCodec, RefineApi, RefineIo,
    Source, parse_brush, refine_edge, refine_edge_tool,
};
use kesher_tools::pictures::Picture;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/image_refine_tools.jsonl");
const WORKSPACE: &str = "sample-workspace";
const ASSET: &str = "00000000-0000-0000-0000-000000000000";
const WIDTH: u32 = 8;
const HEIGHT: u32 = 4;

fn object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

struct Fake<'a> {
    mode: &'a str,
    calls: RefCell<Vec<Value>>,
}

impl Fake<'_> {
    fn record(&self, call: impl IntoIterator<Item = Value>) {
        self.calls.borrow_mut().push(Value::Arr(call.into_iter().collect()));
    }

    fn api(&self) -> RefineApi {
        RefineApi { brush_available: self.mode != "no-brush", ..RefineApi::default() }
    }
}

impl RefineIo for Fake<'_> {
    fn load(&self, reference: &str, workspace: Option<&str>) -> Result<Option<Source>, String> {
        assert_eq!(workspace, Some(WORKSPACE));
        let parent = if self.mode == "tool-run" {
            self.record([Value::text("get"), Value::text(reference)]);
            if reference != ASSET {
                return Ok(None);
            }
            Some(Parent { id: reference.into(), meta: None })
        } else {
            self.record([Value::text("load"), Value::text(reference), Value::text(WORKSPACE)]);
            if reference != "cutout" {
                return Ok(None);
            }
            (self.mode == "parent").then(|| Parent {
                id: reference.into(),
                meta: Some(object([("prompt", Value::text("ציור")), ("version", Value::number(3.0))])),
            })
        };
        Ok(Some(Source {
            data: if self.mode == "tool-run" { vec![] } else { vec![0; 25] },
            parent,
            too_big: self.mode == "too-big",
        }))
    }

    fn save(&self, data: Vec<u8>, mime: &str, meta: Value) -> Result<String, String> {
        assert_eq!(data, [1]);
        let options = if self.mode == "tool-run" { object([("meta", meta)]) } else { meta };
        self.record([Value::text("save"), Value::text(mime), options]);
        Ok("new-cutout".into())
    }
}

impl PixelCodec for Fake<'_> {
    fn size(&self, _: &[u8]) -> Option<(u32, u32)> {
        (self.mode == "header-big").then_some((4000, 4000))
    }

    fn decode(&self, _: &[u8]) -> Result<Option<Picture>, String> {
        self.record([Value::text("decode")]);
        match self.mode {
            "no-decode" => return Ok(None),
            "decode-error" => return Err("תמונה פגומה".into()),
            _ => {}
        }
        let rgba = (0..HEIGHT).flat_map(|_| {
            (0..WIDTH as usize).flat_map(|x| {
                let [r, g, b] = if x < 4 { [220, 180, 90] } else { [35, 75, 120] };
                let alpha = match self.mode {
                    "solid" => 255,
                    "clear" => 0,
                    _ => [255, 255, 224, 166, 106, 46, 0, 0][x],
                };
                [r, g, b, alpha]
            })
        }).collect();
        let (width, height) = if self.mode == "decoded-big" { (4000, 4000) } else { (WIDTH, HEIGHT) };
        Ok(Some(Picture { width, height, rgba }))
    }

    fn encode_png(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String> {
        self.record([
            Value::text("encode"),
            Value::number(picture.width.into()),
            Value::number(picture.height.into()),
            Value::Arr(picture.rgba.iter().map(|&byte| Value::number(byte.into())).collect()),
        ]);
        Ok((self.mode != "no-encode").then(|| vec![1]))
    }
}

#[test]
fn image_refine_tools_matches_typescript() {
    for (index, line) in FIXTURE.lines().enumerate() {
        let row = Value::parse(line).unwrap();
        let kind = row.get("kind").and_then(Value::as_str).unwrap();
        let input = row.get("input").unwrap_or(&Value::Null);
        let mode = row.get("mode").and_then(Value::as_str).unwrap_or(kind);
        let fake = Fake { mode, calls: RefCell::default() };
        let result = match kind {
            "constants" => object([
                ("MAX_BRUSH_POINTS", Value::number(MAX_BRUSH_POINTS as f64)),
                ("REFINE_EDGE_NOTE", Value::text(REFINE_EDGE_NOTE)),
                ("MAX_REFINE_PIXELS", Value::number(MAX_REFINE_PIXELS as f64)),
            ]),
            "brush" => parse_brush(input).map_or_else(Value::text, |brush| brush.to_value()),
            "brush-limit" => {
                let count = row.get("count").and_then(Value::as_f64).unwrap() as usize;
                let point = Value::Arr(vec![Value::number(1.0), Value::number(2.0)]);
                parse_brush(&object([("points", Value::Arr(vec![point; count]))]))
                    .map_or_else(Value::text, |brush| Value::number(brush.points.len() as f64))
            }
            "refine" => refine_edge(input, &fake, &fake.api(), &fake, Some(WORKSPACE)).unwrap(),
            "tool-spec" | "tool-run" => {
                let load = || {
                    fake.record([Value::text("editor")]);
                    Ok(fake.api())
                };
                let tool = refine_edge_tool(&fake, &load, Some(&fake));
                if kind == "tool-spec" {
                    let definition = tool.definition();
                    assert!(fake.calls.borrow().is_empty(), "tool definition loads the editor");
                    definition
                } else {
                    tool.run(input, Some(WORKSPACE)).unwrap()
                }
            }
            _ => panic!("unknown fixture case {kind}"),
        };
        let line_number = index + 1;
        assert_eq!(result.write(), row.get("result").unwrap().write(), "result on line {line_number}");
        if let Some(expected) = row.get("calls") {
            assert_eq!(Value::Arr(fake.calls.into_inner()).write(), expected.write(), "calls on line {line_number}");
        }
    }
}
