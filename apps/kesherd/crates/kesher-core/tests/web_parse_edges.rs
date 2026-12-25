//! Edge cases with fixed outputs captured from the TypeScript parsers in
//! packages/agent/src/system-tools.ts and packages/agent/src/web-search.ts.

use kesher_core::agent::web_parse::{
    html_to_text, page_text, parse_duck_lite, parse_search_results, Hit, PAGE_CHARS,
};

const CUT_NOTE: &str =
    "\n(Cut here: the page goes on. Open another page or search again if this is not enough.)";

#[test]
fn empty_html_page() {
    assert_eq!(page_text("", "text/html", PAGE_CHARS), "");
}

#[test]
fn amp_lt_stays_an_entity() {
    assert_eq!(
        html_to_text("Carlsen&#x27;s style &#8212; a &amp;lt;b&amp;gt; tag"),
        "Carlsen's style — a &lt;b&gt; tag"
    );
}

#[test]
fn broken_tags() {
    assert_eq!(
        html_to_text("<p>Start<b>bold</p>tail <span"),
        "Start bold\ntail <span"
    );
}

#[test]
fn nested_lists_and_tables() {
    let html = concat!(
        "<ul><li>Outer<ol><li>Inner</li></ol></li><li><table>",
        "<tr><th>Key</th><th>Value</th></tr>",
        "<tr><td>Color</td><td><table><tr><td>Blue</td></tr></table></td></tr>",
        "</table></li></ul>"
    );
    assert_eq!(html_to_text(html), "• Outer • Inner\n\n• Key Value \n Color Blue");
}

#[test]
fn hebrew_page_with_entities_and_multiline_script_and_style() {
    let html = concat!(
        r#"<p dir="rtl">שלום&nbsp;עולם &#x1F642; &quot;כן&quot; &copy;</p>"#,
        "<script>first\nsecond</script><p>עוד<style>third\nfourth</style>טקסט</p>"
    );
    assert_eq!(
        page_text(html, "text/html", PAGE_CHARS),
        "שלום עולם 🙂 \"כן\" &copy;\n עוד טקסט"
    );
}

fn expected_incomplete_results() -> [Hit; 2] {
    [
        Hit {
            title: String::new(),
            url: "https://example.test/untitled".into(),
            snippet: "No title".into(),
        },
        Hit {
            title: "Complete".into(),
            url: "https://example.test/complete".into(),
            snippet: "Last snippet".into(),
        },
    ]
}

#[test]
fn html_search_results_with_missing_title_or_link() {
    let html = concat!(
        r#"<a class="result__a" href="//example.test/untitled"></a>"#,
        r#"<div class="result__snippet">No title</div>"#,
        r#"<a class="result__a">No link</a>"#,
        r#"<a class="result__a" href="https://example.test/complete">Complete</a>"#,
        r#"<div class="result__snippet">Last snippet</div>"#
    );
    assert_eq!(parse_search_results(html), expected_incomplete_results());
}

#[test]
fn lite_search_results_with_missing_title_or_link() {
    let html = concat!(
        r#"<table><tr><td><a class="result-link" href="//example.test/untitled"></a></td></tr>"#,
        r#"<tr><td class="result-snippet">No title</td></tr>"#,
        r#"<tr><td><a class="result-link">No link</a></td></tr>"#,
        r#"<tr><td class="result-snippet">Skipped snippet</td></tr>"#,
        r#"<tr><td><a class="result-link" href="https://example.test/complete">Complete</a></td></tr>"#,
        r#"<tr><td class="result-snippet">Last snippet</td></tr></table>"#
    );
    assert_eq!(parse_duck_lite(html), expected_incomplete_results());
}

#[test]
fn very_long_line_is_cut_at_the_page_cap() {
    let html = format!("<p>{}tail</p>", "0123456789".repeat(1_000));
    let expected = format!("{}{CUT_NOTE}", "0123456789".repeat(900));
    assert_eq!(page_text(&html, "text/html", PAGE_CHARS), expected);
}

#[test]
#[ignore = "TypeScript keeps a lone UTF-16 high surrogate at the cap; Rust drops the split emoji"]
fn very_long_line_with_emoji_split_at_the_page_cap() {
    let prefix = "0123456789".repeat(899) + "012345678";
    let html = format!("<p>{prefix}🙂tail</p>");
    let mut expected: Vec<u16> = prefix.encode_utf16().collect();
    expected.push(0xd83d);
    expected.extend(CUT_NOTE.encode_utf16());

    let actual: Vec<u16> = page_text(&html, "text/html", PAGE_CHARS).encode_utf16().collect();
    assert_eq!(actual.len(), expected.len());
    assert!(actual == expected, "page text differs from the TypeScript UTF-16 output");
}
