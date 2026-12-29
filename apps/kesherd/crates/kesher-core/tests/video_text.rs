//! video_text.rs against the TypeScript (packages/core/src/video-text.identity.test.ts writes the fixture).

mod golden;

use kesher_core::json::Value;
use kesher_core::video_text::*;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn nums(list: &[f64]) -> Value {
    Value::Arr(list.iter().map(|n| Value::number(*n)).collect())
}

fn style_value(s: Option<CaptionStyle>) -> Value {
    let Some(s) = s else { return Value::Null };
    let mut m = Vec::new();
    for (k, v) in [("size", s.size), ("color", s.color), ("pos", s.pos)] {
        if let Some(v) = v {
            m.push((k, Value::text(v)));
        }
    }
    if s.box_ {
        m.push(("box", Value::Bool(true)));
    }
    if s.karaoke {
        m.push(("karaoke", Value::Bool(true)));
    }
    obj(m)
}

fn anim_value(a: &TextAnim) -> Value {
    let mut m = Vec::new();
    if let Some(k) = a.anim {
        let name = match k {
            TextAnimKind::None => "none",
            TextAnimKind::Rise => "rise",
            TextAnimKind::Drop => "drop",
            TextAnimKind::Type => "type",
            TextAnimKind::Letters => "letters",
        };
        m.push(("anim", Value::text(name)));
    }
    if let Some(s) = a.speed {
        m.push(("animSpeed", Value::text(if s == TextAnimSpeed::Fast { "fast" } else { "slow" })));
    }
    obj(m)
}

fn consts() -> Value {
    let table = |rows: Vec<(&str, Value)>| obj(rows);
    obj(vec![
        ("sizes", table(CAPTION_SIZES.iter().map(|(k, v)| (*k, Value::number(*v as f64))).collect())),
        ("colors", table(CAPTION_COLORS.iter().map(|(k, v)| (*k, Value::text(*v))).collect())),
        ("highlight", table(CAPTION_HIGHLIGHT.iter().map(|(k, v)| (*k, Value::text(*v))).collect())),
        ("places", table(CAPTION_PLACES.iter().map(|(k, a, m)| (*k, obj(vec![("align", Value::number(*a as f64)), ("margin", Value::number(*m as f64))]))).collect())),
        ("seconds", obj(vec![("fast", Value::number(TEXT_ANIM_SECONDS[0])), ("normal", Value::number(TEXT_ANIM_SECONDS[1])), ("slow", Value::number(TEXT_ANIM_SECONDS[2]))])),
        ("cps", obj(vec![("fast", Value::number(TYPE_CPS[0])), ("normal", Value::number(TYPE_CPS[1])), ("slow", Value::number(TYPE_CPS[2]))])),
        ("share", Value::number(TYPE_SHARE)),
        ("fade", Value::number(LETTER_FADE)),
        ("max", Value::number(MAX_PIECES as f64)),
        ("travel", Value::number(TEXT_ANIM_TRAVEL)),
    ])
}

fn number(v: &Value, key: &str) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or_else(|| panic!("no number {key}"))
}

fn expr(keys: &Value, key: &str) -> Option<String> {
    keys.get(key).and_then(Value::as_str).map(str::to_string)
}

#[test]
fn same_as_typescript() {
    let mut seen = std::collections::BTreeMap::<String, usize>::new();
    for (line, case) in golden::cases("video_text") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let name = case.get("fn").and_then(Value::as_str).unwrap().to_string();
        let anim = |v: &Value| clean_text_anim(v.get("a").unwrap());
        let got = match name.as_str() {
            "consts" => consts(),
            "caption-clean" => style_value(clean_caption_style(input)),
            "caption-style" => {
                let style = clean_caption_style(input.get("style").unwrap());
                Value::text(caption_force_style(style.as_ref(), matches!(input.get("words"), Some(Value::Bool(true)))))
            }
            "anim-clean" => anim_value(&clean_text_anim(input)),
            "anim-seconds" => Value::number(text_anim_seconds(&anim(input), number(input, "duration"))),
            "anim-filter" => {
                let (fades, y) = text_anim_filter(&anim(input), number(input, "start"), number(input, "end"));
                obj(vec![("fades", Value::text(fades)), ("y", Value::text(y))])
            }
            "pieces-clean" => Value::Arr(clean_pieces(input).iter().map(|p| nums(&p.map(|n| n as f64))).collect()),
            "piece-times" => nums(&piece_times(number(input, "n") as usize, &anim(input), number(input, "start"), number(input, "end"))),
            "piece-graph" => {
                let pieces = clean_pieces(input.get("pieces").unwrap());
                let keys = input.get("keysExpr").unwrap();
                let text = |k: &str| input.get(k).and_then(Value::as_str).unwrap().to_string();
                let (from, to, src, id, slide_y) = (text("from"), text("to"), text("src"), text("id"), text("slideY"));
                Value::text(piece_graph(&PieceGraphArgs {
                    from: &from,
                    to: &to,
                    src: &src,
                    id: &id,
                    pieces: &pieces,
                    anim: clean_text_anim(input.get("anim").unwrap()),
                    start: number(input, "start"),
                    end: number(input, "end"),
                    keys_expr: KeysExpr { o: expr(keys, "o"), s: expr(keys, "s"), x: expr(keys, "x"), y: expr(keys, "y") },
                    cy: number(input, "cy"),
                    slide_y: &slide_y,
                }))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
        *seen.entry(name).or_default() += 1;
    }
    assert_eq!(seen.len(), 9, "{seen:?}");
}
