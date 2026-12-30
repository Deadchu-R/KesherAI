//! Compare the Rust router's wire output with TypeScript's JSON.stringify output.

use kesher_base::json::Value;
use kesher_core::pdf_router::{
    classify_page, file_id_of, merge_plan, page_to_markdown, plan_pdf, MAX_IMAGE_PAGES,
    MIN_TEXT_CHARS,
};

fn array(value: &Value) -> &[Value] {
    let Value::Arr(items) = value else {
        panic!("expected array, got {value:?}");
    };
    items
}

fn bytes(value: &Value) -> Vec<u8> {
    array(value)
        .iter()
        .map(|byte| byte.write().parse().expect("byte"))
        .collect()
}

fn evaluate(name: &str, input: &Value) -> Value {
    match name {
        "MIN_TEXT_CHARS" => Value::number(MIN_TEXT_CHARS as f64),
        "MAX_IMAGE_PAGES" => Value::number(MAX_IMAGE_PAGES as f64),
        "fileIdOf" => Value::text(file_id_of(&bytes(input))),
        // TypeScript rejects this at runtime. Rust's typed entry point requires a string.
        "classifyPage" => match input.as_str() {
            Some(text) => classify_page(text).to_json(),
            None => Value::Obj(vec![("error".into(), Value::text("TypeError"))]),
        },
        "pageToMarkdown" => Value::text(page_to_markdown(input.as_str().expect("page text"))),
        "planPdf" | "mergePlan" => {
            let data = bytes(input.get("data").expect("PDF bytes"));
            let pages: Vec<_> = array(input.get("pages").expect("PDF pages"))
                .iter()
                .map(|page| page.as_str().expect("page text"))
                .collect();
            let mut plan = plan_pdf(&data, &pages);
            if name == "planPdf" {
                return plan.to_json();
            }
            if let Some(markdown) = input.get("markdown").and_then(Value::as_str) {
                plan.markdown = markdown.to_owned();
            }
            let read = array(input.get("read").expect("image reads"))
                .iter()
                .map(|entry| {
                    let [page, text] = array(entry) else {
                        panic!("expected page and read text");
                    };
                    (
                        page.write().parse().expect("page number"),
                        text.as_str().expect("read text").to_owned(),
                    )
                })
                .collect();
            Value::text(merge_plan(&plan, &read))
        }
        _ => panic!("unknown PDF router case {name}"),
    }
}

#[test]
fn pdf_router_matches_typescript() {
    let fixture = include_str!("fixtures/pdf_router.jsonl");
    assert!(!fixture.is_empty());
    for (index, line) in fixture.lines().enumerate() {
        let case = Value::parse(line).expect("golden JSON");
        let name = case.get("name").and_then(Value::as_str).expect("case name");
        let input = case.get("input").expect("case input");
        let actual = Value::Obj(vec![
            ("name".into(), Value::text(name)),
            ("input".into(), input.clone()),
            ("output".into(), evaluate(name, input)),
        ]);
        assert_eq!(actual.write(), line, "case {} ({name})", index + 1);
    }
}
