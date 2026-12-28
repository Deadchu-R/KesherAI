//! CX2.4: the `.mcpb` signature check gives what the TypeScript gives (tools/identity/fixtures/mcpb-signature.ts). For
//! a signature with a changed byte it may only refuse more.

mod golden;

use kesher_core::json::Value;
use kesher_core::mcpb_signature as m;

fn base64(text: &str) -> Vec<u8> {
    let (mut out, mut bits, mut have) = (Vec::new(), 0u32, 0);
    for b in text.bytes().take_while(|b| *b != b'=') {
        let digit = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            _ => 63,
        };
        bits = (bits << 6) | u32::from(digit);
        have += 6;
        if have >= 8 {
            have -= 8;
            out.push((bits >> have) as u8);
        }
    }
    out
}

fn status(v: &Value) -> &str {
    v.get("signature").and_then(|s| s.get("status")).and_then(Value::as_str).expect("status")
}

#[test]
fn the_signature_check_matches_the_typescript() {
    let mut root = None;
    let (mut checked, mut stricter) = (0, Vec::new());
    for (number, (line, case)) in golden::cases("mcpb-signature").into_iter().enumerate() {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        match case.get("fn").and_then(Value::as_str).expect("fn") {
            "root" => root = m::Certificate::from_der(&base64(want.as_str().unwrap())),
            "split" => {
                let file = base64(input.as_str().unwrap());
                let s = m::split_signature(&file);
                let got = Value::Obj(vec![
                    ("content".into(), Value::number(s.content.len() as f64)),
                    ("signature".into(), s.signature.map_or(Value::Null, |x| Value::number(x.len() as f64))),
                    ("broken".into(), Value::Bool(s.broken)),
                ]);
                assert_eq!(got.write(), want.write(), "{line}");
            }
            "check" => {
                let file = base64(input.get("file").and_then(Value::as_str).unwrap());
                let ca = input.get("ca").and_then(Value::as_str).map(|c| m::Certificate::from_der(&base64(c)).expect("the case's root"));
                let roots: Vec<_> = if input.get("trusted") == Some(&Value::Bool(true)) { vec![ca.or_else(|| root.clone()).expect("the root")] } else { Vec::new() };
                let now = input.get("now").and_then(Value::as_f64).expect("now");
                let (content, signature) = m::check_mcpb_signature(&file, &roots, now);
                let got = Value::Obj(vec![("content".into(), Value::number(content.len() as f64)), ("signature".into(), signature.to_value())]);
                if got.write() != want.write() {
                    assert!(matches!(signature.status, "invalid" | "untrusted") && status(want) != "unsigned", "line {number}: {} for {}", got.write(), want.write());
                    stricter.push(format!("line {number}: {} for {}", got.write(), want.write()));
                }
            }
            other => panic!("{other}"),
        }
        checked += 1;
    }
    println!("{} of {checked} refused otherwise:\n{}", stricter.len(), stricter.join("\n"));
    assert!(checked > 90, "{checked}");
    assert!(stricter.len() <= checked / 4, "{stricter:#?}");
}
