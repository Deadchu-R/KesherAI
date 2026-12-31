//! travel_find_places.rs against travel/find-places.ts (packages/core/src/travel-find-places.identity.test.ts).

use std::cell::RefCell;

use kesher_core::json::Value;
use kesher_core::travel_find_places::*;

struct Down;
impl LinkReader for Down {
    fn link_text(&self, _url: &str) -> String {
        String::new()
    }
}

struct Canned {
    places: Value,
    seen: RefCell<Vec<String>>,
}
impl PlaceModel for Canned {
    fn ask_places(&self, _system: &str, text: &str, _schema: &Value) -> Option<Value> {
        self.seen.borrow_mut().push(text.to_string());
        Some(Value::Obj(vec![("places".into(), self.places.clone())]))
    }
}

struct Vision(Option<String>);
impl PlaceVision for Vision {
    fn read(&self, system: &str, _user: &str, _image: &[u8], _mime: &str) -> Option<String> {
        assert_eq!(system, PLACES_SYSTEM);
        self.0.clone()
    }
}

fn s(v: &str) -> Value {
    Value::text(v)
}

#[test]
fn same_as_typescript() {
    let text = include_str!("fixtures/travel_find_places.jsonl");
    let mut n = 0;
    for line in text.lines() {
        let case = Value::parse(line).expect("JSON");
        let input = case.get("in");
        let want = case.get("out").expect("out");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "constants" => Value::Obj(vec![("schema".into(), places_schema()), ("system".into(), s(PLACES_SYSTEM))]),
            "splitShare" => {
                let (url, rest) = split_share(input.and_then(Value::as_str).unwrap());
                Value::Obj(vec![("url".into(), s(&url)), ("rest".into(), s(&rest))])
            }
            "cleanFoundPlaces" => {
                let i = input.unwrap();
                let read = i.get("read").and_then(Value::as_str).unwrap();
                clean_found_places(i.get("v").unwrap(), read).map_or(Value::Null, |p| Value::Arr(p.iter().map(FoundPlace::to_value).collect()))
            }
            "findPlaces" => {
                let i = input.unwrap();
                let text = i.get("input").and_then(Value::as_str).unwrap();
                let model = match i.get("places") {
                    Some(Value::Arr(places)) => Some(Canned { places: Value::Arr(places.clone()), seen: RefCell::new(vec![]) }),
                    _ => None,
                };
                let result = find_places(text, &Down, model.as_ref().map(|m| m as &dyn PlaceModel));
                let seen = model.map_or(vec![], |m| m.seen.into_inner().iter().map(|t| s(t)).collect());
                Value::Obj(vec![("result".into(), result.to_value()), ("seen".into(), Value::Arr(seen))])
            }
            "findPlacesInImage" => {
                let vision = match input.and_then(Value::as_str).unwrap() {
                    "none" => None,
                    "undefined" => Some(Vision(None)),
                    other => Some(Vision(Some(other.to_string()))),
                };
                find_places_in_image(b"x", "image/png", vision.as_ref().map(|v| v as &dyn PlaceVision)).to_value()
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        n += 1;
    }
    assert!(n > 30);
}
