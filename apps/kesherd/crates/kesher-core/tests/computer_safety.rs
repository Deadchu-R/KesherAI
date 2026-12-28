//! MC3.2: computer control's safety rules answer as the TypeScript does (tools/identity/fixtures/computer-safety.ts
//! writes the fixture; made-up data only).

mod golden;

use kesher_core::computer_safety as s;
use kesher_core::json::Value;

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

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn pair(v: &Value) -> (&str, &str) {
    let Value::Arr(items) = v else { panic!("a pair") };
    (items[0].as_str().expect("text"), items[1].as_str().expect("text"))
}

fn kind(v: &s::Verdict) -> (&str, Option<&str>) {
    match v {
        s::Verdict::Ok => ("ok", None),
        s::Verdict::Ask(reason) => ("ask", Some(reason)),
        s::Verdict::Never(reason) => ("never", Some(reason)),
    }
}

fn lists(n: &str) -> Value {
    let app = match s::app_kind(n) {
        s::AppKind::Full => "full",
        s::AppKind::ViewOnly => "view-only",
        s::AppKind::ClickOnly => "click-only",
    };
    let invoke = s::Target { app: "notepad", title: "x", element: Some(s::Element { name: Some(n), password: false }), keys: None };
    let mouse = s::Target { app: n, title: "x", ..Default::default() };
    let mut out = vec![Value::text(app)];
    out.extend(
        [s::is_sensitive_window(n), s::is_secure_window(n, ""), s::is_secure_window("", n), s::is_system_settings(n, "x"), s::is_system_settings("explorer", n), s::is_own_app(n), s::is_nav_key(n), s::deletes_files("delete", n)]
            .map(Value::Bool),
    );
    out.push(Value::text(kind(&s::uia_verdict(s::Action::Invoke, &invoke)).0));
    out.push(Value::text(kind(&s::uia_verdict(s::Action::Mouse, &mouse)).0));
    Value::Arr(out)
}

fn verdict(i: &Value) -> Value {
    let action = match text(i, "action").expect("action") {
        "read" => s::Action::Read,
        "invoke" => s::Action::Invoke,
        "set_value" => s::Action::SetValue,
        "key" => s::Action::Key,
        "mouse" => s::Action::Mouse,
        "focus" => s::Action::Focus,
        "move" => s::Action::Move,
        other => panic!("unknown action: {other}"),
    };
    let element = i.get("element").map(|e| s::Element { name: text(e, "name"), password: e.get("password") == Some(&Value::Bool(true)) });
    let target = s::Target { app: text(i, "app").expect("app"), title: text(i, "title").expect("title"), element, keys: text(i, "keys") };
    let made = s::uia_verdict(action, &target);
    let (kind, reason) = kind(&made);
    let mut members = vec![("kind", Value::text(kind))];
    members.extend(reason.map(|r| ("reason", Value::text(r))));
    object(members)
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("computer-safety");
    assert!(cases.len() > 4000, "{}", cases.len());
    for (line, case) in &cases {
        let case = unmarked(case);
        let i = case.get("i").expect("in");
        let out = case.get("o").expect("out");
        let said = || i.as_str().expect("text");
        let made = match text(&case, "fn").expect("fn") {
            "lists" => lists(said()),
            "verdict" => verdict(i),
            "deletes" => Value::Bool(s::deletes_files(pair(i).0, pair(i).1)),
            "vk" => match s::keys_to_vk(said()) {
                Ok(keys) => object(vec![("keys", Value::Arr(keys.iter().map(|k| Value::Arr(vec![Value::number(k.vk.into()), Value::Bool(k.ext)])).collect()))]),
                Err(error) => object(vec![("error", Value::text(error))]),
            },
            "hint" => s::injection_hint(said()).map_or(Value::Null, Value::text),
            "content" => Value::text(s::app_content(pair(i).0, pair(i).1)),
            "clipboard" => Value::Arr(vec![Value::text(s::CLIPBOARD_ASK_READ), Value::text(s::CLIPBOARD_ASK_WRITE)]),
            other => panic!("unknown: {other}"),
        };
        assert_eq!(made.write(), out.write(), "{line}");
    }
}
