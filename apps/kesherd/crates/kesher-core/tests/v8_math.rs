//! `v8_math` answers bit for bit as Node's `Math` does (tools/identity/fixtures/v8-math.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::v8_math::*;

#[test]
fn the_answers_are_those_of_v8() {
    let mut wrong = Vec::new();
    let mut seen = 0;
    for (_, line) in golden::cases("v8-math") {
        let name = line.get("fn").and_then(Value::as_str).expect("fn");
        let cases = line.get("cases").and_then(Value::as_str).expect("cases");
        let mut count = 0;
        for case in cases.split(',') {
            let v: Vec<f64> = case.split(' ').map(|h| f64::from_bits(u64::from_str_radix(h, 16).expect("bits"))).collect();
            let got = match (name, v.len()) {
                ("sin", 2) => sin(v[0]),
                ("cos", 2) => cos(v[0]),
                ("atan", 2) => atan(v[0]),
                ("asin", 2) => asin(v[0]),
                ("acos", 2) => acos(v[0]),
                ("exp", 2) => exp(v[0]),
                ("ln", 2) => ln(v[0]),
                ("log2", 2) => log2(v[0]),
                ("atan2", 3) => atan2(v[0], v[1]),
                ("pow", 3) => pow(v[0], v[1]),
                _ => panic!("unknown function {name}"),
            };
            let want = v[v.len() - 1];
            // Which NaN is made differs between processors; JavaScript has one.
            if got.to_bits() != want.to_bits() && !(got.is_nan() && want.is_nan()) {
                wrong.push(format!("{name}({:?}): rust {got:e} {:016x}, v8 {want:e} {:016x}", &v[..v.len() - 1], got.to_bits(), want.to_bits()));
            }
            count += 1;
        }
        assert!(count > 500, "{name}: only {count} cases");
        seen += 1;
    }
    assert_eq!(seen, 10);
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(12).cloned().collect::<Vec<_>>().join("\n"));
}
