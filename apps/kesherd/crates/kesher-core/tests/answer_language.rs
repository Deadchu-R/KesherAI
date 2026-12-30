//! R128: `answer_language` matches TypeScript `packages/core/src/answer-language.ts` and `packages/core/src/hebrew-check.ts`
//! (`packages/core/src/answer-language.identity.test.ts` writes `tests/fixtures/answer_language.jsonl`).

mod golden;

use kesher_core::answer_language as al;
use kesher_core::json::Value;

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn texts(v: &Value, key: &str) -> Vec<String> {
    match v.get(key) {
        Some(Value::Arr(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        _ => Vec::new(),
    }
}

fn stem_groups(v: &Value, key: &str) -> Vec<Vec<String>> {
    match v.get(key) {
        Some(Value::Arr(groups)) => groups
            .iter()
            .map(|g| match g {
                Value::Arr(items) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                _ => Vec::new(),
            })
            .collect(),
        _ => Vec::new(),
    }
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn str_arr(items: &[String]) -> Value {
    Value::Arr(items.iter().map(Value::text).collect())
}

fn hebrew_cases_value() -> Value {
    Value::Arr(
        al::HEBREW_CASES
            .iter()
            .map(|c| {
                let keep = Value::Arr(c.keep.iter().map(|k| Value::text(*k)).collect());
                let stems = Value::Arr(
                    c.stems
                        .iter()
                        .map(|g| Value::Arr(g.iter().map(|s| Value::text(*s)).collect()))
                        .collect(),
                );
                obj(vec![("en", Value::text(c.en)), ("keep", keep), ("stems", stems)])
            })
            .collect(),
    )
}

fn hebrew_report_value(r: &al::HebrewReport) -> Value {
    let cases = Value::Arr(
        r.cases
            .iter()
            .map(|c| {
                obj(vec![
                    ("en", Value::text(&c.en)),
                    ("he", Value::text(&c.he)),
                    ("score", Value::number(c.score as f64)),
                    ("issues", str_arr(&c.issues)),
                    ("ms", Value::number(c.ms)),
                ])
            })
            .collect(),
    );
    obj(vec![
        ("model", Value::text(&r.model)),
        ("average", Value::number(r.average as f64)),
        ("failed", Value::number(r.failed as f64)),
        ("avgMs", Value::number(r.avg_ms as f64)),
        ("cases", cases),
    ])
}

fn answer(function: &str, i: &Value) -> Value {
    match function {
        "userLanguage" => al::user_language(&text(i, "text")).map_or(Value::Null, |l| Value::text(l.code())),
        "needsTranslation" => {
            let lang = al::Lang::from_code(&text(i, "lang")).expect("valid lang");
            Value::Bool(al::needs_translation(&text(i, "answer"), lang))
        }
        "protect" => {
            let p = al::protect(&text(i, "answer"));
            obj(vec![("text", Value::Str(p.text)), ("kept", str_arr(&p.kept))])
        }
        "restore" => al::restore(&text(i, "text"), &texts(i, "kept")).map_or(Value::Null, Value::Str),
        "translatePrompt" => {
            let lang = al::Lang::from_code(&text(i, "lang")).expect("valid lang");
            Value::Str(al::translate_prompt(lang))
        }
        "answerInUserLanguage" => {
            let mode = text(i, "mode");
            let ans = text(i, "answer");
            let user_text = text(i, "userText");
            let out = al::answer_in_user_language(&ans, &user_text, |_sys, t| match mode.as_str() {
                "replace" => t
                    .replace(
                        "I changed the movement so the player keeps a constant speed on every computer. Use",
                        "שיניתי את התנועה כך שלשחקן תהיה מהירות קבועה בכל מחשב. השתמש ב",
                    )
                    .replace("in Update.", "בתוך Update."),
                "englishUser" => "x".to_string(),
                "blank" => "x".to_string(),
                "emptyReply" => "  ".to_string(),
                "lostMarker" => "תרגום בלי סימן".to_string(),
                "stillEnglish" => t.to_string(),
                other => panic!("unknown mode: {other}"),
            });
            out.map_or(Value::Null, Value::Str)
        }
        "HEBREW_CASES" => hebrew_cases_value(),
        "hebrewPrompt" => Value::Str(al::hebrew_prompt(&text(i, "en"))),
        "scoreHebrew" => {
            let c = i.get("c").expect("case");
            let owned = al::OwnedHebrewCase { en: text(c, "en"), keep: texts(c, "keep"), stems: stem_groups(c, "stems") };
            let scored = al::score_hebrew_owned(&owned, &text(i, "out"));
            obj(vec![("score", Value::number(scored.score as f64)), ("issues", str_arr(&scored.issues))])
        }
        "runHebrewCheck" => {
            let mode = text(i, "mode");
            let model = text(i, "model");
            let mut n = 0usize;
            let mut t = 0.0_f64;
            let rep = match mode.as_str() {
                "mixed" => al::run_hebrew_check(
                    &model,
                    |_prompt| {
                        n += 1;
                        if n == 1 {
                            return Err("down");
                        }
                        if n == 2 {
                            return Ok(String::new());
                        }
                        Ok("קובץ תיקייה הורדה מחיקה".to_string())
                    },
                    || {
                        t += 100.0;
                        t
                    },
                ),
                "allEmpty" => al::run_hebrew_check(
                    &model,
                    |_prompt| Ok::<String, &str>("   ".to_string()),
                    || {
                        t += 37.0;
                        t
                    },
                ),
                other => panic!("unknown mode: {other}"),
            };
            hebrew_report_value(&rep)
        }
        other => panic!("unknown fn: {other}"),
    }
}

#[test]
fn answer_language_and_hebrew_check_match_typescript() {
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("answer_language") {
        let got = answer(&text(&case, "fn"), case.get("in").unwrap()).write();
        let expected = case.get("out").unwrap().write();
        if got != expected {
            wrong.push(format!("{line}\n  got {got}\n  exp {expected}"));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n"));
}
