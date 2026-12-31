//! R179 against the TypeScript's answers (packages/core/src/connector-code.identity.test.ts writes
//! `fixtures/connector_code.jsonl`). Made-up data, a made-up network.

use std::cell::RefCell;

use kesher_base::json::Value;
use kesher_tools::connector_code::*;

struct Fake {
    replies: Vec<Value>,
    seen: RefCell<Vec<Value>>,
}

fn object(fields: Vec<(&str, Value)>) -> Value {
    Value::Obj(fields.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

impl Figma for Fake {
    fn send(&self, r: Request<'_>) -> Result<Answer, String> {
        let at = self.seen.borrow().len();
        self.seen.borrow_mut().push(object(vec![
            ("url", Value::Str(r.url)),
            ("method", Value::text(r.method)),
            ("authenticated", Value::Bool(r.token == Some(""))),
            ("redirect", Value::text(if r.follow { "follow" } else { "error" })),
            ("body", r.body.map_or(Value::Null, Value::Str)),
        ]));
        let reply = &self.replies[at];
        let status = reply.get("status").and_then(Value::as_f64).map_or(200, |s| s as u16);
        let content_length = reply.get("headers").and_then(|h| h.get("content-length")).and_then(Value::as_str).map(str::to_string);
        let body = match reply.get("bytes") {
            Some(Value::Arr(b)) => b.iter().map(|b| b.as_f64().unwrap() as u8).collect(),
            _ => reply.get("body").map_or_else(|| "{}".to_string(), Value::write).into_bytes(),
        };
        Ok(Answer { status, content_length, body })
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn list(v: &Value, key: &str) -> Vec<Value> {
    match v.get(key) {
        Some(Value::Arr(a)) => a.clone(),
        _ => Vec::new(),
    }
}

#[test]
fn the_same_as_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/connector_code.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        seen += 1;
        let (op, input) = (text(&case, "op"), case.get("in").unwrap());
        let get = |k| input.get(k).unwrap();
        let got = match op {
            "limits" => code_limits_of(input),
            "plan" => plan_code_task(get("query"), get("limits")),
            "note" => Value::Str(gemini_note(get("gemini").get("why").and_then(Value::as_str), text(input, "executor"))),
            "compatInput" => {
                let (stores, failed) = (get("input"), Value::Bool(true));
                let read = |k, fail| if input.get(fail) == Some(&failed) { Err("offline".into()) } else { Ok(list(stores, k)) };
                compat_input(read("plugins", "failPlugins"), read("extensions", "failExtensions"), list(stores, "connectors"))
            }
            "compatReport" => compat_report(input).to_value(),
            "compatTool" => connector_compat_tool(get("input"), 42.0),
            "statusTool" => connector_tools_status_tool(get("at").as_f64().unwrap()),
            "link" => parse_figma_link(input.as_str().unwrap()).map_or(Value::Null, |l| {
                let mut out = vec![("key", Value::Str(l.key))];
                out.extend(l.node.map(|n| ("node", Value::Str(n))));
                object(out)
            }),
            _ => {
                let fake = Fake { replies: list(input, "replies"), seen: RefCell::default() };
                let (key, node, message) = (text(input, "key"), text(input, "node"), text(input, "message"));
                let result = match op {
                    "tokens" => figma_tokens(&fake, "", key),
                    "frame" => figma_frame(&fake, "", key, node).map(|b| Value::Arr(b.into_iter().map(|b| Value::number(f64::from(b))).collect())),
                    "comments" => figma_comments(&fake, "", key),
                    "post" => figma_post_comment(&fake, "", key, message, input.get("replyTo").and_then(Value::as_str)).map(Value::Str),
                    "tree" => figma_node_tree(&fake, "", key, node),
                    other => panic!("unknown case {other}"),
                };
                let result = match result {
                    Ok(v) => object(vec![("value", v)]),
                    Err(e) => object(vec![("error", Value::Str(e))]),
                };
                object(vec![("result", result), ("requests", Value::Arr(fake.seen.into_inner()))])
            }
        };
        assert_eq!(got.write(), case.get("out").unwrap().write(), "{line}");
    }
    assert!(seen > 50);
}

#[test]
fn a_key_cannot_change_the_address() {
    let fake = Fake { replies: Vec::new(), seen: RefCell::default() };
    assert!(figma_tokens(&fake, "", "a/../me?").is_err());
    assert!(fake.seen.borrow().is_empty());
}
