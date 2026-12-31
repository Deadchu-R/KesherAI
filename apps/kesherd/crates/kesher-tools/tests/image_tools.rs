//! `image_tools` against `image-tools.ts`: the answers, and what is asked of loading, saving and repainting.

use std::fs;
use std::path::Path;

use kesher_base::json::Value;
use kesher_tools::image_tools::{EDIT_OPS, ImageToolIo, Inpaint, Source, edit_image, edit_image_tool, is_asset_id, load_file};
use kesher_tools::pictures::size;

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

struct Fake {
    how: String,
    data: Vec<u8>,
    calls: Vec<Value>,
}

fn call(items: Vec<Value>) -> Value {
    Value::Arr(items)
}

impl ImageToolIo for Fake {
    fn load(&mut self, reference: &str, _: Option<&Path>) -> Option<Source> {
        self.calls.push(call(vec![Value::text("load"), Value::text(reference)]));
        if reference == "big" {
            return Some(Source { data: Vec::new(), mime_type: "image/png".into(), parent: None, too_big: true });
        }
        if reference != ID {
            return None;
        }
        let meta = Value::parse(r#"{"version":2,"prompt":"חתול"}"#).unwrap();
        let mime = if self.how == "jpeg" { "image/jpeg" } else { "image/png" };
        let parent = (self.how != "file").then(|| (ID.to_string(), Some(meta)));
        Some(Source { data: self.data.clone(), mime_type: mime.into(), parent, too_big: false })
    }
    fn save(&mut self, data: &[u8], mime_type: &str, meta: Value, source_model: Option<&str>) -> Result<String, String> {
        let format = if data.starts_with(&[0xff, 0xd8]) { "jpeg" } else { "png" };
        let shape = size(data).map_or(Value::Null, |(w, h)| call(vec![Value::text(format), Value::number(f64::from(w)), Value::number(f64::from(h))]));
        let model = source_model.map_or(Value::Null, Value::text);
        self.calls.push(call(vec![Value::text("save"), Value::text(mime_type), meta, model, shape]));
        Ok("new-id".into())
    }
    fn inpaint(&mut self, r: Inpaint<'_>) -> Result<Option<(Vec<u8>, String, String)>, String> {
        if self.how == "noinpaint" {
            return Ok(None);
        }
        self.calls.push(call(vec![Value::text("inpaint"), Value::text(r.prompt), Value::number(f64::from(r.width)), Value::number(f64::from(r.height))]));
        if self.how == "fails" {
            return Err("the model stopped".into());
        }
        Ok(Some((self.data.clone(), "image/png".into(), "local:m".into())))
    }
}

#[test]
fn matches_the_golden_cases() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/image_tools.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let word = |key: &str| case.get(key).and_then(Value::as_str).map(str::to_owned);
        if word("kind").as_deref() == Some("spec") {
            let tool = edit_image_tool().unwrap();
            let spec = case.get("spec").unwrap();
            assert_eq!(Value::Arr(EDIT_OPS.iter().map(|&o| Value::text(o)).collect()).write(), case.get("ops").unwrap().write());
            assert_eq!(Some(tool.risk), word("risk"));
            assert_eq!(Some(tool.spec.name.as_str()), spec.get("name").and_then(Value::as_str));
            assert_eq!(Some(tool.spec.description.as_str()), spec.get("description").and_then(Value::as_str));
            assert_eq!(tool.spec.input_schema.write(), spec.get("inputSchema").unwrap().write());
            continue;
        }
        let mut io = Fake { how: word("how").unwrap_or_default(), data: bytes(case.get("data")), calls: Vec::new() };
        let got = edit_image(case.get("input").unwrap(), &mut io, None).unwrap();
        assert_eq!(Some(got.output), word("output"), "{line}");
        assert_eq!(got.asset, word("asset"), "{line}");
        assert_eq!(Value::Arr(io.calls).write(), case.get("calls").unwrap().write(), "{line}");
        count += 1;
    }
    assert_eq!(count, 32);
}

#[test]
fn a_file_is_read_only_from_the_chats_folder() {
    let dir = std::env::temp_dir().join(format!("kesher-image-tools-{}", std::process::id()));
    let folder = dir.join("chat");
    fs::create_dir_all(&folder).unwrap();
    fs::write(folder.join("a.JPEG"), b"x").unwrap();
    fs::write(folder.join("a.txt"), b"x").unwrap();
    fs::write(dir.join("outside.png"), b"x").unwrap();
    assert_eq!(load_file(&folder, "a.JPEG").map(|s| s.mime_type), Some("image/jpeg".into()));
    for refused in ["a.txt", "none.png", "../outside.png", "."] {
        assert!(load_file(&folder, refused).is_none(), "{refused}");
    }
    assert!(is_asset_id(ID) && !is_asset_id("A1234567-89ab-cdef-0123-456789abcdef") && !is_asset_id("a.png"));
    fs::remove_dir_all(&dir).unwrap();
}
