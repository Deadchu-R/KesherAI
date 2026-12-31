//! What the tests of the editor-module tools share: the made-up loading and saving, and the replay of a fixture.

use std::path::Path;

use kesher_base::json::Value;
use kesher_tools::image_tools::{Edited, ImageToolIo, Inpaint, Source};
use kesher_tools::pictures::decode;
use kesher_tools::registry::Tool;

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

pub struct Io {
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
        let mut shape: Vec<Value> = [p.width, p.height].map(|n| Value::number(f64::from(n))).to_vec();
        shape.extend(p.rgba.iter().map(|&b| Value::number(f64::from(b))));
        self.calls.push(Value::Arr(vec![Value::text("save"), Value::text(mime_type), meta, Value::Arr(shape)]));
        Ok("new-id".into())
    }
    fn inpaint(&mut self, _: Inpaint<'_>) -> Result<Option<(Vec<u8>, String, String)>, String> {
        unreachable!()
    }
}

/// Replays a fixture: the `spec` case against the tool and its note, every `run` case through `run`, which gets the
/// input, the loading, the way the case fails and the place for the module's calls.
pub fn replay(fixture: &str, tool: Tool, note: &str, mut run: impl FnMut(&Value, &mut Io, &str, &mut Vec<Value>) -> Edited) -> usize {
    let mut count = 0;
    for line in fixture.lines() {
        let case = Value::parse(line).unwrap();
        let word = |key: &str| case.get(key).and_then(Value::as_str).map(str::to_owned);
        if word("kind").as_deref() == Some("spec") {
            let spec = case.get("spec").unwrap();
            assert_eq!(word("note").as_deref(), Some(note));
            assert_eq!(Some(tool.risk.clone()), word("risk"));
            assert_eq!(Some(tool.spec.name.as_str()), spec.get("name").and_then(Value::as_str));
            assert_eq!(Some(tool.spec.description.as_str()), spec.get("description").and_then(Value::as_str));
            assert_eq!(tool.spec.input_schema.write(), spec.get("inputSchema").unwrap().write());
        } else {
            let how = word("how").unwrap_or_default();
            let mut io = Io { how: how.clone(), data: bytes(case.get("data")), calls: Vec::new() };
            let mut calls = Vec::new();
            let got = run(case.get("input").unwrap(), &mut io, &how, &mut calls);
            // A picture that cannot be read is said in `sharp`'s words there and ours here.
            let output = if how == "junk" { got.output.split(':').next().unwrap().to_string() } else { got.output };
            assert_eq!(Some(output), word("output"), "{line}");
            assert_eq!(got.asset, word("asset"), "{line}");
            calls.append(&mut io.calls);
            assert_eq!(Value::Arr(calls).write(), case.get("calls").unwrap().write(), "{line}");
        }
        count += 1;
    }
    count
}
