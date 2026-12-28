use super::*;

fn chat(json: &str) -> Value {
    Value::parse(json).unwrap()
}

fn date(he: bool) -> String {
    if he { "תאריך".to_string() } else { "2026-01-02".to_string() }
}

const TALK: &str = r#"{"title":"Trip","modelId":"m1","events":[
    {"type":"user","text":"hi there"},
    {"type":"tool_call","name":"read"},
    {"type":"tool_call","name":"read"},
    {"type":"assistant","text":"Hello"}
]}"#;

#[test]
fn markdown_of_a_chat_with_both_sides() {
    assert_eq!(markdown(&chat(TALK), &date), "# Trip\n\n_2026-01-02 · m1_\n\n### You\n\nhi there\n\n### KesherAI\n\n> Tools: read\n\nHello\n");
}

#[test]
fn markdown_of_an_empty_chat() {
    assert_eq!(markdown(&chat(r#"{"title":"Empty","events":[]}"#), &date), "# Empty\n\n_2026-01-02 · KesherAI_\n");
}

#[test]
fn markdown_in_hebrew_uses_hebrew_labels() {
    let c = chat(r#"{"title":"T","events":[{"type":"user","text":"שלום לכולם"},{"type":"assistant","text":"היי"}]}"#);
    let md = markdown(&c, &date);
    assert!(md.contains("_תאריך · KesherAI_"));
    assert!(md.contains("### אני"));
}

#[test]
fn html_without_print_has_no_print_script() {
    let out = html(&chat(TALK), false, &date);
    assert!(out.starts_with("<!doctype html>\n<html lang=\"en\" dir=\"ltr\">"));
    assert!(out.contains("<title>Trip</title>"));
    assert!(out.contains("<div class=\"meta\">2026-01-02 · m1</div>"));
    assert!(out.contains("<section class=\"turn user\">"));
    assert!(!out.contains("<script>"));
}

#[test]
fn html_with_print_opens_the_print_dialog() {
    let out = html(&chat(TALK), true, &date);
    assert!(out.contains("<script>addEventListener('load', () => setTimeout(() => print(), 300));</script>"));
}

#[test]
fn html_escapes_special_characters() {
    let c = chat(r#"{"title":"<b>&","events":[{"type":"user","text":"<script>alert(1)</script> & more"}]}"#);
    let out = html(&c, false, &date);
    assert!(out.contains("<title>&lt;b&gt;&amp;</title>"));
    assert!(out.contains("&lt;script&gt;"));
    assert!(!out.contains("<script>alert"));
}

#[test]
fn file_name_replaces_characters_not_allowed() {
    assert_eq!(file_name(&chat(r#"{"title":"a/b:c*d?"}"#), "md").as_deref(), Some("a b c d.md"));
}

#[test]
fn file_name_of_an_empty_title_is_chat() {
    assert_eq!(file_name(&chat(r#"{"title":"  "}"#), "html").as_deref(), Some("chat.html"));
}

#[test]
fn file_name_cuts_a_long_title() {
    let c = chat(&format!(r#"{{"title":"{}"}}"#, "a".repeat(200)));
    assert_eq!(file_name(&c, "md"), Some(format!("{}.md", "a".repeat(80))));
}
