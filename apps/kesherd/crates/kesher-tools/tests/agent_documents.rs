//! K123: office, EPUB, LibreOffice and text files read as the TypeScript reads them
//! (tools/identity/fixtures/agent-documents.ts writes the fixture).

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::HashMap;

use kesher_core::json::{Value, Wire};
use kesher_tools::documents::*;

fn bytes(hex: &str) -> Vec<u8> {
    (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex")).collect()
}

fn list(items: Vec<String>) -> Value {
    items.to_value()
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let cases = golden::cases("agent-documents");
    let mut files: HashMap<String, Vec<u8>> = HashMap::new();
    for (_, case) in &cases {
        let i = case.get("in").expect("in");
        if case.get("fn").and_then(Value::as_str) == Some("document") {
            files.insert(i.get("name").and_then(Value::as_str).expect("name").into(), bytes(i.get("hex").and_then(Value::as_str).expect("hex")));
        }
    }
    let mut wrong = Vec::new();
    for (line, case) in &cases {
        let i = case.get("in").expect("in");
        let text = |k: &str| i.get(k).and_then(Value::as_str);
        let num = |k: &str| i.get(k).and_then(Value::as_f64).map_or(0, |n| n as usize);
        let name = text("name").unwrap_or_default();
        let hex = text("hex").map(bytes).unwrap_or_default();
        let doc = || document_text(&files[name], name).expect("a document").expect("read here");
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "document" => match document_text(&hex, name) {
                Ok(Some(d)) => Value::Arr(vec![Value::Str(d.kind.into()), list(d.pages)]),
                Ok(None) => Value::Null,
                Err(why) => Value::Str(why.into()),
            },
            "read" => Value::Str(read_document(&doc(), text("query").unwrap_or_default(), num("from_page"), num("to_page"))),
            "format" => {
                let (shown, last) = format_pages(&doc(), 0, 99, num("budget"));
                Value::Arr(vec![Value::Str(shown), Value::number(last as f64)])
            }
            "names" => list(Zip::open(&hex).expect("a zip").names().map(str::to_string).collect()),
            "sheets" => Value::Arr(xlsx_sheets(&hex, num("max")).expect("a book").iter().map(|s| Value::Arr(vec![Value::Str(sheet_text(s)), Value::number(s.more as f64)])).collect()),
            "csv" => {
                let (rows, more) = csv_rows(text("text").expect("text"), num("max"), None);
                Value::Obj(vec![("rows".into(), Value::Arr(rows.into_iter().map(list).collect())), ("more".into(), Value::number(more as f64))])
            }
            "markup" => Value::Str(markup_text(text("xml").expect("xml"))),
            other => panic!("unknown function {other}"),
        };
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{:.600}\n  rust: {:.600}", line, got.write()));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
