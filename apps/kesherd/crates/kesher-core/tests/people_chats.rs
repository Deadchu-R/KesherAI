//! people_chats.rs against what the TypeScript makes (packages/core/src/people-chats.identity.test.ts writes the file).

mod golden;

use kesher_core::json::Value;
use kesher_core::people_chats::*;

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn count(n: usize) -> Value {
    Value::number(n as f64)
}

fn chat_value(chat: &PeopleChat) -> Value {
    let messages = chat.messages.iter().map(|m| obj(vec![("at", Value::text(&m.at)), ("sender", Value::text(&m.sender)), ("text", Value::text(&m.text))]));
    obj(vec![("source", Value::text(chat.source.as_str())), ("title", Value::text(&chat.title)), ("messages", Value::Arr(messages.collect()))])
}

fn chat_from(value: &Value) -> PeopleChat {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).unwrap().to_string();
    let Some(Value::Arr(list)) = value.get("messages") else { panic!("no messages") };
    PeopleChat {
        source: if text(value, "source") == "whatsapp" { ChatSource::WhatsApp } else { ChatSource::Instagram },
        title: text(value, "title"),
        messages: list.iter().map(|m| PersonMessage { at: text(m, "at"), sender: text(m, "sender"), text: text(m, "text") }).collect(),
    }
}

fn stats_value(s: &PeopleChatStats) -> Value {
    let people = s.people.iter().map(|p| obj(vec![("name", Value::text(&p.name)), ("messages", count(p.messages)), ("words", count(p.words))]));
    let months = s.months.iter().map(|m| obj(vec![("month", Value::text(&m.month)), ("messages", count(m.messages))]));
    obj(vec![("messages", count(s.messages)), ("from", Value::text(&s.from)), ("to", Value::text(&s.to)), ("people", Value::Arr(people.collect())), ("months", Value::Arr(months.collect()))])
}

#[test]
fn same_as_typescript() {
    let mut seen = [0; 4];
    for (_, case) in golden::cases("people_chats") {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let text = |key: &str| input.get(key).and_then(Value::as_str);
        let got = match case.get("fn").and_then(Value::as_str).unwrap() {
            "whatsapp" => {
                seen[0] += 1;
                chat_value(&parse_whatsapp(text("text").unwrap(), text("title").unwrap_or("WhatsApp")))
            }
            "instagram" => {
                seen[1] += 1;
                let Some(Value::Arr(parts)) = input.get("parts") else { panic!("no parts") };
                match parse_instagram(parts) {
                    Ok(chat) => chat_value(&chat),
                    Err(e) => obj(vec![("error", Value::text(e))]),
                }
            }
            "stats" => {
                seen[2] += 1;
                stats_value(&chat_stats(&chat_from(input.get("chat").unwrap())))
            }
            "slug" => {
                seen[3] += 1;
                Value::text(chat_slug(text("source").unwrap(), text("title").unwrap()))
            }
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), out.write(), "{}", input.write());
    }
    assert!(seen.iter().all(|&n| n > 0), "every function is covered: {seen:?}");
}
