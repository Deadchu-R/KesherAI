//! `texture_tools` against `texture-tools.ts`: the pixel maths byte for byte, and the tool's answers.

use std::path::Path;

use kesher_base::json::Value;
use kesher_tools::image_tools::{ImageToolIo, Inpaint, Source};
use kesher_tools::pictures::{Picture, decode};
use kesher_tools::texture_tools::{MAX_TEXTURE_PIXELS, TEXTURE_DENOISE_NOTE, TextureApi, make_seamless_tile, pack_orm, sobel_normal_map, texture_denoise, texture_denoise_tool};

/// The generator's base64 (standard alphabet, padded).
fn bytes(v: Option<&Value>) -> Vec<u8> {
    let digit = |c: u8| b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".iter().position(|&d| d == c);
    let (mut out, mut held, mut bits) = (Vec::new(), 0u32, 0);
    for d in v.and_then(Value::as_str).unwrap().bytes().filter_map(digit) {
        held = held << 6 | d as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    out
}

const ID: &str = "01234567-89ab-cdef-0123-456789abcdef";

fn numbers<I: IntoIterator<Item = f64>>(all: I) -> Vec<Value> {
    all.into_iter().map(Value::number).collect()
}

fn raw(v: &Value) -> Vec<u8> {
    let Value::Arr(items) = v else { panic!("bytes") };
    items.iter().map(|n| n.as_f64().unwrap() as u8).collect()
}

struct Io {
    how: String,
    data: Vec<u8>,
    calls: Vec<Value>,
}

impl ImageToolIo for Io {
    fn load(&mut self, reference: &str, _: Option<&Path>) -> Option<Source> {
        if reference == "big" {
            return Some(Source { data: Vec::new(), mime_type: "image/png".into(), parent: None, too_big: true });
        }
        let parent = (self.how != "file").then(|| (ID.to_string(), None));
        (reference == ID).then(|| Source { data: self.data.clone(), mime_type: "image/png".into(), parent, too_big: false })
    }
    fn save(&mut self, data: &[u8], mime_type: &str, meta: Value, _: Option<&str>) -> Result<String, String> {
        let p = decode(data)?;
        let shape = numbers([p.width, p.height].map(f64::from).into_iter().chain(p.rgba.iter().take(8).map(|&b| f64::from(b))));
        self.calls.push(Value::Arr(vec![Value::text("save"), Value::text(mime_type), meta, Value::Arr(shape)]));
        Ok("new-id".into())
    }
    fn inpaint(&mut self, _: Inpaint<'_>) -> Result<Option<(Vec<u8>, String, String)>, String> {
        unreachable!()
    }
}

struct Module {
    fails: bool,
    calls: Vec<Value>,
}

impl TextureApi for Module {
    fn maps(&self) -> Vec<String> {
        ["albedo", "normal", "roughness", "height", "ao", "packed"].map(String::from).to_vec()
    }
    fn band(&mut self, source: &Picture, amount: f64, y0: u32, y1: u32, map: &str, tileable: bool) -> Result<Vec<u8>, String> {
        let [amount, from, to] = [amount, f64::from(y0), f64::from(y1)].map(Value::number);
        self.calls.push(Value::Arr(vec![Value::text("band"), amount, from, to, Value::text(map), Value::Bool(tileable)]));
        if self.fails {
            return Err("the module stopped".into());
        }
        let row = source.width as usize * 4;
        Ok(source.rgba[y0 as usize * row..y1 as usize * row].iter().map(|&v| 255 - v).collect())
    }
}

#[test]
fn matches_the_golden_cases() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/texture_tools.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let word = |key: &str| case.get(key).and_then(Value::as_str).map(str::to_owned);
        let num = |key: &str| case.get(key).and_then(Value::as_f64).unwrap();
        let picture = |rgba: &Value| Picture { width: num("w") as u32, height: num("h") as u32, rgba: raw(rgba) };
        let out = || raw(case.get("out").unwrap());
        match word("kind").unwrap().as_str() {
            "spec" => {
                let tool = texture_denoise_tool().unwrap();
                let spec = case.get("spec").unwrap();
                assert_eq!(word("note").as_deref(), Some(TEXTURE_DENOISE_NOTE));
                assert_eq!(num("max"), MAX_TEXTURE_PIXELS as f64);
                assert_eq!(Some(tool.risk), word("risk"));
                assert_eq!(Some(tool.spec.description.as_str()), spec.get("description").and_then(Value::as_str));
                assert_eq!(tool.spec.input_schema.write(), spec.get("inputSchema").unwrap().write());
            }
            "tile" => assert_eq!(make_seamless_tile(&picture(case.get("data").unwrap())).unwrap().rgba, out(), "{line}"),
            "sobel" => assert_eq!(sobel_normal_map(&picture(case.get("data").unwrap()), num("strength")).unwrap().rgba, out(), "{line}"),
            "orm" => {
                let Some(Value::Arr(maps)) = case.get("maps") else { panic!("maps") };
                let maps: Vec<Option<Picture>> = maps.iter().map(|m| (!matches!(m, Value::Null)).then(|| picture(m))).collect();
                let got = pack_orm(maps[0].as_ref(), maps[1].as_ref(), maps[2].as_ref(), num("w") as u32, num("h") as u32);
                assert_eq!(got.unwrap().rgba, out(), "{line}");
            }
            "denoise" => {
                let how = word("how").unwrap_or_default();
                let mut io = Io { how: how.clone(), data: bytes(case.get("data")), calls: Vec::new() };
                let mut api = Module { fails: how == "fails", calls: Vec::new() };
                let got = texture_denoise(case.get("input").unwrap(), &mut io, &mut api, None).unwrap();
                assert_eq!(Some(got.output), word("output"), "{line}");
                assert_eq!(got.asset, word("asset"), "{line}");
                let calls: Vec<Value> = api.calls.into_iter().chain(io.calls).collect();
                assert_eq!(Value::Arr(calls).write(), case.get("calls").unwrap().write(), "{line}");
            }
            other => panic!("an unknown case {other}"),
        }
        count += 1;
    }
    assert_eq!(count, 62);
}
