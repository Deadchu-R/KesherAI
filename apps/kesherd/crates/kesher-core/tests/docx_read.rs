//! R224: the reading half of docx-io.ts gives what the TypeScript gives (packages/core/src/docx-read.identity.test.ts
//! writes the fixture; made-up data only).

mod golden;

use std::path::PathBuf;

use kesher_core::docx_read as d;
use kesher_core::json::Value;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn base64(s: &str) -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => break,
        };
        bits = (bits << 6) | u32::from(v);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
            bits &= (1 << have) - 1;
        }
    }
    out
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2).map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).unwrap()).collect()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn failure(e: &d::DocxError) -> Value {
    object(vec![("status", Value::number(f64::from(e.status))), ("message", Value::Str(e.message.clone()))])
}

fn answer(function: &str, i: &Value) -> Value {
    match function {
        "constants" => object(vec![("maxDocxBytes", Value::number(d::MAX_DOCX_BYTES as f64)), ("docxMime", Value::text(d::DOCX_MIME))]),
        "docxToMarkdown" => {
            let mut saved: Vec<(String, usize)> = Vec::new();
            let result = d::docx_to_markdown(&base64(&text(i, "docx")), &mut |data: &[u8], mime: &str| {
                saved.push((mime.to_string(), data.len()));
                format!("asset-{}", saved.len())
            });
            match result {
                Ok(md) => {
                    let saved = saved.iter().map(|(m, n)| Value::Arr(vec![Value::text(m.as_str()), Value::number(*n as f64)])).collect();
                    object(vec![("md", Value::Str(md)), ("saved", Value::Arr(saved))])
                }
                Err(e) => failure(&e),
            }
        }
        "docxLossyFeatures" => Value::Arr(d::docx_lossy_features(&base64(&text(i, "docx"))).into_iter().map(Value::Str).collect()),
        "isRtlText" => Value::Bool(d::is_rtl_text(&text(i, "text"))),
        "imageInfo" => d::image_info(&unhex(&text(i, "hex"))).map_or(Value::Null, |m| {
            let (width, height) = (("width", Value::number(f64::from(m.width))), ("height", Value::number(f64::from(m.height))));
            // The TypeScript names a JPEG's height first.
            object(vec![("type", Value::text(m.kind))].into_iter().chain(if m.kind == "jpg" { [height, width] } else { [width, height] }).collect())
        }),
        "dataUrlImage" => d::data_url_image(&text(i, "src")).map_or(Value::Null, |m| object(vec![("hex", Value::Str(hex(&m.data))), ("mimeType", Value::Str(m.mime_type))])),
        "guardDocxPath" => {
            let roots: Vec<PathBuf> = match i.get("roots") {
                Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(PathBuf::from).collect(),
                _ => Vec::new(),
            };
            match d::guard_docx_path(&text(i, "path"), &roots) {
                Ok(_) => object(vec![("ok", Value::Bool(true))]),
                Err(e) => failure(&e),
            }
        }
        other => panic!("{other}"),
    }
}

#[test]
fn the_reading_half_matches_the_typescript() {
    let (mut wrong, mut count) = (Vec::new(), 0);
    for (line, case) in golden::cases("docx_read") {
        count += 1;
        let got = answer(&text(&case, "fn"), case.get("in").unwrap()).write();
        if got != case.get("out").unwrap().write() {
            let shown: String = line.chars().take(300).collect();
            wrong.push(format!("{shown}\n  got {got}"));
        }
    }
    assert!(count > 90);
    assert!(wrong.is_empty(), "{} differ, first:\n{}", wrong.len(), wrong[..wrong.len().min(4)].join("\n"));
}

#[test]
fn a_path_inside_an_allowed_folder_is_given_back() {
    let root = std::env::temp_dir();
    let file = root.join("kesher-docx-read-never-written.docx");
    let got = d::guard_docx_path(file.to_str().unwrap(), &[PathBuf::from("/no/such/root"), root]).unwrap();
    assert!(got.ends_with("kesher-docx-read-never-written.docx"));
}
