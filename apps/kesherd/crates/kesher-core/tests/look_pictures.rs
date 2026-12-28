//! TO2.3: the picture search and download give what the TypeScript gives (tools/identity/fixtures/look-pictures.ts),
//! with made-up answers and no network.

mod golden;

use std::cell::RefCell;
use std::time::Duration;

use kesher_core::json::Value;
use kesher_core::look_pictures as l;

fn list(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn bytes(v: &Value) -> Vec<u8> {
    list(v).iter().map(|b| b.as_f64().unwrap() as u8).collect()
}

struct Fake<'a>(&'a [Value], RefCell<Vec<Value>>);

impl l::Fetch for Fake<'_> {
    fn get(&self, url: &str, headers: &[(&str, &str)], _: Duration, _: usize, follow: bool) -> Result<l::Answer, String> {
        let headers = headers.iter().map(|(k, v)| (k.to_string(), Value::text(*v))).collect();
        self.1.borrow_mut().push(obj(vec![("url", Value::text(url)), ("headers", Value::Obj(headers)), ("follow", Value::Bool(follow))]));
        let hit = self.0.iter().find(|a| url.contains(list(a)[0].as_str().unwrap()));
        let Some(reply) = hit.map(|a| &list(a)[1]) else { return Ok(l::Answer { status: 404, content_length: None, body: Vec::new() }) };
        let status = reply.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16;
        let content_length = reply.get("length").and_then(Value::as_str).map(str::to_string);
        let body = reply.get("bytes").map_or_else(|| reply.get("text").and_then(Value::as_str).unwrap_or_default().as_bytes().to_vec(), bytes);
        Ok(l::Answer { status, content_length, body })
    }
}

fn found(all: Vec<l::FoundPicture>) -> Value {
    Value::Arr(all.iter().map(l::FoundPicture::to_value).collect())
}

#[test]
fn the_pictures_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("look-pictures") {
        let input = case.get("in").expect("in");
        let t = |k| input.get(k).and_then(Value::as_str).unwrap();
        let on = |k| input.get(k) == Some(&Value::Bool(true));
        let answers = input.get("answers").map_or(&[][..], list);
        let fake = Fake(answers, RefCell::default());
        let called = |result: Result<Value, String>, fake: &Fake<'_>| {
            let out = match result {
                Ok(v) => obj(vec![("ok", v)]),
                Err(e) => obj(vec![("err", Value::Str(e))]),
            };
            obj(vec![("out", out), ("calls", Value::Arr(fake.1.borrow().clone()))])
        };
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "sniff" => l::sniff_picture(&bytes(input)).map_or(Value::Null, Value::text),
            "commons" => found(l::parse_commons(input)),
            "web" => found(l::parse_web_pictures(input)),
            "find" => {
                let width = input.get("width").and_then(Value::as_f64).unwrap() as u32;
                let r = l::find_pictures(t("query"), l::CommonsSearch { width, wide: on("wide"), drawings: on("drawings") }, &fake);
                called(r.map(found), &fake)
            }
            "findWeb" => called(l::find_web_pictures(t("query"), t("shape") == "wide", &fake).map(found), &fake),
            "download" => {
                let picture = l::FoundPicture { url: t("url").into(), width: 1.0, height: 1.0, page: "p".into(), license: "l".into(), artist: "a".into(), from: "web" };
                let max = input.get("max").and_then(Value::as_f64).map_or(8 << 20, |m| m as usize);
                let r = l::download_picture(&picture, max, &fake);
                let r = r.map(|got| obj(vec![("mimeType", Value::text(got.mime_type)), ("data", Value::Arr(got.data.iter().map(|b| Value::number(f64::from(*b))).collect()))]));
                called(r, &fake)
            }
            "look" => {
                let mut saved = Vec::new();
                let mut save = |p: &l::LookPicture, kind: &str| {
                    saved.push(Value::Arr(vec![Value::text(&p.found.url), Value::text(kind)]));
                    Ok(format!("id{}", saved.len()))
                };
                let r = l::style_look(t("style"), on("background"), &l::LOOK_ICON_PAGES, &mut save, &fake);
                called(r.map(|look| obj(vec![("look", look), ("saved", Value::Arr(saved))])), &fake)
            }
            other => panic!("{other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 35, "{checked}");
}
