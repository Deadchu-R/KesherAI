//! calibrate.rs against the TypeScript (packages/core/src/calibrate.identity.test.ts writes the cases): the same
//! result for every case, byte for byte.

mod golden;

use kesher_core::calibrate::*;
use kesher_core::json::Value;

#[test]
fn same_as_typescript() {
    let cases = golden::cases("calibrate");
    assert!(cases.len() > 50);
    let mut seen = [0usize; 4];
    for (n, (_, case)) in cases.iter().enumerate() {
        let name = case.get("fn").and_then(Value::as_str).unwrap();
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        let got = match name {
            "parseBench" => {
                seen[0] += 1;
                Value::Arr(parse_bench(input.get("json").and_then(Value::as_str).unwrap()).iter().map(CalRow::to_value).collect())
            }
            "advise" => {
                seen[1] += 1;
                let Some(Value::Arr(rows)) = input.get("rows") else { panic!("no rows") };
                let rows: Vec<CalRow> = rows.iter().map(|r| CalRow::from_value(r).unwrap()).collect();
                advise(&rows).to_value()
            }
            "pickCodeModel" => {
                seen[2] += 1;
                let Some(Value::Arr(models)) = input.get("models") else { panic!("no models") };
                let models: Vec<CandidateModel> = models.iter().map(|m| CandidateModel::from_value(m).unwrap()).collect();
                let fit = |m: &CandidateModel| input.get("fits").and_then(|f| f.get(&m.id)).and_then(Value::as_str).map_or(Fit::Unknown, Fit::from_text);
                pick_code_model(&models, &fit).map_or(Value::Null, |(id, why)| Value::Obj(vec![("id".into(), Value::Str(id)), ("why".into(), Value::Str(why))]))
            }
            "flowRunKind" => {
                seen[3] += 1;
                Value::text(flow_run_kind(input.get("id").and_then(Value::as_str)).as_str())
            }
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), out.write(), "case {n}: {name}");
    }
    assert!(seen.iter().all(|&n| n > 0), "every function has cases: {seen:?}");
}

#[test]
fn a_local_run_is_active_while_it_runs_also_when_it_fails() {
    let runs = LocalRuns::new(|| 5);
    let seen = runs.track(LocalRunKind::Music, "music-ace-step-15", || runs.active());
    assert_eq!(seen, vec![LocalRun { kind: LocalRunKind::Music, source: "music-ace-step-15".into(), since: 5 }]);
    assert!(runs.active().is_empty());
    let failed = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        runs.track(LocalRunKind::Video, "comfyui", || {
            assert_eq!(runs.active().len(), 1);
            panic!("stopped");
        })
    }));
    assert!(failed.is_err());
    assert!(runs.active().is_empty());
}

#[test]
fn runs_are_listed_oldest_first_and_the_shared_instance_starts_empty() {
    let runs = LocalRuns::new(|| 1);
    let seen = runs.track(LocalRunKind::Image, "a", || runs.track(LocalRunKind::ThreeD, "b", || runs.active()));
    assert_eq!(seen.iter().map(|r| r.source.as_str()).collect::<Vec<_>>(), ["a", "b"]);
    assert!(local_runs().active().is_empty());
}
