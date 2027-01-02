//! Replays `knowledge-index.jsonl` (SD1.1) with the real document reader: the same words, passages, indexing calls,
//! hits, order and tool text.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use kesher_base::json::Value;
use kesher_core::knowledge_host::IndexHost;
use kesher_core::knowledge_index::bases::Input;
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
    calls: Mutex<Vec<(Kind, usize)>>,
}

impl Embedder for Counting {
    fn id(&self) -> String {
        "counting-4".to_string()
    }

    fn embed(&self, list: &[&str], kind: Kind) -> Result<Vec<Vec<f64>>, String> {
        self.calls.lock().unwrap().push((kind, list.len()));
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
                embedder.calls.lock().unwrap().clear();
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
                assert_eq!(*embedder.calls.lock().unwrap(), want);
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
    embedder.calls.lock().unwrap().clear();
    assert_eq!(k.reindex(base), Reindexed::Written);
    assert_eq!(*embedder.calls.lock().unwrap(), [(Kind::Doc, 1)]);
    assert_eq!(k.status(base).embedded, 2);
    assert_eq!(k.search("heron", None, 8)[0].source, "a.md");
    assert!(dir.join("b1.2.idx").exists() && !dir.join("b1.1.idx").exists());
    // A new PDF is the app's to read: the index stays as it was.
    write(&docs.join("c.pdf"), "%PDF");
    assert_eq!(k.reindex(base), Reindexed::LeftToApp);
    assert!(dir.join("b1.2.idx").exists() && !dir.join("b1.3.idx").exists());
    // A stopped run the app can resume survives a pass that is left to the app.
    let checkpoint = dir.join("b1.part.json");
    let part = format!(r#"{{"v":2,"gen":3,"dim":0,"count":0,"off":0,"vecModel":"{}","files":[]}}"#, embedder.id());
    write(&checkpoint, &part);
    write(&dir.join("b1.3.idx"), "");
    write(&dir.join("b1.3.vec"), "");
    assert_eq!(k.reindex(base), Reindexed::LeftToApp);
    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), part);
    assert!(dir.join("b1.3.idx").exists() && dir.join("b1.3.vec").exists() && dir.join("b1.2.idx").exists());
    // With nothing changed, as in the app, a checkpoint is not looked at, even one that cannot be resumed.
    std::fs::remove_file(docs.join("c.pdf")).unwrap();
    assert_eq!(k.reindex(base), Reindexed::Unchanged);
    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), part);
    write(&checkpoint, "{}");
    assert_eq!(k.reindex(base), Reindexed::Unchanged);
    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), "{}");
    // The next pass that writes drops it.
    write(&docs.join("a.md"), "The heron left the river today.");
    assert_eq!(k.reindex(base), Reindexed::Written);
    assert!(!checkpoint.exists() && dir.join("b1.3.idx").exists() && !dir.join("b1.2.idx").exists());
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

/// W-7: the recording's indexing and searches through the index host, the bases saved through it.
#[test]
fn the_index_host_replays_the_recording_on_made_up_folders() {
    let lines: Vec<Value> = FIXTURE.lines().map(|l| Value::parse(l).expect("a fixture line")).collect();
    let root = temp("host");
    let files = lines.iter().find(|l| str_of(l, "part") == "files").unwrap();
    set_up(&root, files);
    let model = Arc::new(Counting::default());
    let host = |with: bool| {
        let data = root.join(if with { "with" } else { "without" });
        // Only the ids and names are there first: the folders and pages come in through `save`.
        let names: Vec<Value> = list(files.get("bases")).iter().map(|b| Value::Obj(vec![("id".into(), b.get("id").unwrap().clone()), ("name".into(), b.get("name").unwrap().clone())])).collect();
        write(&data.join("knowledge/bases.json"), &Value::Arr(names).write());
        let embedder = with.then(|| model.clone() as kesher_core::knowledge_host::Model);
        let host = IndexHost::open(&data, Arc::new(KesherTools), embedder, Some(Arc::new(Site(str_of(files, "page").to_string()))));
        for b in list(files.get("bases")) {
            let folder = b.get("folder").and_then(Value::as_str).map(|f| root.join("docs").join(f).to_str().unwrap().to_string());
            let input = Input { id: Some(str_of(b, "id").to_string()), name: str_of(b, "name").to_string(), folders: Some(folder.into_iter().collect()), urls: Some(texts(b.get("urls"))), ..Input::default() };
            host.save(&input, 0.0).unwrap();
        }
        host
    };
    let hosts = [host(false), host(true)];
    let mut searches = 0;
    for line in &lines {
        let with = line.get("model") == Some(&Value::Bool(true));
        let host = &hosts[usize::from(with)];
        match str_of(line, "part") {
            "list" => {
                model.calls.lock().unwrap().clear();
                let done = host.tick(0.0);
                assert!(!done.is_empty() && done.iter().all(|d| d.1 == Reindexed::Written), "{done:?}");
                let got = host.list();
                assert_eq!(got.len(), list(line.get("out")).len());
                for (got, want) in got.iter().zip(list(line.get("out"))) {
                    let n = |key: &str| num(want, key).unwrap() as usize;
                    let s = &got.status;
                    assert_eq!((got.base.id.as_str(), s.files, s.passages, s.embedded, &s.error, got.indexing), (str_of(want, "id"), n("files"), n("passages"), n("embedded"), &None, false));
                }
                let want: Vec<(Kind, usize)> = list(line.get("embedded")).iter().map(|c| (if str_of(c, "kind") == "doc" { Kind::Doc } else { Kind::Query }, num(c, "texts").unwrap() as usize)).collect();
                assert_eq!(*model.calls.lock().unwrap(), want);
            }
            "search" => {
                let (query, base) = (str_of(line, "query"), line.get("base").and_then(Value::as_str));
                let hits = host.search(query, base, num(line, "k").map_or(8, |k| k as usize));
                let want: Vec<String> = list(line.get("hits")).iter().map(Value::write).collect();
                assert_eq!(hits.iter().map(hit_value).collect::<Vec<_>>(), want, "{query} {base:?} model {with}");
                assert_eq!(tool_text(query, &host.search(query, base, 8)).replace('\\', "/"), str_of(line, "tool"), "{query} {base:?} model {with}");
                searches += 1;
            }
            _ => {}
        }
    }
    assert!(searches >= 40, "{searches}");
    std::fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_index_host_watches_removes_and_keeps_what_can_be_resumed() {
    let root = temp("keeps");
    let (dir, docs) = (root.join("knowledge"), root.join("docs"));
    write(&docs.join("a.md"), "The heron waits by the river.");
    let host = IndexHost::open(&root, Arc::new(KesherTools), None, None);
    assert!(!dir.exists() && host.list().is_empty());
    let input = Input { name: "One".into(), folders: Some(vec![docs.to_str().unwrap().into()]), ..Input::default() };
    let id = str_of(&host.save(&input, 0.0).unwrap(), "id").to_string();
    assert_eq!(host.tick(0.0), [(id.clone(), Reindexed::Written)]);
    assert_eq!(host.tick(0.0), []);

    // The first search asks for a pass over each base, later ones do not.
    assert_eq!(host.search("heron", None, 8)[0].source, "a.md");
    assert_eq!(host.tick(0.0), [(id.clone(), Reindexed::Unchanged)]);
    host.search("heron", None, 8);
    assert_eq!(host.tick(0.0), []);

    // A change is indexed once the folder settles.
    write(&docs.join("b.txt"), "Bread and soup.");
    assert_eq!(host.tick(1000.0), []);
    assert_eq!(host.tick(6000.0), [(id.clone(), Reindexed::Written)]);
    assert_eq!(host.list()[0].status.files, 2);

    // A stopped pass's generation goes at the next start, but not while a checkpoint names it.
    let left = dir.join(format!("{id}.9.idx"));
    let checkpoint = dir.join(format!("{id}.part.json"));
    let part = r#"{"v":2,"gen":9,"dim":0,"count":0,"off":0,"files":[]}"#;
    write(&left, "");
    write(&checkpoint, part);
    let again = IndexHost::open(&root, Arc::new(KesherTools), None, None);
    assert_eq!(again.reindex(&id), Some(Reindexed::Unchanged));
    assert!(left.exists());
    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), part);
    // One that names nothing to resume keeps nothing.
    write(&checkpoint, "{}");
    let again = IndexHost::open(&root, Arc::new(KesherTools), None, None);
    assert!(!left.exists());
    assert_eq!(again.reindex(&id), Some(Reindexed::Unchanged));
    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), "{}");

    // Removing takes the index, never the documents; an id that is no base's changes nothing.
    host.remove("bases").unwrap();
    assert_eq!(host.list().len(), 1);
    host.ask(&id);
    host.remove(&id).unwrap();
    assert_eq!(host.tick(20_000.0), []);
    assert_eq!(host.reindex(&id), None);
    assert!(host.list().is_empty() && !dir.join(format!("{id}.man.json")).exists() && docs.join("a.md").exists());
    std::fs::remove_dir_all(&root).unwrap();
}
