//! `docx_write` against `markdownToDocx`: what `docx_read` reads of each written file.

use std::fs;

use kesher_base::json::Value;
use kesher_core::docx_read::{data_url_image, docx_lossy_features, docx_to_markdown};
use kesher_core::docx_write::{markdown_to_docx, write_docx_file};

#[test]
fn matches_the_golden_cases() {
    let mut wrong = Vec::new();
    let mut count = 0;
    for line in include_str!("fixtures/docx_write.jsonl").lines() {
        let case = Value::parse(line).unwrap();
        let word = |key: &str| case.get(key).and_then(Value::as_str).unwrap();
        let png = data_url_image(&format!("data:image/png;base64,{}", word("image"))).unwrap().data;
        let data = markdown_to_docx("כותרת <1>", word("md"), &mut |src| src.starts_with("data:").then(|| png.clone())).unwrap();
        let back = docx_to_markdown(&data, &mut |bytes, mime| format!("img:{mime}:{}", bytes.len())).unwrap();
        if back != word("back") {
            wrong.push(format!("{:?}: {back:?} and {:?}", word("md"), word("back")));
        }
        let lossy = Value::Arr(docx_lossy_features(&data).iter().map(Value::text).collect());
        if lossy.write() != case.get("lossy").unwrap().write() {
            wrong.push(format!("{:?}: lossy {} and {}", word("md"), lossy.write(), case.get("lossy").unwrap().write()));
        }
        count += 1;
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
    assert_eq!(count, 24);
}

#[test]
fn keeps_one_copy_of_the_original_and_refuses_the_outside() {
    let dir = std::env::temp_dir().join(format!("kesher-docx-write-{}", std::process::id()));
    let folder = dir.join("documents");
    fs::create_dir_all(&folder).unwrap();
    let file = folder.join("a.docx");
    fs::write(&file, b"first").unwrap();
    let roots = [folder.clone()];
    let at = file.to_str().unwrap();
    assert!(write_docx_file(at, &roots, b"second").unwrap().1);
    assert!(!write_docx_file(at, &roots, b"third").unwrap().1);
    assert_eq!(fs::read(&file).unwrap(), b"third");
    assert_eq!(fs::read(folder.join("a.docx.bak")).unwrap(), b"first");
    assert_eq!(fs::read_dir(&folder).unwrap().count(), 2);
    let outside = dir.join("b.docx");
    assert_eq!(write_docx_file(outside.to_str().unwrap(), &roots, b"x").unwrap_err().status, 403);
    fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn refuses_what_would_grow_without_bound() {
    let wide = format!("|{}\n|-|\n{}", "a|".repeat(1000), "|x|\n".repeat(1000));
    assert!(markdown_to_docx("t", &wide, &mut |_| None).is_err());
    let deep = format!("{}x{}", "~~**".repeat(2000), "**~~".repeat(2000));
    assert!(markdown_to_docx("t", &deep, &mut |_| None).is_ok());
}
