//! Checks the Rust catalog against the same fixtures as the TypeScript catalog.

mod golden;

use kesher_core::free_cloud_catalog::{
    free_base_url, free_provider, model_list_url, paid_model_reason, parse_model_list,
    valid_account_id, Bilingual, FreeAddress, FreeProviderInfo, ListedModel, PriceFacts, Region,
    FREE_PROVIDERS, FREE_PROVIDER_IDS,
};
use kesher_core::json::Value;

fn object<const N: usize>(fields: [(&str, Value); N]) -> Value {
    Value::Obj(fields.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

fn bilingual(copy: Bilingual) -> Value {
    object([("he", Value::text(copy.he)), ("en", Value::text(copy.en))])
}

fn provider(info: &FreeProviderInfo) -> Value {
    let mut fields = vec![
        ("id".into(), Value::text(info.id)),
        ("name".into(), Value::text(info.name)),
        ("free".into(), bilingual(info.free)),
        ("privacy".into(), bilingual(info.privacy)),
    ];
    if let Some(trains) = info.trains {
        fields.push(("trains".into(), Value::Bool(trains)));
    }
    fields.extend([
        ("link".into(), Value::text(info.link)),
        ("keyLink".into(), Value::text(info.key_link)),
        (
            "limits".into(),
            object([
                ("rpm", Value::number(f64::from(info.limits.rpm))),
                ("rpd", Value::number(f64::from(info.limits.rpd))),
            ]),
        ),
        ("defaultModel".into(), Value::text(info.default_model)),
    ]);
    if let Some(needs_account_id) = info.needs_account_id {
        fields.push(("needsAccountId".into(), Value::Bool(needs_account_id)));
    }
    Value::Obj(fields)
}

fn model(model: ListedModel) -> Value {
    let mut fields = vec![
        ("id".into(), Value::text(model.id)),
        ("free".into(), Value::Bool(model.free)),
    ];
    if let Some(reason) = model.reason {
        fields.push(("reason".into(), Value::text(reason)));
    }
    Value::Obj(fields)
}

fn evaluate(operation: &str, args: &[Value]) -> Value {
    let text = |index: usize| args[index].as_str().unwrap();
    let options = |index: usize, key: &str| args.get(index).and_then(|arg| arg.get(key));
    match operation {
        "providers" => Value::Arr(FREE_PROVIDERS.iter().map(provider).collect()),
        "providerIds" => Value::Arr(FREE_PROVIDER_IDS.into_iter().map(Value::text).collect()),
        "freeProvider" => free_provider(text(0)).map_or(Value::Null, provider),
        "validAccountId" => Value::Bool(valid_account_id(args[0].as_str())),
        "freeBaseUrl" => {
            let address = FreeAddress {
                account_id: options(1, "accountId").and_then(Value::as_str),
                region: match options(1, "region").and_then(Value::as_str) {
                    Some("cn") => Some(Region::Cn),
                    Some("global") => Some(Region::Global),
                    _ => None,
                },
            };
            free_base_url(text(0), address).map_or(Value::Null, Value::text)
        }
        "paidModelReason" => {
            let facts = PriceFacts { priced: options(2, "priced") == Some(&Value::Bool(true)) };
            paid_model_reason(text(0), text(1), facts).map_or(Value::Null, Value::text)
        }
        "parseModelList" => Value::Arr(
            parse_model_list(text(0), &args[1]).into_iter().map(model).collect(),
        ),
        "modelListUrl" => Value::text(model_list_url(text(0), text(1))),
        _ => panic!("unknown fixture operation {operation}"),
    }
}

#[test]
fn catalog_matches_typescript_fixtures() {
    let cases = golden::cases("free_cloud_catalog");
    assert!(!cases.is_empty());
    for (line, case) in cases {
        let operation = case.get("fn").and_then(Value::as_str).unwrap();
        let Some(Value::Arr(args)) = case.get("in") else {
            panic!("missing arguments: {line}");
        };
        assert_eq!(&evaluate(operation, args), case.get("out").unwrap(), "{line}");
    }
}

#[test]
fn skips_null_rows_without_losing_valid_models() {
    let listing = Value::parse(r#"{"data":[null,{"id":"chat"}]}"#).unwrap();
    assert_eq!(
        parse_model_list("fc-groq", &listing),
        [ListedModel { id: "chat".into(), free: true, reason: None }]
    );
}
