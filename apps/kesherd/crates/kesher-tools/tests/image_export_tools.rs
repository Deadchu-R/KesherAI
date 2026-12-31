//! `image_export_tools` against `image-export-tools.ts`: the answers, the sizes written and the lossless pixels.

use std::path::Path;

use kesher_base::json::Value;
use kesher_tools::image_export_tools::{EXPORT_IMAGE_NOTE, ExportApi, export_image, export_image_tool, render_export};
use kesher_tools::image_tools::{ImageToolIo, Inpaint, Source};
use kesher_tools::pictures::decode;

const ID: &str = "01234567-89ab-cdef-0123-456789abcdef";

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

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(k, v)| (k.to_string(), v.clone())).collect())
}

fn preset(id: &str, w: f64, h: f64, format: &str) -> Value {
    let number = Value::number;
    obj(&[("id", Value::text(id)), ("en", Value::text(format!("The {id}"))), ("w", number(w)), ("h", number(h)), ("fit", Value::text("contain")), ("format", Value::text(format)), ("quality", number(90.0))])
}

fn word<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The made-up module of the TypeScript test.
struct Module;

impl ExportApi for Module {
    fn presets(&self) -> Vec<Value> {
        vec![preset("sq", 8.0, 8.0, "png"), preset("wide", 12.0, 6.0, "jpg"), preset("web", 6.0, 6.0, "webp")]
    }
    fn max_presets(&self) -> usize {
        12
    }
    fn clean_preset_ids(&self, asked: &[Value]) -> Vec<String> {
        asked.iter().filter_map(Value::as_str).filter(|id| self.presets().iter().any(|p| word(p, "id") == *id)).map(str::to_owned).collect()
    }
    fn clean_custom_presets(&self, list: Option<&Value>, room: usize) -> Vec<Value> {
        let Some(Value::Arr(list)) = list else { return Vec::new() };
        (0..list.len()).map(|i| preset(&format!("own-{}", room + i), 5.0, 4.0, "png")).collect()
    }
    fn preset_by_id(&self, id: &str) -> Value {
        self.presets().into_iter().find(|p| word(p, "id") == id).unwrap()
    }
    fn with_quality(&self, mut preset: Value, quality: Option<&Value>) -> Value {
        if let (Value::Obj(fields), Some(q @ Value::Num(_))) = (&mut preset, quality) {
            fields.iter_mut().find(|f| f.0 == "quality").unwrap().1 = q.clone();
        }
        preset
    }
    fn plan_export(&self, width: u32, height: u32, p: &Value) -> Value {
        let of = |key: &str| p.get(key).and_then(Value::as_f64).unwrap();
        let (w, h, n) = (of("w"), of("h"), Value::number);
        obj(&[("w", n(w)), ("h", n(h)), ("sx", n(1.0)), ("sy", n(0.0)), ("sw", n(f64::from(width) - 1.0)), ("sh", n(f64::from(height))), ("dx", n(1.0)), ("dy", n(1.0)), ("dw", n(w - 2.0)), ("dh", n(h - 2.0)), ("pad", Value::Bool(true))])
    }
    fn preset_file_name(&self, base: &str, p: &Value) -> String {
        format!("{base}@{}.{}", word(p, "id"), word(p, "format"))
    }
    fn mime_of(&self, format: &str) -> String {
        format!("image/{}", if format == "jpg" { "jpeg" } else { format })
    }
}

struct Io {
    how: String,
    data: Vec<u8>,
    calls: Vec<Value>,
    saved: usize,
}

impl ImageToolIo for Io {
    fn load(&mut self, reference: &str, _: Option<&Path>) -> Option<Source> {
        if reference == "big" {
            return Some(Source { data: Vec::new(), mime_type: "image/png".into(), parent: None, too_big: true });
        }
        let parent = (self.how != "file").then(|| (ID.to_string(), None));
        (reference == ID || reference.ends_with(".png")).then(|| Source { data: self.data.clone(), mime_type: "image/png".into(), parent, too_big: false })
    }
    fn save(&mut self, data: &[u8], mime_type: &str, meta: Value, _: Option<&str>) -> Result<String, String> {
        let p = decode(data)?;
        let mut shape: Vec<Value> = [p.width, p.height].map(|n| Value::number(f64::from(n))).to_vec();
        if mime_type == "image/png" {
            shape.extend(p.rgba.iter().map(|&b| Value::number(f64::from(b))));
        }
        self.calls.push(Value::Arr(vec![Value::text("save"), Value::text(mime_type), meta, Value::Arr(shape)]));
        self.saved += 1;
        Ok(format!("new-{}", self.saved))
    }
    fn inpaint(&mut self, _: Inpaint<'_>) -> Result<Option<(Vec<u8>, String, String)>, String> {
        unreachable!()
    }
}

#[test]
fn matches_the_golden_cases() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/image_export_tools.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        if word(&case, "kind") == "spec" {
            let tool = export_image_tool().unwrap();
            let spec = case.get("spec").unwrap();
            assert_eq!(word(&case, "note"), EXPORT_IMAGE_NOTE);
            assert_eq!(tool.risk, word(&case, "risk"));
            assert_eq!(tool.spec.description, word(spec, "description"));
            assert_eq!(tool.spec.input_schema.write(), spec.get("inputSchema").unwrap().write());
        } else {
            let how = word(&case, "how").to_string();
            let mut io = Io { how: how.clone(), data: bytes(case.get("data")), calls: Vec::new(), saved: 0 };
            let mut render = |source: &[u8], plan: &Value, preset: &Value, background: &str| {
                if how == "fails" { Err("the encoder stopped".to_string()) } else { render_export(source, plan, preset, background) }
            };
            let got = export_image(case.get("input").unwrap(), &mut io, &Module, &mut render, None).unwrap();
            assert_eq!(got.output, word(&case, "output"), "{line}");
            assert_eq!(Value::Arr(got.assets.iter().map(Value::text).collect()).write(), case.get("assets").unwrap().write(), "{line}");
            assert_eq!(Value::Arr(io.calls).write(), case.get("calls").unwrap().write(), "{line}");
        }
        count += 1;
    }
    assert_eq!(count, 15);
}
