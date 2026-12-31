//! `docx_service` gives what packages/core/src/docx-service.ts and doc-export.ts give.

use std::cell::RefCell;
use std::path::PathBuf;

use kesher_base::json::Value;
use kesher_core::docx_read::data_url_image;
use kesher_core::docx_service::*;
use kesher_core::zip::{read_zip, Limits};

#[derive(Default)]
struct Store {
    docs: RefCell<Vec<Doc>>,
    calls: RefCell<Vec<Value>>,
}

fn list(items: &[&str]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(*s)).collect())
}

impl Documents for Store {
    fn get(&self, id: &str) -> Option<Doc> {
        self.docs.borrow().iter().find(|d| d.id == id).cloned()
    }
    fn create(&self, title: &str, body: &str, source: Option<&str>) -> Result<Doc, String> {
        let Value::Arr(mut call) = list(&["create", title, body]) else { unreachable!() };
        call.push(source.map_or(Value::Null, Value::text));
        self.calls.borrow_mut().push(Value::Arr(call));
        let id = format!("d{}", self.docs.borrow().len() + 1);
        let doc = Doc { id, title: title.into(), body: body.into(), source: source.map(Into::into) };
        self.docs.borrow_mut().push(doc.clone());
        Ok(doc)
    }
    fn set_source(&self, id: &str, path: &str) -> Result<(), String> {
        self.calls.borrow_mut().push(list(&["source", id, path]));
        for doc in self.docs.borrow_mut().iter_mut().filter(|d| d.id == id) {
            doc.source = Some(path.into());
        }
        Ok(())
    }
}

impl Assets for Store {
    fn get(&self, _: &str) -> Option<Vec<u8>> {
        None
    }
    fn save(&self, _: &[u8], _: &str) -> String {
        "x".into()
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn bytes(base64: &str) -> Vec<u8> {
    data_url_image(&format!("data:image/x;base64,{base64}")).map(|i| i.data).unwrap_or_default()
}

fn parts(data: &[u8]) -> Value {
    let limits = Limits { archive: usize::MAX, files: 100, file: 1 << 20, total: 1 << 22 };
    let files = read_zip(data, &limits).unwrap();
    Value::Arr(files.iter().map(|(n, d)| list(&[n, std::str::from_utf8(d).unwrap()])).collect())
}

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(k, v)| ((*k).into(), v.clone())).collect())
}

#[test]
fn same_as_typescript() {
    let dir = std::env::temp_dir().join(format!("docx-service-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let dir = dir.canonicalize().unwrap();
    let roots: Vec<PathBuf> = vec![dir.clone()];
    let store = Store::default();
    let deps = DocxDeps { docs: &store, assets: &store, roots: &roots };
    // The folder as it reads inside JSON text (Windows: escaped backslashes, with or without `\\?\`).
    let quoted = |s: &str| {
        let json = Value::text(s).write();
        json[1..json.len() - 1].to_string()
    };
    let full = dir.to_string_lossy().into_owned();
    let plain = full.strip_prefix(r"\\?\").unwrap_or(&full);
    let shown = [quoted(&full), quoted(plain)];
    let separator = quoted(std::path::MAIN_SEPARATOR_STR);
    let hide = |v: &Value| {
        shown.iter().fold(v.write(), |out, d| out.replace(&format!("{d}{separator}"), "<dir>/").replace(d.as_str(), "<dir>"))
    };
    let mut prepared = false;
    for (n, line) in include_str!("fixtures/docx_service.jsonl").lines().enumerate() {
        let case = Value::parse(line).unwrap();
        let expected = case.get("expected").unwrap();
        let got = match text(&case, "op") {
            "format" => parse_doc_format(text(&case, "raw")).map_or(Value::Null, |f| Value::text(f.name())),
            "docx" => parts(&doc_to_docx(text(&case, "title"), text(&case, "md")).unwrap()),
            "html" => Value::text(doc_to_html(text(&case, "title"), text(&case, "md"))),
            "tools" => docx_tools(),
            "export" => {
                let pdf = text(&case, "pdf");
                let render = move |_: &str, _: &str| Some(if pdf == "bytes" { vec![1, 2] } else { Vec::new() });
                let render: Option<PdfRenderer<'_>> = if pdf == "none" { None } else { Some(&render) };
                let format = parse_doc_format(text(&case, "format")).unwrap();
                match export_doc(text(&case, "title"), text(&case, "body"), format, render) {
                    Ok(r) => {
                        let data = expected.get("ok").and_then(|o| o.get("data")).and_then(Value::as_str);
                        if let Some(data) = data {
                            assert_eq!(r.data, bytes(data), "case {n}");
                        }
                        let ok = obj(&[
                            ("mimeType", Value::text(r.mime_type)),
                            ("fileName", Value::text(r.file_name)),
                            ("data", data.map_or(Value::Null, Value::text)),
                        ]);
                        obj(&[("ok", ok)])
                    }
                    Err(e) => obj(&[("status", Value::Null), ("error", Value::text(e))]),
                }
            }
            "upload" => {
                store.calls.borrow_mut().clear();
                let data = bytes(text(&case, "file"));
                import_docx(&deps, Source::Upload { name: text(&case, "name"), data: &data }).unwrap();
                Value::Arr(store.calls.borrow().clone())
            }
            "step" => {
                if !prepared {
                    prepared = true;
                    store.docs.borrow_mut().clear();
                    let bare = Doc { id: "bare".into(), title: "T".into(), body: "B".into(), source: None };
                    store.docs.borrow_mut().push(bare);
                    let file = doc_to_docx("קובץ", "שלום world").unwrap();
                    std::fs::write(dir.join("in.docx"), file).unwrap();
                }
                store.calls.borrow_mut().clear();
                let mut input = case.get("input").unwrap().clone();
                if let Value::Obj(fields) = &mut input {
                    for (_, v) in fields.iter_mut().filter(|(k, _)| k == "path") {
                        *v = Value::text(dir.join(v.as_str().unwrap()).to_string_lossy().into_owned());
                    }
                }
                let mut fields = match run_docx_tool(text(&case, "name"), &input, &deps).unwrap() {
                    Ok(output) => vec![("ok".into(), Value::text(output))],
                    Err(e) => vec![
                        ("status".into(), Value::number(f64::from(e.status))),
                        ("error".into(), Value::text(e.message)),
                    ],
                };
                fields.push(("calls".into(), Value::Arr(store.calls.borrow().clone())));
                Value::Obj(fields)
            }
            other => panic!("unknown op {other}"),
        };
        assert_eq!(hide(&got), expected.write(), "case {n}");
    }
    std::fs::remove_dir_all(&dir).unwrap();
}
