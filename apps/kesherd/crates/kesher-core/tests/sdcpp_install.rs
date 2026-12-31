//! MD3.3 (MD-09): the image engine's downloads make the calls the TypeScript recorded. Nothing is fetched or unpacked.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use kesher_core::engines::sdcpp_install::*;
use kesher_core::engines::sdcpp_setup::UPSCALER_NOT_SET_UP;
use kesher_core::engines::vision_install::{HubFile, ModelHub};
use kesher_core::json::Value;

const LINUX: Machine<'static> = Machine { platform: "linux", arch: "x64", nvidia: false };

fn items(v: Option<&Value>) -> &[Value] {
    match v {
        Some(Value::Arr(a)) => a,
        _ => &[],
    }
}

fn case(part: &str, why: &str) -> Value {
    let line = include_str!("fixtures/sdcpp.jsonl").lines().map(|l| Value::parse(l).expect("JSON")).find(|l| l.get("part").and_then(Value::as_str) == Some(part)).expect("part");
    items(line.get("cases")).iter().find(|c| c.get("why").and_then(Value::as_str) == Some(why)).expect("case").clone()
}

fn fresh(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sdcpp-install-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("folder");
    dir
}

/// Answers from a case's script and keeps the calls, with paths as the recording writes them.
struct Fake {
    root: PathBuf,
    case: Value,
    calls: Vec<String>,
}

impl Fake {
    fn new(root: &Path, part: &str, why: &str) -> Fake {
        Fake { root: root.to_path_buf(), case: case(part, why), calls: Vec::new() }
    }
    fn shown(&self, p: &Path) -> String {
        p.to_string_lossy().replace(&*self.root.to_string_lossy(), "ROOT").replace('\\', "/")
    }
    fn answer(&self, url: &str) -> Option<Value> {
        self.case.get("script")?.get(url).cloned()
    }
}

impl ModelHub for Fake {
    fn list(&mut self, repo: &str) -> Result<Vec<HubFile>, String> {
        let url = format!("https://huggingface.co/api/models/{repo}/tree/main?recursive=true");
        self.calls.push(format!("get {url}"));
        let answer = self.answer(&url).ok_or("not scripted")?;
        let Some(json) = answer.get("json") else { return Err("the Hub refused".into()) };
        Ok(items(Some(json))
            .iter()
            .map(|f| {
                let path = f.get("path").and_then(Value::as_str).expect("path").to_string();
                let lfs = f.get("lfs");
                let size = lfs.and_then(|l| l.get("size")).or_else(|| f.get("size")).and_then(Value::as_f64).expect("size") as u64;
                HubFile { url: format!("https://huggingface.co/{repo}/resolve/main/{path}"), path, size, sha256: lfs.and_then(|l| l.get("oid")).and_then(Value::as_str).map(str::to_string) }
            })
            .collect())
    }
    fn download(&mut self, file: &HubFile, dest: &Path, label: &str) -> Result<(), String> {
        self.calls.push(format!("download {} {} {} {label}", file.url, self.shown(dest), file.sha256.as_deref().unwrap_or("-")));
        fs::create_dir_all(dest.parent().expect("folder")).and_then(|()| fs::write(dest, b"x")).map_err(|e| e.to_string())
    }
}

impl SdHost for Fake {
    fn get(&mut self, url: &str) -> Result<(u16, String), String> {
        self.calls.push(format!("get {url}"));
        let answer = self.answer(url).ok_or("fetch failed")?;
        let status = answer.get("status").and_then(Value::as_f64).unwrap_or(200.0) as u16;
        Ok((status, answer.get("json").map(Value::write).unwrap_or_default()))
    }
    fn extract(&mut self, archive: &Path, to: &Path) -> Result<(), String> {
        self.calls.push(format!("tar {} {}", archive.file_name().expect("name").to_string_lossy(), self.shown(to)));
        let without = self.case.get("why").and_then(Value::as_str) == Some("the archive has no sd-cli");
        let name = if without { "other" } else { "sd-cli" };
        fs::create_dir_all(to.join("bin")).and_then(|()| fs::write(to.join("bin").join(name), b"x")).map_err(|e| e.to_string())
    }
}

/// The recording's calls in the fake's words.
fn recorded(case: &Value) -> Vec<String> {
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).unwrap_or("-").to_string();
    items(case.get("calls"))
        .iter()
        .filter_map(|c| {
            if c.get("get").is_some() {
                Some(format!("get {}", text(c, "get")))
            } else if let Some(d) = c.get("download") {
                Some(format!("download {} {} {} {}", text(d, "url"), text(d, "dest"), text(d, "sha256"), text(d, "label")))
            } else if c.get("run").and_then(Value::as_str) == Some("tar") {
                let args: Vec<&str> = items(c.get("args")).iter().filter_map(Value::as_str).collect();
                Some(format!("tar {} {}", args[1], args[3]))
            } else {
                None
            }
        })
        .collect()
}

fn error(case: &Value) -> &str {
    case.get("error").and_then(Value::as_str).expect("error")
}

#[test]
fn the_install_is_that_of_the_recording() {
    for why in ["GitHub refuses", "no network", "no download for this computer", "the archive has no sd-cli", "installed, asked twice at once"] {
        let root = fresh("install");
        let mut fake = Fake::new(&root, "install", why);
        let got = install(&root.join("engines/sdcpp"), LINUX, &mut fake);
        assert_eq!(fake.calls, recorded(&fake.case), "{why}");
        match got {
            Ok(path) => assert!(fake.shown(&path).ends_with("master-0000000/bin/sd-cli"), "{why}"),
            Err(e) => assert_eq!(e, error(&fake.case), "{why}"),
        }
        let _ = fs::remove_dir_all(&root);
    }
}

#[test]
fn the_prepare_and_the_upscaler_setup_are_those_of_the_recording() {
    let root = fresh("prepare");
    let (engine, models) = (root.join("engines/sdcpp"), root.join("models"));
    let why = "nothing installed: the engine first, then the files";
    let mut fake = Fake::new(&root, "prepare", why);
    // The hub's listing was scripted by the earlier case.
    let mut script = fake.case.get("script").cloned();
    if let (Some(Value::Obj(all)), Some(Value::Obj(flux))) = (&mut script, case("prepare", "Flux: three files").get("script").cloned()) {
        all.extend(flux);
    }
    if let (Value::Obj(members), Some(script)) = (&mut fake.case, script) {
        members.retain(|(k, _)| k != "script");
        members.push(("script".into(), script));
    }
    assert_eq!(format!("{:.2}", missing(&models, "flux1-schnell.gguf").1), "5.58");
    prepare(&engine, &models, "flux1-schnell.gguf", LINUX, &mut fake).expect("prepared");
    assert_eq!(fake.calls, recorded(&fake.case));
    assert_eq!(missing(&models, "flux1-schnell.gguf"), (Vec::new(), 0.0));

    let root2 = fresh("upscaler");
    let mut fake = Fake::new(&root2, "upscaler", "setup: the engine, then the model, still downloading");
    let (engine, models) = (root2.join("engines/sdcpp"), root2.join("models"));
    let stop = AtomicBool::new(false);
    let png = b"\x89PNG\r\n\x1a\nmade-up";
    assert_eq!(upscale(&engine, &models, LINUX, png, &root2, "1", &stop), Err(UPSCALER_NOT_SET_UP.to_string()));
    setup_upscaler(&engine, &models, LINUX, &mut fake).expect("set up");
    assert_eq!(fake.calls, recorded(&fake.case));
    fake.calls.clear();
    setup_upscaler(&engine, &models, LINUX, &mut fake).expect("nothing to fetch");
    assert!(fake.calls.is_empty());
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&root2);
}
