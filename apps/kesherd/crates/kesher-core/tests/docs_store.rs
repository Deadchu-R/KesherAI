use kesher_base::json::Value;
use kesher_core::docs_store::{
    DocChange, DocError, DocExports, DocFile, DocIo, DocStore, ExportedDoc, doc_at_version, doc_store_for,
    doc_tools, find_section,
};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

type Result<T> = std::result::Result<T, DocError>;

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).unwrap().as_str().unwrap()
}

const NOW: &str = "2026-01-02T00:00:00.000Z";

#[derive(Default)]
struct Fake {
    files: RefCell<BTreeMap<PathBuf, String>>,
    changes: RefCell<Vec<Value>>,
    exports: RefCell<Vec<Value>>,
}

impl Fake {
    fn seed_pages(&self) {
        let old = r##"{"title":"ישן","content":"# שלום","updatedAt":"2026-01-01T00:00:00.000Z"}"##;
        for (name, text) in [
            ("p1.json", old), ("bad.json", "{"), ("wrong.json", r#"{"content":42}"#),
            ("עברית.json", old), ("ignore.txt", old),
        ] {
            self.files.borrow_mut().insert(Path::new("pages").join(name), text.into());
        }
    }
}

impl DocIo for Fake {
    fn names(&self, dir: &Path) -> Result<Vec<String>> {
        Ok(self.files.borrow().keys().filter(|path| path.parent() == Some(dir))
            .map(|path| path.file_name().unwrap().to_str().unwrap().into()).collect())
    }

    fn read(&self, path: &Path) -> Result<Option<String>> {
        Ok(self.files.borrow().get(path).cloned())
    }

    fn update_owned(
        &self, file: &DocFile<'_>, change: &mut dyn FnMut(Option<&str>) -> Result<DocChange>,
    ) -> Result<Value> {
        let path = file.path();
        assert_eq!(path.parent(), Some(Path::new("data/docs")));
        assert_eq!(file.data_dir(), Path::new("data"));
        let name = path.file_stem().unwrap().to_str().unwrap();
        assert_eq!(file.owner_name(), format!("doc/{name}"));
        let mut files = self.files.borrow_mut();
        let made = change(files.get(&path).map(String::as_str))?;
        if let Some(text) = made.text {
            files.insert(path, text);
        }
        Ok(made.result)
    }

    fn remove_owned(&self, file: &DocFile<'_>) -> Result<()> {
        let path = file.path();
        assert_eq!(path.parent(), Some(Path::new("data/docs")));
        self.files.borrow_mut().remove(&path);
        Ok(())
    }

    fn write_import(&self, path: &Path, text: &str, mode: u32) -> Result<()> {
        assert_eq!(path.parent(), Some(Path::new("data/docs")));
        assert_eq!(mode, 0o600);
        self.files.borrow_mut().insert(path.into(), text.into());
        Ok(())
    }

    fn uuid(&self) -> String {
        "00000000-0000-4000-8000-000000000001".into()
    }

    fn now_iso(&self) -> String {
        NOW.into()
    }

    fn changed(&self, event: &str, rev: f64) {
        assert!(event.starts_with("change:"));
        if matches!(&event[7..], "chat-c1" | "chat-c2" | "chat-other" | "p1") {
            self.changes.borrow_mut().push(Value::Arr(vec![Value::text(&event[7..]), Value::number(rev)]));
        }
    }
}

impl DocExports for Fake {
    fn export_doc(&self, doc: &Value, format: &str) -> Result<ExportedDoc> {
        match format {
            "md" => {
                let title = field(doc, "title");
                let body = field(doc, "body");
                Ok(ExportedDoc {
                    data: format!("# {title}\n\n{body}\n").into_bytes(),
                    mime_type: "text/markdown".into(),
                    file_name: format!("{title}.md"),
                })
            }
            "pdf" => Err(DocError::new(
                "A PDF cannot be made here (only the KesherAI desktop app on the computer can print one). Export it as Word (docx) or Markdown instead, or use the document's PDF button in the Docs page.",
                None,
            )),
            _ => panic!("unexpected export format {format}"),
        }
    }

    fn save_asset(&self, data: &[u8], mime_type: &str, options: &Value) -> Result<String> {
        self.exports.borrow_mut().push(obj(&[
            ("text", Value::text(std::str::from_utf8(data).unwrap())),
            ("mime", Value::text(mime_type)),
            ("options", options.clone()),
        ]));
        Ok("asset-1".into())
    }
}

#[test]
fn matches_typescript_json_lines() {
    let io = Fake::default();
    io.seed_pages();
    let store = doc_store_for("data/docs");
    let title = || "סיכום".into();
    let [tool] = doc_tools(&store, "c1", &title, None);
    let [export_tool] = doc_tools(&store, "c1", &title, Some(&io));
    let [version_tool] = doc_tools(&store, "c2", &|| "Notes".into(), None);
    let [other_tool] = doc_tools(&store, "c3", &title, None);
    let [empty_tool] = doc_tools(&store, "c4", &String::new, None);

    for (index, line) in include_str!("fixtures/docs_store.jsonl").lines().enumerate() {
        let row = Value::parse(line).unwrap();
        let op = field(&row, "op");
        let args = row.get("args").unwrap();
        let Value::Arr(items) = args else { panic!("case without args") };
        let arg = |i: usize| items[i].as_str().unwrap();
        let number = |n: usize| Value::number(n as f64);
        let result = match op {
            "findSection" => Ok(find_section(arg(0), arg(1)).map_or(Value::Null, |(start, end)| {
                obj(&[("start", number(start)), ("end", number(end))])
            })),
            "docStoreFor" => {
                let _: &DocStore = &store;
                Ok(obj(&[
                    ("same", Value::Bool(Arc::ptr_eq(&store, &doc_store_for("data/docs")))),
                    ("different", Value::Bool(!Arc::ptr_eq(&store, &doc_store_for("data/other")))),
                    ("lexical", Value::Bool(!Arc::ptr_eq(&store, &doc_store_for("data/docs/.")))),
                    ("store", Value::Bool(true)),
                ]))
            }
            "spec" => Ok(tool.spec()),
            "exportSpec" => Ok(export_tool.spec()),
            "tool" => tool.run(&io, &items[0]),
            "export" => export_tool.run(&io, &items[0]),
            "versionTool" => version_tool.run(&io, &items[0]),
            "otherTool" => other_tool.run(&io, &items[0]),
            "emptySectionTool" => empty_tool.run(&io, &items[0]),
            "exports" => Ok(Value::Arr(io.exports.borrow().clone())),
            "create" => store.create(&io, &items[0]),
            "get" => store.get(&io, arg(0)).map(|doc| doc.unwrap_or(Value::Null)),
            "list" => store.list(&io).map(Value::Arr),
            "save" => store.save(&io, arg(0), &items[1]),
            "saveSize" => {
                let body = "א".repeat(items[1].as_f64().unwrap() as usize);
                store.save(&io, arg(0), &obj(&[("body", Value::text(body)), ("rev", items[2].clone())]))
            }
            "update" => store.update(&io, arg(0), false, |doc| {
                let Value::Obj(fields) = doc else { panic!("document is an object") };
                let (_, body) = fields.iter_mut().find(|(key, _)| key == "body").unwrap();
                *body = items[1].clone();
                Ok(())
            }),
            "restore" => store.restore(&io, arg(0), &items[1]),
            "docAtVersion" => store.get(&io, arg(0)).map(|doc| {
                doc_at_version(&doc.unwrap(), &items[1]).unwrap_or(Value::Null)
            }),
            "importPages" => store.import_pages(&io, Path::new(arg(0))).map(number),
            "remove" => store.remove(&io, arg(0)).map(|()| Value::Null),
            "changes" => Ok(Value::Arr(io.changes.borrow().clone())),
            _ => panic!("unknown operation {op}"),
        };
        let (key, result) = match result {
            Ok(value) => ("result", value),
            Err(error) => {
                let mut fields = vec![("message", Value::text(error.message))];
                if let Some(code) = error.status_code {
                    fields.push(("statusCode", Value::number(f64::from(code))));
                }
                ("error", obj(&fields))
            }
        };
        let actual = obj(&[("op", Value::text(op)), ("args", args.clone()), (key, result)]);
        assert_eq!(actual.write(), line, "case {} ({op})", index + 1);
    }
}
