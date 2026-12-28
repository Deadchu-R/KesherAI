//! MD6.3: the research model order and the agent chats' reports and designs are those of the TypeScript
//! (tools/identity/fixtures/gemini-small.ts writes the fixture; made-up data only).

mod golden;
mod same;

use std::collections::HashSet;

use kesher_core::gemini_small as g;
use kesher_core::json::Value;
use same::{flag, list, object, s, strings, text};

fn models(input: &Value) -> Vec<g::ListedModel> {
    list(input, "models")
        .iter()
        .map(|m| g::ListedModel {
            id: text(m, "id").to_string(),
            provider_model_id: text(m, "providerModelId").to_string(),
            category: m.get("category").and_then(Value::as_str).map(str::to_string),
        })
        .collect()
}

fn texts(items: impl IntoIterator<Item = String>) -> Value {
    Value::Arr(items.into_iter().map(Value::Str).collect())
}

fn tried(input: &Value) -> Value {
    let models = models(input);
    let order: Vec<&g::ListedModel> = models.iter().collect();
    let mut plan = list(input, "plan").iter();
    let (mut tried, mut gone) = (Vec::new(), Vec::new());
    let aborted = flag(input, "aborted");
    let result = g::try_gemini_models(
        &order,
        &mut |m| {
            tried.push(m.id.clone());
            match plan.next().and_then(Value::as_str) {
                Some(error) => Err(error.to_string()),
                None => Ok(format!("answer of {}", m.id)),
            }
        },
        &|| aborted,
        &mut |id| gone.push(id.to_string()),
    );
    let first = match result {
        Ok(answer) => ("ok", Value::Str(answer)),
        Err(error) => ("error", Value::Str(error)),
    };
    object(vec![first, ("tried", texts(tried)), ("gone", texts(gone))])
}

#[test]
fn the_gemini_helpers_match_the_typescript() {
    let mut checked = 0;
    for (line, case) in golden::cases("gemini-small") {
        let input = case.get("in").expect("in");
        let labels = || strings(input, "labels").into_iter().collect::<HashSet<_>>();
        let got = match text(&case, "fn") {
            "order" => {
                let gone = strings(input, "gone");
                let models = models(input);
                texts(g::gemini_research_order(&models, &mut |id| gone.iter().any(|g| g == id)).iter().map(|m| m.id.clone()))
            }
            "try" => tried(input),
            "reports" => Value::Arr(
                g::agent_reports(text(input, "text"), &labels())
                    .into_iter()
                    .map(|r| object(vec![("id", Value::number(f64::from(r.id))), ("title", s(&r.title)), ("report", s(&r.report))]))
                    .collect(),
            ),
            "designs" => Value::Arr(
                g::agent_designs(text(input, "text"), &labels())
                    .into_iter()
                    .map(|d| object(vec![("id", s(&d.id)), ("title", s(&d.title)), ("notes", s(&d.notes)), ("pages", texts(d.pages))]))
                    .collect(),
            ),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), case.get("out").expect("out").write(), "{line}");
        checked += 1;
    }
    assert!(checked > 100, "{checked}");
}
