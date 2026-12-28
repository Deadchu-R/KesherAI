//! SD5.2: the design canvas answers as the TypeScript does (tools/identity/fixtures/design-canvas.ts writes the
//! fixture; made-up data only). Each answer is compared as written, so the order of the members counts too.

mod golden;
mod same;

use kesher_core::design_canvas as d;
use kesher_core::json::Value;
use same::{list, num, object, s, strings, text};

fn pairs(v: &Value) -> Vec<(String, String)> {
    let Value::Obj(m) = v else { panic!("notes") };
    m.iter().map(|(k, v)| (k.clone(), v.as_str().expect("a note").to_string())).collect()
}

fn shots(v: &Value) -> Vec<d::Shot> {
    let Value::Obj(m) = v else { panic!("boards") };
    m.iter().map(|(k, v)| d::Shot { name: k.clone(), hash: text(v, "hash").into(), title: text(v, "title").into() }).collect()
}

fn names(all: &[String]) -> Value {
    Value::Arr(all.iter().map(|n| s(n)).collect())
}

fn answer(name: &str, i: &Value) -> Value {
    let canvas = || i.get("c").expect("a canvas");
    match name {
        "empty" => d::empty_canvas(),
        "read" => {
            let read = d::read_canvas(i.as_str().expect("text"));
            object(vec![("ok", read.as_ref().map_or(Value::Null, Clone::clone)), ("error", read.err().map_or(Value::Null, |e| s(&e)))])
        }
        "html" => s(&d::board_html(text(i, "title"), num(i, "w"), num(i, "h"), text(i, "png"), text(i, "locale"))),
        "diff" => {
            let made = d::diff_renders(&shots(i.get("before").expect("before")), &shots(i.get("now").expect("now")));
            object(vec![("added", names(&made.added)), ("changed", names(&made.changed)), ("same", names(&made.same)), ("removed", names(&made.removed))])
        }
        "merge" => {
            let boards: Vec<d::MergeBoard> = list(i, "boards").iter().map(|b| d::MergeBoard { name: text(b, "name").into(), title: text(b, "title").into(), group: text(b, "group").into(), w: num(b, "w"), h: num(b, "h") }).collect();
            d::merge_canvas(canvas(), &boards, &strings(i, "added"), &strings(i, "changed"), &pairs(i.get("notes").expect("notes")))
        }
        "notes" => d::apply_board_notes(canvas(), &pairs(i.get("notes").expect("notes"))),
        "place" => {
            let (x, y, w) = d::note_place(canvas(), text(i, "name"), num(i, "h")).expect("a board");
            object(vec![("x", Value::number(x)), ("y", Value::number(y)), ("w", Value::number(w))])
        }
        other => panic!("unknown: {other}"),
    }
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("design-canvas");
    assert!(cases.len() > 350, "{}", cases.len());
    for (line, case) in &cases {
        let (name, out) = (text(case, "fn"), case.get("o").expect("out"));
        let made = answer(name, case.get("i").expect("in"));
        assert_eq!(made.write(), out.write(), "{line}");
    }
    assert!(d::read_canvas("{").is_err());
}
