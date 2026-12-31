//! The recorded answers of `packages/core/src/pdf-pages.ts`, and the decisions it does not export.

use kesher_base::json::Value;
use kesher_core::pdf_pages::{
    first_page_picture, page_render_size, parse_total, render_script, wanted_pages, FirstPageCache, PdfRenderer,
    RenderRun, PAGE_PICTURE_LIMIT,
};

fn list(v: &Value) -> Option<&[Value]> {
    match v {
        Value::Arr(items) => Some(items),
        _ => None,
    }
}

fn number(v: &Value) -> f64 {
    v.as_f64().expect("a number")
}

#[test]
fn matches_the_typescript() {
    let mut seen = 0;
    for line in include_str!("fixtures/pdf_pages.jsonl").lines().filter(|l| !l.is_empty()) {
        let case = Value::parse(line).expect("a case");
        let value = case.get("value").expect("a value");
        let args = || case.get("args").and_then(list).expect("args");
        match case.get("name").and_then(Value::as_str).expect("a name") {
            "limit" => assert_eq!(PAGE_PICTURE_LIMIT as f64, number(value)),
            "size" => {
                let a = args();
                let got = page_render_size(number(&a[0]), number(&a[1]), number(&a[2]));
                let want = value.get("width").map(|w| (number(w) as u32, number(value.get("height").unwrap()) as u32));
                assert_eq!(got, want, "{line}");
            }
            "script" => {
                let a = args();
                let only: Option<Vec<f64>> = list(&a[1]).map(|pages| pages.iter().map(number).collect());
                let got = render_script(number(&a[0]), only.as_deref(), number(&a[2]));
                assert_eq!(Some(got.as_str()), value.as_str(), "{line}");
            }
            other => panic!("unknown case {other}"),
        }
        seen += 1;
    }
    assert!(seen > 10);
}

#[test]
fn wanted_pages_and_page_count() {
    assert_eq!(wanted_pages(None, 3, 40.0), vec![1, 2, 3]);
    assert_eq!(wanted_pages(None, 100, 2.0), vec![1, 2]);
    assert_eq!(wanted_pages(Some(&[0.0, 2.0, 2.5, 9.0, 1.0]), 3, 40.0), vec![2, 1]);
    assert_eq!(wanted_pages(Some(&[1.0, 2.0]), 3, 1.0), vec![1]);
    assert_eq!(parse_total(" 7\r\n"), Some(7));
    for bad in ["", "0", "-1", "1.5", "seven"] {
        assert_eq!(parse_total(bad), None, "{bad}");
    }
}

struct NoRenderer;

impl PdfRenderer for NoRenderer {
    fn render(&self, _: &[u8], _: &str, _: f64) -> Option<RenderRun> {
        None
    }
}

#[test]
fn no_picture_for_a_large_file_or_a_folder() {
    let mut cache = FirstPageCache::new();
    for (is_file, size) in [(false, 10), (true, PAGE_PICTURE_LIMIT + 1)] {
        let got = first_page_picture(&NoRenderer, "a.pdf", is_file, size, 1.0, || panic!("not read"), &mut cache);
        assert_eq!(got, None);
    }
}
