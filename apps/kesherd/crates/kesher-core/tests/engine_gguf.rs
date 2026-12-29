//! K126: the GGUF header reader and the model folder scans answer as the TypeScript does (tools/identity/fixtures/gguf.ts).

mod golden;

use std::fs::{self, File};
use std::path::{Path, PathBuf};

use kesher_core::engines::gguf::*;
use kesher_core::json::Value;

fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    match v.get(key) {
        Some(Value::Arr(items)) => items,
        _ => panic!("no list {key}"),
    }
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_else(|| panic!("no text {key}"))
}

fn number(x: f64) -> Value {
    if x.is_finite() { Value::number(x) } else { Value::Obj(vec![("num".into(), Value::text(if x.is_nan() { "NaN" } else { "Infinity" }))]) }
}

fn header(h: Option<&GgufHeader>) -> String {
    let Some(h) = h else { return "null".into() };
    let big = |n: String| Value::Obj(vec![("big".into(), Value::text(n))]);
    let entries = h.iter().map(|(k, v)| {
        let value = match v {
            GgufValue::Number(n) => number(*n),
            GgufValue::U64(n) => big(n.to_string()),
            GgufValue::I64(n) => big(n.to_string()),
            GgufValue::Bool(b) => Value::Bool(*b),
            GgufValue::String(s) => Value::text(s.clone()),
        };
        Value::Arr(vec![Value::text(k.clone()), value])
    });
    Value::Arr(entries.collect()).write()
}

struct Temp(PathBuf);

impl Temp {
    fn new(name: &str) -> Temp {
        let dir = std::env::temp_dir().join(format!("k126-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Temp(dir)
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn cases(of: &str) -> Vec<Value> {
    golden::cases("gguf").into_iter().map(|(_, c)| c).filter(|c| text(c, "fn") == of).collect()
}

#[test]
fn headers_match() {
    let temp = Temp::new("headers");
    let all = cases("header");
    assert!(all.len() > 40);
    for (i, case) in all.iter().enumerate() {
        let hex = text(case, "hex");
        let bytes: Vec<u8> = (0..hex.len()).step_by(2).map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap()).collect();
        let path = temp.0.join(format!("h{i}.gguf"));
        fs::write(&path, bytes).unwrap();
        let want = |key: &str| case.get(key).unwrap().write();
        let whole = read_gguf_header(&path).ok();
        assert_eq!(header(whole.as_ref()), want("all"), "case {i}");
        let max = case.get("max").and_then(Value::as_f64).unwrap() as u64;
        assert_eq!(header(read_gguf_header_with(&path, max, |_| false).ok().as_ref()), want("some"), "case {i}");
        assert_eq!(header(read_gguf_header_with(&path, 4 * 1024 * 1024, |k| k.starts_with("tokenizer.")).ok().as_ref()), want("model"), "case {i}");
        assert_eq!(number(mtp_layers(&path)).write(), want("mtp"), "case {i}");
        assert_eq!(whole.as_ref().and_then(active_fraction_from).map_or(Value::Null, Value::number).write(), want("fraction"), "case {i}");
        assert_eq!(active_fraction_of(&path).map_or(Value::Null, Value::number).write(), want("fractionOf"), "case {i}");
    }
}

#[test]
fn folder_scans_and_choices_match() {
    let temp = Temp::new("scan");
    let case = cases("scan").remove(0);
    for file in list(&case, "tree") {
        let path = temp.0.join(text(file, "path"));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, file.get("text").and_then(Value::as_str).unwrap_or("GGUF")).unwrap();
        if let Some(size) = file.get("size").and_then(Value::as_f64) {
            File::options().write(true).open(&path).unwrap().set_len(size as u64).unwrap();
        }
    }
    // The fixtures name paths with `/`.
    let rel = |p: &Path| p.strip_prefix(&temp.0).unwrap().to_string_lossy().replace('\\', "/");
    let mut found = Vec::new();
    for scan in list(&case, "scans") {
        let folder = ModelFolder { folder: temp.0.join(text(scan, "dir")), source: text(scan, "source").to_string() };
        let models = scan_folder(&folder, scan.get("depth").and_then(Value::as_f64).unwrap() as usize);
        let got: Vec<(String, String, f64, String, &str)> = models
            .iter()
            .map(|m| {
                let format = match m.format {
                    ModelFormat::Gguf => "gguf",
                    ModelFormat::Safetensors => "safetensors",
                    ModelFormat::Other => "other",
                };
                (rel(&m.path), m.name.clone(), m.size as f64, m.source.clone(), format)
            })
            .collect();
        let mut want: Vec<(String, String, f64, String, &str)> = list(scan, "models")
            .iter()
            .map(|m| (text(m, "path").into(), text(m, "name").into(), m.get("size").and_then(Value::as_f64).unwrap(), text(m, "source").into(), text(m, "format")))
            .collect();
        // The fixture's order is Node's on Linux (by bytes). On Windows the app's scan and kesherd's both take the file
        // system's: by name, regardless of case. Ollama's models come in their manifests' order, not their blobs'.
        if cfg!(windows) && !want.iter().any(|m| m.0.contains("/blobs/")) {
            want.sort_by_cached_key(|m| m.0.split('/').map(str::to_uppercase).collect::<Vec<_>>());
        }
        assert_eq!(got, want, "{} {}", text(scan, "dir"), text(scan, "source"));
        found.extend(models);
    }
    for one in list(&case, "lists") {
        let depth = one.get("depth").and_then(Value::as_f64).unwrap() as usize;
        let got: Vec<String> = list_gguf_files(&temp.0, depth).iter().map(|p| rel(p)).collect();
        let want: Vec<&str> = list(one, "files").iter().filter_map(Value::as_str).collect();
        assert_eq!(got, want, "depth {depth}");
    }
    let picked = |m: Option<&FoundModel>| m.map(|m| rel(&m.path));
    let want = |v: &Value| v.get("path").and_then(Value::as_str).map(str::to_string);
    for one in list(&case, "matches") {
        let mut wanted = want(one);
        // Two files of one size match here and the first found wins: on Windows the file system lists the copy first.
        if cfg!(windows) && wanted.as_deref() == Some("pick/Demo-7B-q4_k_m.gguf") {
            wanted = Some("pick/demo-7b-Q4_K_M-copy.gguf".to_string());
        }
        assert_eq!(picked(match_recommended(&found, text(one, "repo"), text(one, "pattern")).unwrap()), wanted, "{}", text(one, "repo"));
    }
    for one in list(&case, "embeddings") {
        let models: Vec<FoundModel> = list(one, "paths").iter().map(|p| found.iter().find(|m| Some(rel(&m.path).as_str()) == p.as_str()).unwrap().clone()).collect();
        assert_eq!(picked(pick_embedding(&models)), want(one));
    }
}

#[test]
fn known_folders_and_containment_match() {
    let slashes = |p: &Path| p.to_string_lossy().replace('\\', "/");
    for case in cases("known") {
        let got: Vec<(String, String)> = known_model_folders(Path::new("/home/user"), |key| case.get("env").and_then(|e| e.get(key)).and_then(Value::as_str).map(Into::into))
            .into_iter()
            .map(|f| (slashes(&f.folder), f.source))
            .collect();
        let want: Vec<(String, String)> = list(&case, "out")
            .iter()
            .map(|pair| match pair {
                Value::Arr(p) => (p[0].as_str().unwrap().to_string(), p[1].as_str().unwrap().to_string()),
                _ => panic!("a pair"),
            })
            .collect();
        assert_eq!(got, want);
    }
    for case in cases("inside") {
        let folders: Vec<PathBuf> = list(&case, "folders").iter().filter_map(Value::as_str).map(PathBuf::from).collect();
        assert_eq!(Some(&Value::Bool(inside_any(Path::new(text(&case, "path")), &folders))), case.get("out"), "{}", case.write());
    }
}

#[test]
fn whole_computer_scan_takes_each_folder_once() {
    let temp = Temp::new("computer");
    let path = temp.0.join("models/a.gguf");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    File::create(&path).unwrap().set_len(50 * 1024 * 1024).unwrap();
    let folder = ModelFolder { folder: temp.0.join("models"), source: "Folder".into() };
    let again = ModelFolder { folder: temp.0.join("models/x/.."), source: "Again".into() };
    let got = scan_computer(&[folder.clone(), again], &temp.0, |_| None);
    assert_eq!(got.len(), 1);
    assert_eq!(got[0].0, folder);
    assert!(looks_like_gguf(&path));
    assert!(!looks_like_gguf(temp.0.join("missing")));
}

/// Hugging Face snapshots link to their blobs.
#[cfg(unix)]
#[test]
fn a_linked_model_file_is_found_with_its_target_size() {
    let temp = Temp::new("link");
    let blob = temp.0.join("blob");
    File::create(&blob).unwrap().set_len(50 * 1024 * 1024).unwrap();
    let snapshots = temp.0.join("snapshots");
    fs::create_dir(&snapshots).unwrap();
    std::os::unix::fs::symlink(&blob, snapshots.join("m.gguf")).unwrap();
    let models = scan_folder(&ModelFolder { folder: snapshots, source: "Folder".into() }, 7);
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].size, 50 * 1024 * 1024);
}
