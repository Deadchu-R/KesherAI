//! `image_ops` against `image-ops.ts`: pictures are compared by size and pixels, not by their encoded bytes.

use kesher_base::json::Value;
use kesher_tools::image_ops::{check_rect, crop_image, image_size, rect_mask_png, resize_image, rotate_image, version_meta};
use kesher_tools::pictures::decode;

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

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn obj(fields: &[(&str, f64)]) -> Value {
    Value::Obj(fields.iter().map(|&(k, v)| (k.to_string(), Value::number(v))).collect())
}

fn error(said: String) -> Value {
    Value::Obj(vec![("error".into(), Value::text(said))])
}

fn same_pixels(file: &[u8], want: &Value, line: &str) {
    let got = decode(file).unwrap();
    assert_eq!((Some(f64::from(got.width)), Some(f64::from(got.height))), (num(want, "width"), num(want, "height")), "{line}");
    assert_eq!(got.rgba, bytes(want.get("rgba")), "{line}");
}

#[test]
fn matches_the_golden_cases() {
    let mut count = 0;
    for line in include_str!("../../kesher-core/tests/fixtures/image_ops.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let want = case.get("out").unwrap();
        let size_of = |v: Option<&Value>| v.and_then(|s| Some((num(s, "width")? as u32, num(s, "height")? as u32)));
        match case.get("kind").and_then(Value::as_str).unwrap() {
            "size" => {
                let got = image_size(&bytes(case.get("file")));
                let got = got.map_or(Value::Null, |(w, h)| obj(&[("width", f64::from(w)), ("height", f64::from(h))]));
                assert_eq!(got.write(), want.write(), "{line}");
            }
            "meta" => {
                let meta = case.get("meta").filter(|m| !matches!(m, Value::Null));
                assert_eq!(version_meta("a1", meta, "crop").write(), want.write(), "{line}");
            }
            "rect" => {
                let got = match check_rect(case.get("rect").unwrap(), size_of(case.get("size"))) {
                    Ok(r) => Value::Obj(vec![("ok".into(), obj(&[("x", r.x), ("y", r.y), ("width", r.width), ("height", r.height)]))]),
                    Err(said) => error(said),
                };
                assert_eq!(got.write(), want.write(), "{line}");
            }
            "resize" => {
                let o = case.get("o").unwrap();
                let keep = matches!(o.get("keep"), Some(Value::Bool(true)));
                let got = match resize_image(&bytes(case.get("file")), num(o, "width"), num(o, "height"), keep) {
                    Ok(file) => {
                        let (w, h) = image_size(&file).unwrap();
                        obj(&[("width", f64::from(w)), ("height", f64::from(h))])
                    }
                    Err(said) => error(said),
                };
                assert_eq!(got.write(), want.write(), "{line}");
            }
            "crop" => {
                let r = check_rect(case.get("rect").unwrap(), None).unwrap();
                same_pixels(&crop_image(&bytes(case.get("file")), r).unwrap(), want, line);
            }
            "rotate" => match rotate_image(&bytes(case.get("file")), num(&case, "degrees").unwrap()) {
                Ok(file) => same_pixels(&file, want, line),
                Err(said) => assert_eq!(error(said).write(), want.write(), "{line}"),
            },
            "mask" => {
                let r = check_rect(case.get("rect").unwrap(), None).unwrap();
                let (w, h) = (num(&case, "width").unwrap() as u32, num(&case, "height").unwrap() as u32);
                same_pixels(&rect_mask_png(w, h, r).unwrap(), want, line);
            }
            other => panic!("an unknown case {other}"),
        }
        count += 1;
    }
    assert!(count >= 70, "{count}");
}
