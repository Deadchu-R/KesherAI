//! SD4.2: pages and slide decks do what the TypeScript does (tools/identity/fixtures/pages-decks.ts writes the
//! fixture; made-up data only).

mod golden;

use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

use kesher_core::json::Value;
use kesher_core::pages_decks as p;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("a list"),
    }
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn now(v: &Value) -> f64 {
    v.get("now").and_then(Value::as_f64).expect("now")
}

fn result(r: Result<Value, p::Refusal>) -> Value {
    match r {
        Ok(ok) => object(vec![("ok", ok)]),
        Err(e) => object(vec![("status", Value::number(f64::from(e.status))), ("message", Value::Str(e.message))]),
    }
}

/// The folder of the case, holding exactly its files.
fn filled(folder: &Path, files: &Value) -> PathBuf {
    let _ = fs::remove_dir_all(folder);
    fs::create_dir_all(folder).expect("a folder");
    let Value::Obj(members) = files else { panic!("files") };
    for (name, content) in members {
        fs::write(folder.join(name), content.as_str().expect("a text")).expect("a file");
    }
    folder.to_path_buf()
}

/// Decks in memory, for the tool.
struct Memory {
    files: RefCell<HashMap<String, String>>,
    now: f64,
}

impl p::Decks for Memory {
    fn get(&self, id: &str) -> Result<Option<Value>, p::Refusal> {
        p::deck_file(Path::new(""), id)?;
        Ok(self.files.borrow().get(id).and_then(|t| Value::parse(t)))
    }
    fn create(&self, title: &str, conv_id: &str) -> Result<Value, p::Refusal> {
        let id = p::chat_deck_id(conv_id);
        let old = self.files.borrow().get(&id).cloned();
        let (new, deck) = p::create_deck(old.as_deref(), &id, p::NewDeck { title, conv_id: Some(conv_id), ..Default::default() }, self.now)?;
        if let Some(new) = new {
            self.files.borrow_mut().insert(id, new);
        }
        Ok(deck)
    }
    fn update(&self, id: &str, edit: &mut dyn FnMut(&mut Value) -> Result<p::Slides, p::Refusal>) -> Result<Value, p::Refusal> {
        let old = self.files.borrow().get(id).cloned();
        let (new, deck) = p::update_deck(old.as_deref(), edit, self.now)?;
        self.files.borrow_mut().insert(id.to_string(), new);
        Ok(deck)
    }
}

fn tool(input: &Value) -> Value {
    let files = HashMap::from([("other".to_string(), text(input, "other").expect("a deck").to_string())]);
    let decks = Memory { files: RefCell::new(files), now: now(input) };
    let (conv, chat_title) = (text(input, "conv").expect("conv"), text(input, "chatTitle").expect("title"));
    let out = items(input.get("inputs").expect("inputs")).iter().map(|i| result(p::run_slides_tool(&decks, conv, chat_title, i, decks.now).map(Value::Str))).collect();
    let saved = decks.files.borrow().get(&p::chat_deck_id(conv)).cloned().map_or(Value::Null, Value::Str);
    object(vec![("out", Value::Arr(out)), ("text", saved)])
}

#[test]
fn pages_and_decks_match_the_typescript() {
    let folder = std::env::temp_dir().join(format!("kesher-pages-{}", std::process::id()));
    let mut checked = 0;
    for (line, case) in golden::cases("pages-decks") {
        let input = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let kind = text(&case, "fn").expect("fn");
        let got = match kind {
            "listPages" => Value::Arr(p::list_pages(&filled(&folder, input))),
            "page" => {
                let dir = filled(&folder, input.get("files").expect("files"));
                result(p::page(&dir, text(input, "id").expect("id")).map(|v| v.unwrap_or(Value::Null)))
            }
            "savePage" => {
                let save = input.get("save").expect("save");
                let save = p::PageSave { title: text(save, "title"), content: text(save, "content") };
                match p::save_page(text(input, "old"), "p1", save, now(input)) {
                    Ok((written, page)) => object(vec![("ok", page), ("text", Value::Str(written))]),
                    Err(e) => result(Err(e)),
                }
            }
            "prompt" => p::page_prompt(text(input, "title").unwrap(), text(input, "content").unwrap(), text(input, "action"), text(input, "instruction"), text(input, "selection")),
            "actions" => Value::Arr(p::PAGE_ACTIONS.iter().map(|(k, v)| Value::Arr(vec![Value::text(*k), Value::text(*v)])).collect()),
            "clean" => p::clean_slide(input.get("raw"), "fallback"),
            "listDecks" => Value::Arr(p::list_decks(&filled(&folder, input))),
            "describe" => Value::Str(p::describe_deck(input)),
            "deck" => {
                let dir = filled(&folder, input.get("files").expect("files"));
                result(p::deck(&dir, text(input, "id").expect("id")).map(|v| v.unwrap_or(Value::Null)))
            }
            "create" => {
                let new = input.get("new").expect("new");
                let slides = new.get("slides").map_or(&[][..], items);
                let new = p::NewDeck { title: text(new, "title").unwrap(), slides, theme: text(new, "theme"), conv_id: text(new, "convId") };
                let (written, deck) = p::create_deck(text(input, "old"), text(input, "id").unwrap(), new, now(input)).expect("a deck");
                object(vec![("text", written.map_or(Value::Null, Value::Str)), ("deck", deck)])
            }
            "save" | "restore" => {
                let change = input.get("input").expect("input");
                let changed = if kind == "save" {
                    p::save_deck(text(input, "old"), change, now(input))
                } else {
                    p::restore_deck(text(input, "old"), change.as_f64().expect("rev"), now(input))
                };
                match changed {
                    Ok((written, _)) => object(vec![("text", Value::Str(written))]),
                    Err(e) => result(Err(e)),
                }
            }
            "tooBig" => {
                let edit = |d: &mut Value| {
                    let Value::Obj(members) = d else { panic!("a deck") };
                    members.push(("pad2".to_string(), Value::Str("x".repeat(20 * 1024 * 1024))));
                    Ok(p::Slides::Replaced)
                };
                result(p::update_deck(Some(r#"{"slides":[],"rev":0}"#), edit, 0.0).map(|(_, d)| d))
            }
            "tool" => tool(input),
            "spec" => p::slides_tool_spec(),
            other => panic!("unknown case {other}"),
        };
        assert_eq!(got.write(), want.write(), "{line}");
        checked += 1;
    }
    let _ = fs::remove_dir_all(&folder);
    assert!(checked > 80, "{checked}");
}
