use std::collections::BTreeMap;

use kesher_base::json::Value;
use kesher_core::playtest_receipt::{
    anomaly_severity, build_receipt, detect_anomalies, find_receipt_files, load_receipt,
    receipt_dir, receipt_tool_output, save_receipt, ReceiptEntry, ReceiptFs, ReceiptRun,
};

const GOLDEN: &str = include_str!("fixtures/playtest_receipt.jsonl");

#[derive(Default)]
struct FakeFs {
    files: BTreeMap<String, Option<String>>,
    calls: Vec<(String, String)>,
    fail_at: Option<String>,
}

fn canonical(path: &str) -> String {
    if cfg!(windows) { path.replace('\\', "/") } else { path.into() }
}

impl FakeFs {
    fn with_disk(disk: Option<&Value>) -> Self {
        let mut fs = Self::default();
        if let Some(Value::Obj(entries)) = disk {
            for (path, contents) in entries {
                fs.make_dirs(path.rsplit_once('/').unwrap().0);
                fs.files.insert(path.clone(), contents.as_str().map(str::to_owned));
            }
        }
        fs
    }

    fn make_dirs(&mut self, path: &str) {
        if let Some((parent, _)) = path.rsplit_once('/') { self.make_dirs(parent); }
        self.files.entry(path.into()).or_insert(None);
    }

    fn call(&mut self, action: &str, path: &str) -> Result<String, String> {
        let path = canonical(path);
        self.calls.push((action.into(), path.clone()));
        if self.fail_at.as_deref() == Some(&path) { Err("simulated disk error".into()) } else { Ok(path) }
    }
}

impl ReceiptFs for FakeFs {
    fn create_dir_all(&mut self, path: &str) -> Result<(), String> {
        let path = self.call("mkdir", path)?;
        self.make_dirs(&path);
        Ok(())
    }

    fn write_file(&mut self, path: &str, text: &str) -> Result<(), String> {
        let path = self.call("write", path)?;
        self.files.insert(path, Some(text.into()));
        Ok(())
    }

    fn read_file(&mut self, path: &str) -> Result<String, String> {
        let path = self.call("read", path)?;
        self.files.get(&path).and_then(Clone::clone).ok_or_else(|| "missing file".into())
    }

    fn read_dir(&mut self, path: &str) -> Result<Vec<ReceiptEntry>, String> {
        let path = self.call("readdir", path)?;
        if self.files.get(&path) != Some(&None) { return Err("missing directory".into()); }
        let prefix = format!("{path}/");
        Ok(self.files.range(prefix.clone()..)
            .map_while(|(path, contents)| path.strip_prefix(&prefix).map(|name| (name, contents)))
            .filter(|(name, _)| !name.contains('/'))
            .map(|(name, contents)| ReceiptEntry { name: name.into(), is_dir: contents.is_none() })
            .collect())
    }
}

fn obj(fields: &[(&str, Value)]) -> Value {
    Value::Obj(fields.iter().map(|(key, value)| ((*key).into(), value.clone())).collect())
}

fn run_case(case: &Value) -> Result<Option<Value>, String> {
    let Value::Arr(args) = case.get("args").unwrap() else { panic!("missing args"); };
    let mut fs = FakeFs::with_disk(case.get("disk"));
    let ready = |value| Ok(Some(value));
    match case.get("fn").and_then(Value::as_str).unwrap() {
        "receiptDir" => ready(Value::text(canonical(&receipt_dir(&args[0], &args[1], &args[2])?))),
        "saveReceipt" => {
            let path = canonical(&save_receipt(&mut fs, &args[0], &args[1], &args[2])?);
            assert_eq!(fs.calls, [
                ("mkdir".into(), path.rsplit_once('/').unwrap().0.into()),
                ("write".into(), path.clone()),
            ]);
            let contents = fs.files.get(&path).unwrap().as_deref().unwrap();
            ready(obj(&[("path", Value::text(path)), ("text", Value::text(contents))]))
        }
        "findReceiptFiles" => ready(Value::Arr(find_receipt_files(&mut fs, &args[0], &args[1])?
            .iter().map(|path| Value::text(canonical(path))).collect())),
        "loadReceipt" => load_receipt(&mut fs, &args[0], &args[1], &args[2]),
        "detectAnomalies" => ready(detect_anomalies(&args[0], &args[1], args.get(2).unwrap_or(&Value::Null))?),
        "anomalySeverity" => Ok(anomaly_severity(&args[0]).map(Value::text)),
        "buildReceipt" => ready(build_receipt(&ReceiptRun {
            anomaly: &args[0], sample: &args[1], engine: &args[2], project: &args[3],
            scene: &args[4], logs: &args[5], screenshot_path: &args[6],
            total_seconds: &args[7], agent_phase: &args[8],
        }, "00000000-0000-4000-8000-000000000077", "2026-12-29T10:11:12.000Z")?),
        name => panic!("unknown golden function {name}"),
    }
}

#[test]
fn typescript_identity() {
    for line in GOLDEN.lines() {
        let case = Value::parse(line).expect("golden JSON");
        let function = case.get("fn").and_then(Value::as_str).unwrap();
        let result = if function == "receiptToolOutput" {
            let Value::Arr(args) = case.get("args").unwrap() else { panic!("missing args"); };
            receipt_tool_output(&args[0], args.get(1)).map(|output| Some(output.write()))
        } else {
            run_case(&case).map(|value| value.map(|value| value.write()))
        };
        let actual = match result {
            Ok(Some(json)) => format!("{{\"ok\":{json}}}"),
            Ok(None) => "{}".into(),
            Err(error) => obj(&[("error", Value::text(error))]).write(),
        };
        let (_, expected) = line.rsplit_once(",\"result\":").unwrap();
        assert_eq!(actual, &expected[..expected.len() - 1], "{function} / {}",
            case.get("label").unwrap().write());
    }
}

#[test]
fn build_receipt_reads_fps_before_other_sample_fields() {
    let run = ReceiptRun {
        anomaly: &Value::Null,
        sample: &Value::Null,
        engine: &Value::Null,
        project: &Value::Null,
        scene: &Value::Null,
        logs: &Value::Null,
        screenshot_path: &Value::Null,
        total_seconds: &Value::Null,
        agent_phase: &Value::Null,
    };
    assert_eq!(
        build_receipt(&run, "", ""),
        Err("Cannot read properties of null (reading 'fps')".into()),
    );
}

#[test]
fn find_discards_partial_results_and_load_propagates_read_errors() {
    let root = Value::text("data");
    let project = Value::text("game");
    let mut fs = FakeFs::with_disk(Some(&obj(&[
        ("data/playtest-receipts/game/2026-12-28/one.json", Value::text("{}")),
        ("data/playtest-receipts/game/2026-12-29/two.json", Value::text("{}")),
    ])));
    fs.fail_at = Some("data/playtest-receipts/game/2026-12-29".into());
    assert_eq!(find_receipt_files(&mut fs, &root, &project), Ok(Vec::new()));
    assert_eq!(fs.calls, [
        ("readdir".into(), "data/playtest-receipts/game".into()),
        ("readdir".into(), "data/playtest-receipts/game/2026-12-28".into()),
        ("readdir".into(), "data/playtest-receipts/game/2026-12-29".into()),
    ]);

    fs.fail_at = Some("data/playtest-receipts/game/2026-12-28/one.json".into());
    assert_eq!(load_receipt(&mut fs, &root, &project, &Value::text("one")), Err("simulated disk error".into()));
    assert_eq!(fs.calls.last().unwrap(),
        &("read".into(), "data/playtest-receipts/game/2026-12-28/one.json".into()));
}
