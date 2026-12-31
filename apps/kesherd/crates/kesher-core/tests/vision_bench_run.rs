//! MD4.3 (MD-12): the vision bench run and the model download, over fakes.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use kesher_core::engines::vision::catalog;
use kesher_core::engines::vision_bench_run::{begin, run, runs, save_run, BenchSlot, BenchState};
use kesher_core::engines::vision_install::{install, size_gb, HubFile, ModelHub};
use kesher_core::json::Value;
use kesher_core::vision_bench::{bench_tasks, BenchHost, BenchModel, BenchTask, Drawn, GroundResult};

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("{name}-{}", std::process::id()));
    fs::create_dir_all(&dir).expect("folder");
    dir
}

#[derive(Default)]
struct Slot {
    unloaded: bool,
    stop: bool,
}

impl BenchHost for Slot {
    fn load(&mut self, _: &BenchModel) -> Result<f64, String> {
        Ok(1.0)
    }
    fn ground(&mut self, _: &BenchModel, _: &Drawn, _: &str) -> Result<GroundResult, String> {
        Err("no".into())
    }
    fn draw(&mut self, _: &BenchTask) -> Result<Drawn, String> {
        Err("no page".into())
    }
    fn aborted(&self) -> bool {
        self.stop
    }
}

impl BenchSlot for Slot {
    fn unload(&mut self) {
        self.unloaded = true;
    }
}

#[test]
fn refuses_runs_keeps_ten_and_frees_the_card() {
    let root = folder("vision-bench-run");
    let state = Mutex::new(BenchState::default());
    let installed = vec![catalog()[0].id.clone()];
    let code = |r: Result<Vec<BenchModel>, _>| r.map_err(|e: kesher_core::engines::vision_bench_run::Refusal| e.code);
    assert_eq!(code(begin(&state, &[], true, 10)), Err(Some("none-installed")));
    assert_eq!(code(begin(&state, &installed, false, 10)), Err(Some("no-pane")));
    let tasks = bench_tasks();
    let models = begin(&state, &installed, true, tasks.len()).expect("starts");
    assert_eq!(code(begin(&state, &installed, true, 10)), Err(None));

    // The bytes `JSON.stringify({ runs }, null, 1)` writes.
    save_run(&root, Value::parse(r#"{"at":"a","models":[]}"#).expect("JSON")).expect("saved");
    assert_eq!(fs::read_to_string(root.join("vision-bench.json")).expect("file"), "{\n \"runs\": [\n  {\n   \"at\": \"a\",\n   \"models\": []\n  }\n ]\n}");
    for _ in 0..11 {
        save_run(&root, Value::Obj(Vec::new())).expect("saved");
    }
    assert_eq!(runs(&root).len(), 10);

    let mut slot = Slot::default();
    run(&state, &mut slot, &models, &tasks, &root, "now");
    assert!(slot.unloaded);
    assert_eq!(*state.lock().expect("state"), BenchState { running: false, done: tasks.len(), of: tasks.len(), model: None, error: None });
    assert_eq!(runs(&root).last().and_then(|r| r.get("at")).and_then(Value::as_str), Some("now"));

    let models = begin(&state, &installed, true, tasks.len()).expect("starts again");
    let mut slot = Slot { stop: true, ..Slot::default() };
    run(&state, &mut slot, &models, &tasks, &root, "later");
    assert!(slot.unloaded);
    assert_eq!(state.lock().expect("state").error.as_deref(), Some("Stopped."));
    fs::remove_dir_all(&root).expect("own folder");
}

struct Hub(Vec<HubFile>, Vec<PathBuf>);

impl ModelHub for Hub {
    fn list(&mut self, _: &str) -> Result<Vec<HubFile>, String> {
        Ok(self.0.clone())
    }
    fn download(&mut self, _: &HubFile, dest: &Path, _: &str) -> Result<(), String> {
        fs::write(dest, b"x").map_err(|e| e.to_string())?;
        self.1.push(dest.to_path_buf());
        Ok(())
    }
}

#[test]
fn downloads_both_files_once() {
    let dir = folder("vision-install");
    let model = catalog().into_iter().find(|m| m.id == "qwen3-vl-8b").expect("in the catalog");
    let file = |path: &str| HubFile { path: path.into(), url: "u".into(), size: 1 << 30, sha256: None };
    let mut hub = Hub(Vec::new(), Vec::new());
    assert_eq!(install(&dir, &model, &mut hub), Err(format!("{} has no model file that KesherAI knows.", model.repo)));
    hub.0 = vec![file("Qwen3VL-8B-Instruct-Q4_K_M.gguf"), file("mmproj-Qwen3VL-8B-Instruct-F16.gguf")];
    assert_eq!(size_gb(&model, &mut hub), Some(2.0));
    install(&dir, &model, &mut hub).expect("installed");
    install(&dir, &model, &mut hub).expect("already there");
    assert_eq!(hub.1.len(), 2);
    fs::remove_dir_all(&dir).expect("own folder");
}
