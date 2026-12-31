//! Compare tool metadata, calls, and RGBA results with the TypeScript identity fixture.

use std::cell::RefCell;

use kesher_base::json::{Value, Wire};
use kesher_tools::image_effect_tools::{
    EFFECT_IMAGE_NOTE, ImageIo, MAX_EFFECTS, ParentAsset, PixelCodec, SourcePicture, effect_image, effect_image_tool,
};
use kesher_tools::pictures::{self, Format, Picture};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/image_effect_tools.jsonl");
const ASSET: &str = "00000000-0000-0000-0000-000000000001";
const RESULT: &str = "new-picture";
const WIDTH: u32 = 5;
const HEIGHT: u32 = 5;

fn object(entries: impl IntoIterator<Item = (&'static str, Value)>) -> Value {
    Value::Obj(entries.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn field<'a>(value: &'a Value, name: &str) -> &'a Value {
    value.get(name).unwrap_or_else(|| panic!("missing field {name}"))
}

fn string<'a>(value: &'a Value, name: &str) -> &'a str {
    field(value, name).as_str().expect("string field")
}

fn bytes(data: &[u8]) -> Value {
    Value::Arr(data.iter().map(|&byte| Value::number(f64::from(byte))).collect())
}

fn tiny_picture() -> Picture {
    let rgba = (0..WIDTH * HEIGHT * 4).map(|i| {
        let pixel = i / 4;
        if i % 4 == 3 { [255, 128, 0][(pixel % 3) as usize] } else { ((pixel * 41 + i % 4 * 23) % 256) as u8 }
    }).collect();
    Picture { width: WIDTH, height: HEIGHT, rgba }
}

#[derive(Default)]
struct Host<'a> {
    mode: &'a str,
    calls: RefCell<Vec<Value>>,
    source: Vec<u8>,
    saved: RefCell<Vec<u8>>,
}

impl Host<'_> {
    fn call(&self, name: &str, args: impl IntoIterator<Item = Value>) {
        self.calls.borrow_mut().push(Value::Arr(std::iter::once(Value::text(name)).chain(args).collect()));
    }
}

impl ImageIo for Host<'_> {
    fn load(&self, reference: &str, workspace: Option<&str>) -> Result<Option<SourcePicture>, String> {
        if self.mode == "tool" && reference != ASSET && workspace.is_none() {
            return Ok(None);
        }
        self.call("load", [Value::text(reference), workspace.map_or(Value::Null, Value::text)]);
        if reference != ASSET && reference != "איור.png" {
            return Ok(None);
        }
        let parent = (reference == ASSET).then(|| ParentAsset {
            id: ASSET.into(),
            meta: object([("version", Value::number(2.0)), ("prompt", Value::text("ציור בדיקה"))]),
        });
        Ok(Some(SourcePicture { data: self.source.clone(), parent, too_big: self.mode == "file-limit" }))
    }

    fn save(&self, png: &[u8], mime: &str, meta: Value) -> Result<String, String> {
        self.call("save", [bytes(png), Value::text(mime), meta]);
        self.saved.replace(png.to_vec());
        Ok(RESULT.into())
    }
}

impl PixelCodec for Host<'_> {
    fn decode(&self, data: &[u8]) -> Result<Option<Picture>, String> {
        self.call("decode", [bytes(data)]);
        match self.mode {
            "decode-missing" => Ok(None),
            "decode-error" => Err("בדיקה".into()),
            "pixel-limit" => Ok(Some(Picture { width: 4097, height: 4096, rgba: vec![] })),
            _ => Ok(Some(tiny_picture())),
        }
    }

    fn encode(&self, picture: &Picture) -> Result<Option<Vec<u8>>, String> {
        self.call("encode", [
            Value::number(f64::from(picture.width)),
            Value::number(f64::from(picture.height)),
            bytes(&picture.rgba),
        ]);
        Ok((self.mode != "encode-missing").then(|| vec![2]))
    }
}

#[test]
fn matches_typescript() {
    for (index, line) in FIXTURE.lines().enumerate() {
        assert!(line.encode_utf16().count() < 2000);
        let case = Value::parse(line).expect("valid fixture line");
        let expected = field(&case, "expected");
        let actual = match string(&case, "op") {
            "note" => Value::text(EFFECT_IMAGE_NOTE),
            "max" => Value::number(MAX_EFFECTS as f64),
            "tool" => {
                let host = Host::default();
                let tool = effect_image_tool(&host, None);
                object([("risk", Value::text(tool.definition.risk)), ("spec", tool.definition.spec.to_value())])
            }
            "run" => {
                let mode = string(&case, "mode");
                let input = field(&case, "input");
                let host = Host { mode, source: vec![1], ..Host::default() };
                let result = if mode == "tool" {
                    // The TypeScript wrapper loads its browser module before running.
                    // The Rust wrapper already has the effect code compiled in.
                    host.call("module", []);
                    effect_image_tool(&host, Some(&host)).run(input, None)
                } else {
                    effect_image(input, &host, &host, Some("test-folder"))
                }.expect("fake storage succeeds");
                object([("result", result), ("calls", Value::Arr(host.calls.into_inner()))])
            }
            op => panic!("unknown fixture operation {op}"),
        };
        assert_eq!(actual.write(), expected.write(), "fixture line {}: {line}", index + 1);
    }
}

#[test]
fn tool_saves_a_png_through_the_shared_codec() {
    let picture = tiny_picture();
    let input = object([
        ("image", Value::text(ASSET)),
        ("effects", Value::Arr(vec![object([("kind", Value::text("vignette")), ("size", Value::number(20.0))])])),
    ]);
    let host = Host { source: picture.encode(Format::Png).expect("valid input PNG"), ..Host::default() };
    let result = effect_image_tool(&host, None).run(&input, None).expect("tool succeeds");
    assert_eq!(field(&result, "assetIds"), &Value::Arr(vec![Value::text(RESULT)]));
    let output = pictures::decode(&host.saved.borrow()).expect("valid output PNG");
    assert_eq!((output.width, output.height), (WIDTH, HEIGHT));
    assert_ne!(output.rgba, picture.rgba);
}
