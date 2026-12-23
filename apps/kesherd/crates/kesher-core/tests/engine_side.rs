//! K132: ids, arguments and downloads of the side engines and runtimes give what the TypeScript gives
//! (tools/identity/fixtures/engine-side.ts writes the fixture); the quick engines start and stop through a fake.

mod golden;

use kesher_core::engines::side::*;
use kesher_core::json::{Value, Wire};

fn answer(function: &str, i: &Value) -> Value {
    let text = |k: &str| i.get(k).and_then(Value::as_str);
    let s = |k: &str| text(k).unwrap_or_default();
    let n = |k: &str| i.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let device = || if s("device") == "gpu" { Device::Gpu } else { Device::Cpu };
    let word = |v: Option<String>| v.map_or(Value::Null, Value::Str);
    match function {
        "sideId" => Value::Str(side_model_id(s("path"))),
        "quickId" => Value::Str(quick_model_id(device(), s("path"))),
        "quickArgs" => quick_args(device(), n("parallel") as u64, n("threads") as i64).to_value(),
        "smallerBeside" => {
            let size = |p: &str| [("s", 6), ("b", 10), ("m", 7), ("z", 0)].iter().find(|x| x.0 == p).map(|x| x.1);
            word(smaller_beside(i.get("running") == Some(&Value::Bool(true)), text("path"), Some("id"), text("main"), &size))
        }
        "nodeDownload" => {
            let Some(Value::Arr(index)) = i.get("index") else { panic!("index") };
            let index: Vec<_> = index
                .iter()
                .map(|r| (r.get("version").and_then(Value::as_str).unwrap().to_string(), r.get("lts") == Some(&Value::Bool(true)), r.get("files").and_then(Vec::<String>::from_value).unwrap()))
                .collect();
            node_download(&index, s("platform"), s("arch")).map_or(Value::Null, |(url, file, version)| vec![url, file, version].to_value())
        }
        "uvAsset" => Value::Str(uv_asset_name(s("platform"), s("arch"))),
        other => panic!("unknown function {other}"),
    }
}

#[test]
fn the_values_are_those_of_the_typescript() {
    for (line, case) in golden::cases("engine-side") {
        let got = answer(case.get("fn").and_then(Value::as_str).expect("fn"), case.get("in").expect("in"));
        assert_eq!(&got, case.get("out").expect("out"), "{line}");
    }
}

#[derive(Default)]
struct Fake {
    started: Vec<(String, u64)>,
    stopped: Vec<u64>,
    most: u64,
}

impl EngineStarter for Fake {
    fn start(&mut self, _: Device, path: &str, parallel: u64) -> Result<u64, String> {
        self.started.push((path.to_string(), parallel));
        if parallel > self.most {
            return Err("out of memory".into());
        }
        Ok(self.started.len() as u64)
    }
    fn running(&self, handle: u64) -> bool {
        !self.stopped.contains(&handle)
    }
    fn stop(&mut self, handle: u64) {
        self.stopped.push(handle);
    }
}

#[test]
fn a_quick_engine_is_kept_replaced_and_falls_back_to_one() {
    let (mut fake, mut quick) = (Fake { most: 1, ..Fake::default() }, QuickEngines::default());
    assert_eq!(quick.ensure(&mut fake, Device::Gpu, "/m/a.gguf", 4).unwrap(), "quick-gpu/a");
    quick.ensure(&mut fake, Device::Gpu, "/M/A.gguf", 4).unwrap();
    assert_eq!(fake.started, [("/m/a.gguf".to_string(), 4), ("/m/a.gguf".to_string(), 1)]);
    quick.ensure(&mut fake, Device::Gpu, "/m/b.gguf", 1).unwrap();
    assert_eq!((fake.stopped.clone(), quick.loaded(&fake, Device::Gpu), quick.loaded(&fake, Device::Cpu)), (vec![2], Some("/m/b.gguf"), None));
}

#[test]
fn the_launcher_folders_are_found() {
    let root = std::env::temp_dir().join(format!("kesher-runtimes-{}", std::process::id()));
    std::fs::create_dir_all(root.join("v24/bin")).unwrap();
    std::fs::write(root.join("v24/bin/npx"), "").unwrap();
    assert_eq!(runtime_bin_dirs(&root, true), [root.join("v24/bin")]);
    assert!(runtime_bin_dirs(&root, false).is_empty());
    std::fs::remove_dir_all(&root).unwrap();
}
