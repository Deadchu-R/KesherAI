use kesher_base::json::Value;
use kesher_core::fit_print::{parse_fit, parse_fit_print};

#[test]
fn fit_print_matches_typescript() {
    for line in include_str!("fixtures/fit_print.jsonl").lines() {
        let case = Value::parse(line).expect("fixture case");
        let field = |name| case.get(name).expect(name);
        let string = |name| field(name).as_str().expect(name);
        let stdout = string("stdout");
        let actual = match string("op") {
            "parseFit" => parse_fit(string("log"), stdout, field("ms").as_f64().expect("ms")),
            "parseFitPrint" => parse_fit_print(stdout),
            op => panic!("unknown operation {op}"),
        };
        // Compare the original JSON to preserve key order and any escaped lone surrogate.
        let (_, expected) = line.split_once(",\"expected\":").expect("expected JSON");
        assert_eq!(actual, expected.strip_suffix('}').unwrap(), "{}", string("name"));
    }
}

/// Not in the fixture: every fixture must round-trip through `json::Value`, which holds no lone surrogate.
#[test]
fn an_error_cut_inside_a_pair_keeps_the_first_half() {
    let head = format!("error: {}", "א".repeat(292));
    let plan = parse_fit(&format!("{head}🙂"), "", 1.0);
    assert!(plan.ends_with(&format!("\"error\":\"{head}\\ud83d\"}}")), "{plan}");
}
