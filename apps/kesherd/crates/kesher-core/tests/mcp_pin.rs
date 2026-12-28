//! CX1.2: MCP tool-list pinning gives what the TypeScript gives (tools/identity/fixtures/mcp-pin.ts writes the fixture;
//! made-up data only), and a list it cannot hash stays blocked.

mod golden;

use kesher_core::json::Value;
use kesher_core::mcp_pin as p;

/// The fixture's text with its `⟂hex;` marks turned back into the characters.
fn hidden(s: &str) -> String {
    let mut parts = s.split('⟂');
    let mut out = parts.next().unwrap_or_default().to_string();
    for part in parts {
        let (hex, rest) = part.split_once(';').expect("a mark");
        out.push(char::from_u32(u32::from_str_radix(hex, 16).expect("hex")).expect("a character"));
        out.push_str(rest);
    }
    out
}

fn unmarked(v: &Value) -> Value {
    match v {
        Value::Str(s) => Value::Str(hidden(s)),
        Value::Arr(items) => Value::Arr(items.iter().map(unmarked).collect()),
        Value::Obj(m) => Value::Obj(m.iter().map(|(k, v)| (k.clone(), unmarked(v))).collect()),
        other => other.clone(),
    }
}

fn texts(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn pin(pin: &p::McpPin) -> Value {
    object(vec![("sha256", Value::text(pin.sha256.as_str())), ("at", Value::number(pin.at)), ("tools", texts(&pin.tools))])
}

fn check(check: p::PinCheck) -> Value {
    let state = |s: &str| ("state", Value::text(s));
    match check {
        p::PinCheck::New => object(vec![state("new")]),
        p::PinCheck::Same => object(vec![state("same")]),
        p::PinCheck::Changed { added, removed } => object(vec![state("changed"), ("added", texts(&added)), ("removed", texts(&removed))]),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("mcp-pin");
    assert!(cases.len() > 300, "{}", cases.len());
    for (line, case) in &cases {
        let case = unmarked(case);
        let i = case.get("i").and_then(Value::as_str).expect("in");
        let out = case.get("o").expect("out");
        let made = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "strip" => Value::Arr(vec![Value::text(p::strip_invisible(i)), Value::text(p::strip_tag_chars(i)), Value::Bool(p::has_tag_chars(i))]),
            "sha" => Value::text(p::tools_sha256(i).expect("a hash")),
            // Compared as values: the TypeScript's text may escape what a Rust string holds as U+FFFD.
            "clean" => {
                let want = Value::parse(out.as_str().expect("text")).expect("JSON");
                assert_eq!(p::clean_schema(&Value::parse(i).expect("JSON")).write(), want.write(), "{line}");
                continue;
            }
            "pin" => pin(&p::make_pin(i, 1_727_000_000_000.0).expect("a pin")),
            "new" => check(p::check_pin(None, i)),
            "check" => {
                let Some(Value::Arr(both)) = Value::parse(i) else { panic!("{line}") };
                let pinned = p::make_pin(both[0].as_str().expect("text"), 1.0).expect("a pin");
                check(p::check_pin(Some(&pinned), both[1].as_str().expect("text")))
            }
            other => panic!("unknown: {other}"),
        };
        assert_eq!(made.write(), out.write(), "{line}");
    }
}

#[test]
fn a_list_that_cannot_be_hashed_is_never_new_or_same() {
    let changed = p::PinCheck::Changed { added: Vec::new(), removed: Vec::new() };
    let fine = r#"[{"name":"read","description":"\ud83d\ude42 \\ud800"}]"#;
    let pin = p::make_pin(fine, 1.0).expect("a pair and an escaped backslash are whole");
    assert_eq!(p::check_pin(Some(&pin), fine), p::PinCheck::Same);
    let deep = format!(r#"[{{"name":"a","inputSchema":{}{}}}]"#, "[".repeat(200), "]".repeat(200));
    let unreadable = [
        r#"[{"name":"read","description":"\ud800"}]"#,
        r#"[{"name":"read","description":"\udc00"}]"#,
        r#"[{"name":"read","description":"\ud800x\udc00"}]"#,
        r#"[{"name":"read","description":"\ud800\ud800\udc00"}]"#,
        r#"[{"name":1}]"#,
        r#"[{}]"#,
        r#"[null]"#,
        r#"{"name":"read"}"#,
        "not JSON",
        &deep,
    ];
    for list in unreadable {
        assert_eq!(p::tools_sha256(list), None, "{list}");
        assert_eq!(p::make_pin(list, 1.0), None, "{list}");
        assert_eq!(p::check_pin(None, list), changed, "{list}");
        assert_eq!(p::check_pin(Some(&pin), list), changed, "{list}");
    }
}
