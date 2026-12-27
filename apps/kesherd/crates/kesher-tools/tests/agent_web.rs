//! agent/web_parse.rs against what the TypeScript answers (tools/identity/fixtures/agent-web.ts).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use kesher_tools::web_parse::*;
use kesher_base::json::Value;

fn hits(list: &[Hit]) -> Value {
    let one = |h: &Hit| Value::Obj([("title", &h.title), ("url", &h.url), ("snippet", &h.snippet)].map(|(k, v)| (k.to_string(), Value::text(v))).into());
    Value::Arr(list.iter().map(one).collect())
}

#[test]
fn same_as_typescript() {
    for (line, case) in golden::cases("agent-web") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = || input.as_str().unwrap();
        let list = |v: &Value| match v {
            Value::Arr(a) => a.clone(),
            _ => panic!("not a list"),
        };
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "text" => Value::text(html_to_text(text())),
            "page" => {
                let p = list(input);
                Value::text(page_text(p[0].as_str().unwrap(), p[1].as_str().unwrap(), p[2].as_f64().unwrap() as usize))
            }
            "ddg" => hits(&parse_search_results(text())),
            "lite" => hits(&parse_duck_lite(text())),
            "mojeek" => hits(&parse_mojeek(text())),
            "bing" => hits(&parse_bing(text())),
            "yahoo" => hits(&parse_yahoo(text())),
            "startpage" => hits(&parse_startpage(text())),
            "ecosia" => hits(&parse_ecosia(text())),
            "tavily" => hits(&parse_tavily(text())),
            "brave" => hits(&parse_brave(text())),
            "blocked" => Value::Bool(looks_blocked(text())),
            "relevant" => {
                let p = list(input);
                let part = |h: &Value, k: &str| h.get(k).and_then(Value::as_str).unwrap().to_string();
                let given: Vec<Hit> = list(&p[1]).iter().map(|h| Hit { title: part(h, "title"), url: part(h, "url"), snippet: part(h, "snippet") }).collect();
                let (kept, irrelevant) = relevant_hits(p[0].as_str().unwrap(), &given);
                Value::Obj(vec![("kept".into(), hits(&kept)), ("irrelevant".into(), Value::Bool(irrelevant))])
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(&got, out, "{line}");
    }
}
