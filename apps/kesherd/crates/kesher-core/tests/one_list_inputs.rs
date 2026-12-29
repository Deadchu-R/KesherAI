//! R63: `one_list_inputs` answers byte-for-byte as the TypeScript does (`packages/core/src/one-list-inputs.identity.test.ts`).

use std::collections::HashMap;
use std::sync::Arc;

use kesher_core::json::Value;
use kesher_core::one_list_inputs::{
    hardware_pick_json, one_list_items_json, one_list_items_of, one_list_tasks_json, one_list_tasks_of, open_work_items, open_work_items_json, pace_of,
    pace_result_json, params_of, pick_for_hardware, plan_data_json, plan_data_of, rollup_json, rollup_of, rollup_tasks_json, rollup_tasks_of, run_split,
    CardLoad, EtaInputSummary, InboxTaskView, OpenWorkItem, RemoteLoad, SplitOptions, SplitPart, SplitResult, SplitWorker, SystemLoad, WorkItemsCache,
    WorkLineReader,
};

fn parse_str(v: &Value, k: &str) -> Option<String> {
    v.get(k).and_then(Value::as_str).map(str::to_string)
}

fn parse_num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

fn parse_bool(v: &Value, k: &str) -> bool {
    matches!(v.get(k), Some(Value::Bool(true)))
}

fn parse_arr<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    match v.get(k) {
        Some(Value::Arr(items)) => items,
        _ => &[],
    }
}

fn parse_task(v: &Value) -> InboxTaskView {
    InboxTaskView {
        id: parse_str(v, "id").unwrap_or_default(),
        title: parse_str(v, "title").unwrap_or_default(),
        goal: parse_str(v, "goal").unwrap_or_default(),
        note: parse_str(v, "note"),
        status: parse_str(v, "status").unwrap_or_default(),
        category: parse_str(v, "category"),
        size: parse_str(v, "size"),
        max_files: parse_num(v, "maxFiles"),
        risk: parse_str(v, "risk").unwrap_or_default(),
        run_by: parse_str(v, "runBy").unwrap_or_default(),
        started_at: parse_num(v, "startedAt"),
        ended_at: parse_num(v, "endedAt"),
        steps: parse_num(v, "steps"),
    }
}

fn parse_tasks(v: &Value, k: &str) -> Vec<InboxTaskView> {
    parse_arr(v, k).iter().map(parse_task).collect()
}

fn parse_open_items(v: &Value, k: &str) -> Vec<OpenWorkItem> {
    parse_arr(v, k)
        .iter()
        .map(|i| OpenWorkItem {
            id: parse_str(i, "id").unwrap_or_default(),
            category: parse_str(i, "category").unwrap_or_default(),
            name: parse_str(i, "name").unwrap_or_default(),
            text: parse_str(i, "text").unwrap_or_default(),
            section: parse_str(i, "section").unwrap_or_default(),
            size: parse_str(i, "size").unwrap_or_default(),
            marked: parse_bool(i, "marked"),
            waits: parse_bool(i, "waits"),
            why: match i.get("why").and_then(Value::as_str) {
                Some("decision") => Some("decision"),
                Some("login") => Some("login"),
                Some("pc") => Some("pc"),
                Some("approval") => Some("approval"),
                _ => None,
            },
        })
        .collect()
}

fn parse_run_minutes(v: &Value) -> HashMap<String, f64> {
    let mut map = HashMap::new();
    for entry in parse_arr(v, "runMinutes") {
        if let Value::Arr(pair) = entry {
            if let (Some(id), Some(m)) = (pair.first().and_then(Value::as_str), pair.get(1).and_then(Value::as_f64)) {
                map.insert(id.to_string(), m);
            }
        }
    }
    map
}

fn parse_eta_summary(v: &Value) -> EtaInputSummary {
    let run_minutes = parse_run_minutes(v);
    let mut tasks_est_minutes = HashMap::new();
    for entry in parse_arr(v, "tasks") {
        if let Value::Arr(pair) = entry {
            if let (Some(id), Some(est)) = (pair.first().and_then(Value::as_str), pair.get(1)) {
                if let Some(m) = parse_num(est, "estMinutes") {
                    tasks_est_minutes.insert(id.to_string(), m);
                }
            }
        }
    }
    let accuracy = v.get("accuracy").and_then(|a| Some((parse_num(a, "factor")?, parse_num(a, "runs")? as usize)));
    EtaInputSummary { run_minutes, tasks_est_minutes, accuracy }
}

fn parse_load(v: &Value) -> Option<RemoteLoad> {
    if matches!(v, Value::Null) {
        return None;
    }
    let cards = parse_arr(v, "cards")
        .iter()
        .map(|c| CardLoad {
            temp: parse_num(c, "temp").unwrap_or(0.0),
            util: parse_num(c, "util").unwrap_or(0.0),
            mem_used: parse_num(c, "memUsed").unwrap_or(0.0),
            mem_total: parse_num(c, "memTotal").unwrap_or(0.0),
        })
        .collect();
    let system = v.get("system").map(|s| SystemLoad {
        ram_used: parse_num(s, "ramUsed").unwrap_or(0.0),
        ram_total: parse_num(s, "ramTotal").unwrap_or(0.0),
        cpu: parse_num(s, "cpu").unwrap_or(0.0),
        cpu_temp: parse_num(s, "cpuTemp"),
    });
    Some(RemoteLoad { paused: parse_bool(v, "paused"), cooling: parse_bool(v, "cooling"), system_hold: parse_str(v, "systemHold"), cards, system })
}

fn obj(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn split_results_json(rs: &[Option<SplitResult>]) -> Value {
    Value::Arr(
        rs.iter()
            .map(|r| match r {
                None => Value::Null,
                Some(r) => obj(vec![
                    ("title", Value::text(&r.title)),
                    ("computer", Value::text(&r.computer)),
                    ("modelId", Value::text(&r.model_id)),
                    ("ok", Value::Bool(r.ok)),
                    ("text", Value::text(&r.text)),
                ]),
            })
            .collect(),
    )
}

#[test]
fn one_list_inputs_matches_golden_fixture() {
    let fixture = include_str!("fixtures/one_list_inputs.jsonl");
    let mut count = 0usize;
    for (idx, line) in fixture.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        count += 1;
        let case = Value::parse(line).unwrap_or_else(|| panic!("invalid JSON at line {}", idx + 1));
        let func = case.get("fn").and_then(Value::as_str).expect("fn");
        let want = case.get("out").expect("out").write();
        let got = match func {
            "oneListTasksOf" => one_list_tasks_json(&one_list_tasks_of(&parse_tasks(&case, "in"))).write(),
            "oneListItemsOf" => one_list_items_json(&one_list_items_of(case.get("in").and_then(Value::as_str).unwrap_or(""))).write(),
            "workLineReader" => {
                let first_id = parse_str(&case, "firstId").unwrap();
                let md = parse_str(&case, "md").unwrap();
                let mut reads = 0usize;
                let mut reader = WorkLineReader::new(1000.0);
                let no_item = [InboxTaskView { id: "x-1".into(), goal: "no item here".into(), ..InboxTaskView::default() }];
                let with_item = [InboxTaskView { id: "x-2".into(), goal: format!("WORK_LIST item: {first_id}"), ..InboxTaskView::default() }];
                let step1 = reader.lines_for(&no_item, 0.0, || {
                    reads += 1;
                    Some(md.clone())
                })[0]
                    .clone();
                let reads1 = reads;
                let step3 = reader.lines_for(&with_item, 0.0, || {
                    reads += 1;
                    Some(md.clone())
                })[0]
                    .clone();
                let reads2 = reads;
                let step4 = reader.lines_for(&with_item, 500.0, || {
                    reads += 1;
                    Some(md.clone())
                })[0]
                    .clone();
                let reads3 = reads;
                let step5 = reader.lines_for(&with_item, 1500.0, || {
                    reads += 1;
                    Some(md.clone())
                })[0]
                    .clone();
                let reads4 = reads;
                // Note: the JS reader is async so step2 (pre-microtask) is always null; Rust reads synchronously.
                let opt_str = |s: Option<String>| s.map_or(Value::Null, Value::text);
                obj(vec![
                    ("step1", opt_str(step1)),
                    ("reads1", Value::number(reads1 as f64)),
                    ("step2", Value::Null),
                    ("step3", opt_str(step3)),
                    ("reads2", Value::number(reads2 as f64)),
                    ("step4", opt_str(step4)),
                    ("reads3", Value::number(reads3 as f64)),
                    ("step5", opt_str(step5)),
                    ("reads4", Value::number(reads4 as f64)),
                ])
                .write()
            }
            "rollupTasksOf" => rollup_tasks_json(&rollup_tasks_of(&parse_tasks(&case, "tasks"), &parse_run_minutes(&case))).write(),
            "paceOf" => pace_result_json(&pace_of(&parse_tasks(&case, "tasks"))).write(),
            "rollupOf" => {
                let items = parse_open_items(&case, "items");
                let tasks = parse_tasks(&case, "tasks");
                let eta = parse_eta_summary(case.get("eta").unwrap());
                let at = parse_num(&case, "at").unwrap();
                rollup_json(&rollup_of(&items, &tasks, &eta, at, &[])).write()
            }
            "planDataOf" => {
                let items = parse_open_items(&case, "items");
                let tasks = parse_tasks(&case, "tasks");
                let eta = parse_eta_summary(case.get("eta").unwrap());
                let claude = match case.get("claude") {
                    Some(Value::Obj(members)) => members.as_slice(),
                    _ => &[],
                };
                plan_data_json(&plan_data_of(&items, &tasks, &eta, claude, &[])).write()
            }
            "workItemsCache" => {
                let md = parse_str(&case, "md").unwrap();
                let mut reads = 0usize;
                let mut cache = WorkItemsCache::new(1000.0);
                let f1 = cache
                    .fresh(100.0, || {
                        reads += 1;
                        Some(md.clone())
                    })
                    .to_vec();
                let r1 = reads;
                let n1_len = cache
                    .now(500.0, || {
                        reads += 1;
                        Some(md.clone())
                    })
                    .len();
                let r2 = reads;
                let f2_len = cache
                    .fresh(1200.0, || {
                        reads += 1;
                        Some(md.clone())
                    })
                    .len();
                let r3 = reads;
                // Sanity check against open_work_items directly.
                assert_eq!(f1, open_work_items(&md));
                obj(vec![
                    ("f1", open_work_items_json(&f1)),
                    ("r1", Value::number(r1 as f64)),
                    ("n1Len", Value::number(n1_len as f64)),
                    ("r2", Value::number(r2 as f64)),
                    ("f2Len", Value::number(f2_len as f64)),
                    ("r3", Value::number(r3 as f64)),
                ])
                .write()
            }
            "paramsOf" => {
                let id = case.get("in").and_then(Value::as_str).unwrap_or("");
                params_of(id).map_or(Value::Null, Value::number).write()
            }
            "pickForHardware" => {
                let models: Vec<String> = parse_arr(&case, "models").iter().filter_map(Value::as_str).map(str::to_string).collect();
                let load = parse_load(case.get("load").unwrap());
                let preferred = parse_str(&case, "preferred");
                hardware_pick_json(&pick_for_hardware(&models, load.as_ref(), preferred.as_deref())).write()
            }
            "runSplit" => {
                let empty_error = run_split(&[SplitPart { title: "p0".into(), task: "do 0".into() }], &[], &SplitOptions::default()).unwrap_err();
                let w_ok = |name: &str| {
                    let n = name.to_string();
                    SplitWorker {
                        name: name.to_string(),
                        model_id: format!("{name}/m"),
                        turn: Arc::new(move |_sys, user| Ok(format!("{n}: {}", user.split('\n').next_back().unwrap_or("")))),
                    }
                };
                let w_fail = |name: &str| SplitWorker {
                    name: name.to_string(),
                    model_id: format!("{name}/m"),
                    turn: Arc::new(|_sys, _user| Err("offline".to_string())),
                };
                let r_failover = run_split(
                    &[SplitPart { title: "p0".into(), task: "do 0".into() }, SplitPart { title: "p1".into(), task: "עשה 1".into() }],
                    &[w_fail("dead"), w_ok("pc")],
                    &SplitOptions::default(),
                )
                .unwrap();
                let r_all_fail = run_split(&[SplitPart { title: "p0".into(), task: "do 0".into() }], &[w_fail("dead")], &SplitOptions::default()).unwrap();
                let aborted = || true;
                let opts_aborted = SplitOptions { aborted: Some(&aborted), ..SplitOptions::default() };
                let r_aborted = run_split(&[SplitPart { title: "p0".into(), task: "do 0".into() }], &[w_ok("pc")], &opts_aborted).unwrap();
                obj(vec![
                    ("emptyError", Value::text(empty_error)),
                    ("failover", split_results_json(&r_failover)),
                    ("allFail", split_results_json(&r_all_fail)),
                    ("aborted", split_results_json(&r_aborted)),
                ])
                .write()
            }
            other => panic!("unknown fn: {other}"),
        };
        assert_eq!(got, want, "case {} ({func}) mismatch", idx + 1);
    }
    assert!(count > 0);
}
