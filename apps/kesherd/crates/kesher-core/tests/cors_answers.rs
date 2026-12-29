//! SH5.2: pages of other origins are refused, preflighted and echoed as the app's server does it
//! (tools/identity/fixtures/cors-answers.ts writes the fixture).

mod golden;

use kesher_core::appauth::guards::Headers;
use kesher_core::cross_origin::{check, Ask, CrossOrigin, REFUSED};
use kesher_core::json::Value;

fn fields(v: Option<&Value>) -> Vec<(String, String)> {
    match v {
        Some(Value::Obj(fields)) => fields.iter().map(|(k, v)| (k.clone(), v.as_str().expect("text").to_string())).collect(),
        _ => Vec::new(),
    }
}

fn owned(headers: &[(&str, String)]) -> Vec<(String, String)> {
    headers.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn other_origins_are_answered_as_the_server_answers_them() {
    let (mut refused, mut preflights, mut passed, mut declined) = (0, 0, 0, 0);
    for (written, case) in golden::cases("cors-answers") {
        let text = |key: &str| case.get(key).and_then(Value::as_str).expect("text");
        let status = case.get("status").and_then(Value::as_f64).expect("a status") as u16;
        let sent = fields(case.get("sent"));
        let want = fields(case.get("headers"));
        let got = check(&Ask { method: text("method"), url: text("url"), ip: text("from"), headers: Headers(&sent), hostname: "made-up-pc" });
        match got {
            Some(CrossOrigin::Refused(headers)) => {
                assert_eq!((status, text("body")), (403, REFUSED), "{written}");
                assert_eq!(owned(&headers), want, "{written}");
                refused += 1;
            }
            Some(CrossOrigin::Preflight(headers)) => {
                assert_eq!(status, 204, "{written}");
                assert_eq!(owned(&headers), want, "{written}");
                preflights += 1;
            }
            Some(CrossOrigin::Pass { allow_origin }) => {
                assert!(status != 403 && status != 204, "{written}");
                let echoed = want.iter().find(|(k, _)| k == "access-control-allow-origin").map(|(_, v)| v.clone());
                assert_eq!(allow_origin, echoed, "{written}");
                passed += 1;
            }
            // Left to the app: only the preflights it answers with 400.
            None => {
                assert!(status == 400 && text("method") == "OPTIONS", "{written}");
                declined += 1;
            }
        }
    }
    assert!(refused > 60 && preflights > 30 && passed > 60 && declined < 6, "{refused} {preflights} {passed} {declined}");
}
