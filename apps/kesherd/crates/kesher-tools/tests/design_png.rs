use kesher_base::json::Value;
use kesher_tools::design_png::{decode_png, shots_differ};

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/design_png.jsonl");

fn parse(text: &str) -> Value {
    Value::parse(text).unwrap()
}

fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or_default()
}

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.into(), value)).collect())
}

fn decode_base64(text: &str) -> Vec<u8> {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = Vec::new();
    let mut held: u32 = 0;
    let mut bits = 0;
    for &byte in text.as_bytes() {
        if byte == b'=' {
            break;
        }
        let value = TABLE.iter().position(|&c| c == byte).unwrap_or(0) as u32;
        held = (held << 6) | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((held >> bits) as u8);
        }
    }
    out
}

#[test]
fn design_png_matches_typescript() {
    assert!(!FIXTURE.is_empty());
    for (index, line) in FIXTURE.lines().enumerate() {
        let case = parse(line);
        let input = field(&case, "in");
        let kind = string(&case, "fn");
        let actual = match kind {
            "decodePng" => match decode_png(&decode_base64(string(input, "png"))) {
                Ok(pixels) => object([
                    ("w", Value::number(f64::from(pixels.w))),
                    ("h", Value::number(f64::from(pixels.h))),
                    ("ch", Value::number(f64::from(pixels.ch))),
                    ("data", Value::Arr(pixels.data.iter().map(|b| Value::number(f64::from(*b))).collect())),
                ]),
                Err(error) => object([("error", Value::text(error))]),
            },
            "shotsDiffer" => Value::Bool(shots_differ(
                &decode_base64(string(input, "a")),
                &decode_base64(string(input, "b")),
                field(input, "tolerance").as_f64().unwrap_or(48.0) as u32,
            )),
            _ => panic!("unknown case kind {kind}"),
        };
        assert_eq!(actual.write(), field(&case, "out").write(), "{kind} case {}", index + 1);
    }
}
