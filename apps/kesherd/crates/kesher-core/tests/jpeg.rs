//! The JPEG encoder writes the same bytes as the TypeScript (packages/core/src/jpeg.identity.test.ts).

use kesher_base::json::Value;
use kesher_core::jpeg::{encode_jpeg, JPEG_TABLES};

fn numbers(bytes: &[u8]) -> Value {
    Value::Arr(bytes.iter().map(|&b| Value::number(f64::from(b))).collect())
}

#[test]
fn same_as_typescript() {
    let mut images = 0;
    for line in include_str!("fixtures/jpeg.jsonl").lines() {
        let case = Value::parse(line).expect("a JSON line");
        let out = case.get("out").expect("out");
        let Some(input) = case.get("in").filter(|v| **v != Value::Null) else {
            let tables = Value::Obj(vec![
                ("DC_BITS".into(), numbers(&JPEG_TABLES.dc_bits)),
                ("DC_VALS".into(), numbers(&JPEG_TABLES.dc_vals)),
                ("AC_BITS".into(), numbers(&JPEG_TABLES.ac_bits)),
                ("AC_VALS".into(), numbers(&JPEG_TABLES.ac_vals)),
            ]);
            assert_eq!(tables.write(), out.write(), "tables");
            continue;
        };
        let number = |key: &str| input.get(key).and_then(Value::as_f64);
        let Some(Value::Arr(data)) = input.get("data") else { panic!("data: {line}") };
        let data: Vec<u8> = data.iter().map(|b| b.as_f64().expect("a byte") as u8).collect();
        let size = |key: &str| number(key).expect("a size") as usize;
        let got = encode_jpeg(size("width"), size("height"), &data, number("quality"));
        let hex: String = got.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(Some(hex.as_str()), out.as_str(), "{line}");
        images += 1;
    }
    assert_eq!(images, 11);
}
