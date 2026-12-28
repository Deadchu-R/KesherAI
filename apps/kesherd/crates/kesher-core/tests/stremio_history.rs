//! SD6.6: the Stremio and Trakt calls send and answer what the TypeScript does (tools/identity/fixtures/
//! stremio-history.ts writes the fixture; made-up accounts only, nothing is sent).

mod golden;

use kesher_core::json::Value;
use kesher_core::stremio_history as s;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(a) => a,
        _ => panic!("not a list"),
    }
}

fn of<'a>(v: &'a Value, k: &str) -> &'a Value {
    v.get(k).unwrap_or_else(|| panic!("no {k}"))
}

fn text(v: &Value) -> &str {
    v.as_str().expect("text")
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn app(v: &Value) -> s::TraktApp {
    s::TraktApp { client_id: text(of(v, "clientId")).to_string(), client_secret: text(of(v, "clientSecret")).to_string() }
}

fn call(input: &Value) -> (Value, Value) {
    let mut answers = items(of(input, "answers")).iter();
    let mut sent = Vec::new();
    let mut send = |r: &s::Request| {
        let headers = r.headers.iter().map(|(k, v)| Value::Arr(vec![Value::text(*k), Value::text(v.as_str())])).collect();
        sent.push(obj(vec![
            ("post", Value::Bool(r.post)),
            ("url", Value::text(r.url.as_str())),
            ("headers", Value::Arr(headers)),
            ("body", r.body.as_deref().map_or(Value::Null, Value::text)),
        ]));
        match answers.next() {
            Some(Value::Arr(a)) => Ok((a[0].as_f64().unwrap() as u16, text(&a[1]).to_string())),
            _ => Err("offline".to_string()),
        }
    };
    let args = items(of(input, "args"));
    let arg = |n: usize| text(&args[n]);
    let got: Result<Value, s::Fail> = match text(of(input, "fn")) {
        "stremioLinkStart" => s::link_start(&mut send).map(|(code, link)| obj(vec![("code", Value::Str(code)), ("link", Value::Str(link))])),
        "stremioLinkRead" => s::link_read(&mut send, arg(0)).map(|k| k.map_or(Value::Null, Value::Str)),
        "stremioLogin" => s::login(&mut send, arg(0), arg(1)).map(Value::Str),
        "stremioEmail" => Ok(Value::Str(s::account_email(&mut send, arg(0)))),
        "stremioLogout" => {
            s::logout(&mut send, arg(0));
            Ok(Value::Null)
        }
        "stremioLibrary" => s::library(&mut send, arg(0)).map(Value::Arr),
        "traktStart" => s::trakt_start(&mut send, &app(&args[0])),
        "traktPoll" => s::trakt_poll(&mut send, &app(&args[0]), arg(1)).map(|p| match p {
            s::Poll::Token(token) => obj(vec![("token", token)]),
            s::Poll::Wait => Value::text("wait"),
            s::Poll::Gone => Value::text("gone"),
        }),
        "traktLibrary" => s::trakt_library(&mut send, &app(&args[0]), arg(1)).map(Value::Arr),
        other => panic!("unknown call {other}"),
    };
    let result = match got {
        Ok(v) => obj(vec![("ok", v)]),
        Err(e) => match e.status {
            Some(status) => obj(vec![("error", Value::Str(e.message)), ("status", Value::number(status.into()))]),
            None => obj(vec![("error", Value::Null), ("status", Value::Null)]),
        },
    };
    (Value::Arr(sent), result)
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("stremio-history") {
        let input = of(&case, "in");
        let want = of(&case, "out");
        let (got, want) = match text(of(&case, "fn")) {
            "call" => {
                let (sent, result) = call(input);
                let mut want_sent = items(of(want, "sent")).to_vec();
                // The TypeScript asks Trakt's three at once; here the first failure stops the rest.
                if text(of(input, "fn")) == "traktLibrary" && result.get("error").is_some() {
                    want_sent.truncate(items(&sent).len());
                }
                (obj(vec![("sent", sent), ("result", result)]), obj(vec![("sent", Value::Arr(want_sent)), ("result", of(want, "result").clone())]))
            }
            "watched" => (Value::Arr(s::watched(input)), want.clone()),
            "app" => {
                let got = match s::trakt_app(input) {
                    Ok(a) => obj(vec![("clientId", Value::Str(a.client_id)), ("clientSecret", Value::Str(a.client_secret))]),
                    Err(e) => obj(vec![("error", Value::Str(e.message))]),
                };
                (got, want.clone())
            }
            "entries" => (Value::Arr(s::trakt_entries(&items(input)[0], &items(input)[1])), want.clone()),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    assert!(checked > 70, "{checked}");
}

#[test]
fn a_header_is_never_split() {
    let app = s::TraktApp { client_id: "id".to_string(), client_secret: "secret".to_string() };
    let mut send = |_: &s::Request| -> Result<(u16, String), String> { panic!("nothing is sent") };
    assert!(s::trakt_library(&mut send, &app, "token\r\nx: y").is_err());
}
