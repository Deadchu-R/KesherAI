//! Replays `knowledge-index.jsonl` (SD1.1) with the real document reader: the same words, passages, indexing calls,
//! hits, order and tool text.

use std::cell::RefCell;
use std::path::{Path, PathBuf};

use kesher_base::json::Value;
use kesher_core::knowledge_index::{rank, read_bases, text, tool_text, Embedder, Hit, Kind, Knowledge, Reindexed, WebPage, WebPages};
use kesher_tools::KesherTools;

const FIXTURE: &str = include_str!("../../kesher-core/tests/fixtures/knowledge-index.jsonl");

fn str_of<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn list(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn texts(v: Option<&Value>) -> Vec<String> {
    list(v).iter().map(|x| x.as_str().unwrap().to_string()).collect()
}

/// The recording's stand-in model: how often a text speaks of each of four subjects.
#[derive(Default)]
struct Counting {
    calls: RefCell<Vec<(Kind, usize)>>,
}

impl Embedder for Counting {
    fn id(&self) -> String {
        "counting-4".to_string()
    }

    fn embed(&self, list: &[&str], kind: Kind) -> Result<Vec<Vec<f64>>, String> {
        self.calls.borrow_mut().push((kind, list.len()));
        let subjects: [&[&str]; 4] = [&["heron", "crane", "bird", "אנפה"], &["river", "water", "pond", "tide", "נהר"], &["bread", "soup", "flour", "dough", "leeks"], &["game", "rose", "lil", "משחק"]];
        Ok(list
            .iter()
            .map(|t| {
                let t = t.to_lowercase();
                subjects.iter().map(|s| s.iter().map(|w| t.matches(w).count()).sum::<usize>() as f64).chain([0.5]).collect()
            })
            .collect())
    }
}

struct Site(String);

impl WebPages for Site {
    fn fetch(&self, url: &str) -> Option<WebPage> {
        url.ends_with("/tides").then(|| WebPage { content_type: "text/html".to_string(), body: self.0.clone().into_bytes() })
    }
}

fn temp(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("kesher-knowledge-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// The recording's documents and bases.
fn set_up(root: &Path, files: &Value) {
    let Some(Value::Obj(docs)) = files.get("files") else { panic!("no files") };
    for (name, body) in docs {
        write(&root.join("docs").join(name), body.as_str().unwrap());
    }
    let bases: Vec<Value> = list(files.get("bases"))
        .iter()
        .map(|b| {
            let folders = b.get("folder").and_then(Value::as_str).map(|f| Value::text(root.join("docs").join(f).to_str().unwrap()));
            Value::Obj(vec![("id".into(), b.get("id").unwrap().clone()), ("name".into(), b.get("name").unwrap().clone()), ("folders".into(), Value::Arr(folders.into_iter().collect())), ("urls".into(), b.get("urls").unwrap().clone())])
        })
        .collect();
    for model in ["by-words", "with-model"] {
        write(&root.join(model).join("bases.json"), &Value::Arr(bases.clone()).write());
    }
}

fn hit_value(h: &Hit) -> String {
    Value::Obj(vec![("base".into(), Value::text(&h.base)), ("source".into(), Value::text(h.source.replace('\\', "/"))), ("page".into(), Value::number(h.page)), ("text".into(), Value::text(&h.text)), ("score".into(), Value::number(h.score))]).write()
}

#[test]
fn the_same_passages_hits_and_order_as_recorded() {
    let lines: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("a fixture line")).collect();
    let root = temp("replay");
    let files = lines.iter().find(|l| str_of(l, "part") == "files").unwrap();
    set_up(&root, files);
    let site = Site(str_of(files, "page").to_string());
    let embedder = Counting::default();
    let at = |model: bool| (root.join(if model { "with-model" } else { "by-words" }), model);
    let knowledge = |dir: &'_ Path, model: bool| {
        let embedder: Option<&dyn Embedder> = if model { Some(&embedder) } else { None };
        (dir.to_path_buf(), embedder)
    };
    let mut searches = 0;
    for line in &lines {
        let model = line.get("model") == Some(&Value::Bool(true));
        let (dir, _) = at(model);
        let (dir, with) = knowledge(&dir, model);
        let k = Knowledge { dir: &dir, documents: &KesherTools, embedder: with, web: Some(&site) };
        match str_of(line, "part") {
            "words" => assert_eq!(rank::words(str_of(line, "in")), texts(line.get("out"))),
            "passages" => assert_eq!(text::passages_of(str_of(line, "in"), num(line, "size").unwrap() as usize), texts(line.get("out")), "{}", str_of(line, "in")),
            "rank" => {
                let passages = texts(line.get("passages"));
                let got: Vec<(usize, f64)> = rank::rank(&passages.iter().map(String::as_str).collect::<Vec<_>>(), str_of(line, "query"), num(line, "k").unwrap() as usize);
                let want: Vec<(usize, f64)> = list(line.get("out")).iter().map(|h| (num(h, "n").unwrap() as usize, num(h, "score").unwrap())).collect();
                assert_eq!(got, want, "{}", str_of(line, "query"));
            }
            "list" => {
                embedder.calls.borrow_mut().clear();
                let bases = read_bases(&dir);
                for base in &bases {
                    assert_eq!(k.reindex(base), Reindexed::Written, "{}", base.id);
                }
                for (base, want) in bases.iter().zip(list(line.get("out"))) {
                    let got = k.status(base);
                    let n = |key: &str| num(want, key).unwrap() as usize;
                    assert_eq!((base.id.as_str(), got.files, got.passages, got.embedded, got.error), (str_of(want, "id"), n("files"), n("passages"), n("embedded"), None));
                }
                let want: Vec<(Kind, usize)> = list(line.get("embedded")).iter().map(|c| (if str_of(c, "kind") == "doc" { Kind::Doc } else { Kind::Query }, num(c, "texts").unwrap() as usize)).collect();
                assert_eq!(*embedder.calls.borrow(), want);
            }
            "search" => {
                let (query, base) = (str_of(line, "query"), line.get("base").and_then(Value::as_str));
                let hits = k.search(query, base, num(line, "k").map_or(8, |k| k as usize));
                let want: Vec<String> = list(line.get("hits")).iter().map(Value::write).collect();
                assert_eq!(hits.iter().map(hit_value).collect::<Vec<_>>(), want, "{query} {base:?} model {model}");
                assert_eq!(tool_text(query, &k.search(query, base, 8)).replace('\\', "/"), str_of(line, "tool"), "{query} {base:?} model {model}");
                searches += 1;
            }
            _ => {}
        }
    }
    assert!(searches >= 40, "{searches}");
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_later_pass_copies_what_did_not_change_and_leaves_the_app_its_part() {
    let root = temp("later");
    let (dir, docs) = (root.join("index"), root.join("docs"));
    write(&docs.join("a.md"), "The heron waits by the river.");
    write(&docs.join("b.txt"), "Bread and soup.");
    write(&dir.join("bases.json"), &Value::Arr(vec![Value::Obj(vec![("id".into(), Value::text("b1")), ("name".into(), Value::text("One")), ("folders".into(), Value::Arr(vec![Value::text(docs.to_str().unwrap())])), ("urls".into(), Value::Arr(vec![]))])]).write());
    let embedder = Counting::default();
    let k = Knowledge { dir: &dir, documents: &KesherTools, embedder: Some(&embedder), web: None };
    let base = &read_bases(&dir)[0];
    assert_eq!(k.reindex(base), Reindexed::Written);
    assert_eq!(k.reindex(base), Reindexed::Unchanged);
    // Only the changed file is embedded again; the other's vector is copied.
    write(&docs.join("b.txt"), "Fish soup with leeks and bread.");
    embedder.calls.borrow_mut().clear();
    assert_eq!(k.reindex(base), Reindexed::Written);
    assert_eq!(*embedder.calls.borrow(), [(Kind::Doc, 1)]);
    assert_eq!(k.status(base).embedded, 2);
    assert_eq!(k.search("heron", None, 8)[0].source, "a.md");
    assert!(dir.join("b1.2.idx").exists() && !dir.join("b1.1.idx").exists());
    // A new PDF is the app's to read, and so is a run it can resume: the index stays as it was.
    write(&docs.join("c.pdf"), "%PDF");
    assert_eq!(k.reindex(base), Reindexed::LeftToApp);
    assert!(dir.join("b1.2.idx").exists() && !dir.join("b1.3.idx").exists());
    std::fs::remove_file(docs.join("c.pdf")).unwrap();
    write(&dir.join("b1.part.json"), "{}");
    assert_eq!(k.reindex(base), Reindexed::LeftToApp);
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_web_address_is_read_only_through_the_caller() {
    let root = temp("web");
    write(&root.join("bases.json"), r#"[{"id":"w","name":"Web","folders":[],"urls":["http://192.168.1.1/admin"]}]"#);
    // With no reader of web pages nothing is fetched and nothing is indexed.
    let k = Knowledge { dir: &root, documents: &KesherTools, embedder: None, web: None };
    let base = &read_bases(&root)[0];
    assert_eq!(k.reindex(base), Reindexed::Written);
    assert_eq!(k.status(base).files, 0);
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_page_loses_its_tags_and_scripts() {
    assert_eq!(text::html_to_text("<p>a&amp;lt;</p><SCRIPT>x()</script><br/>b <> c<script>open"), " a<\n \nb <> c open");
}
