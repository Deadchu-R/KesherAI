//! UA3.2: the auto-merge policy answers as the TypeScript does (tools/identity/fixtures/automerge-policy.ts writes the
//! fixture; made-up data only). Where the TypeScript's matcher gives up with an error, or a line is one the two matchers
//! read differently (the `match` and `fuzz` sweeps), this side may only be stricter.

mod golden;

use kesher_core::automerge_policy as a;
use kesher_core::json::Value;

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn num(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_f64).expect("a number") as u64
}

fn object(members: Vec<(&str, Value)>) -> Value {
    Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
}

fn strings(items: &[String]) -> Value {
    Value::Arr(items.iter().map(|s| Value::text(s.as_str())).collect())
}

fn list(v: &Value) -> &[Value] {
    let Value::Arr(items) = v else { panic!("a list: {}", v.write()) };
    items
}

fn view(v: Option<a::View>) -> Value {
    let Some(v) = v else { return Value::Null };
    let p = v.policy;
    let mut m = vec![
        ("file", Value::text(a::POLICY_FILE)),
        ("maxFiles", Value::number(p.max_files.into())),
        ("maxLines", Value::number(p.max_lines.into())),
        ("allowedPaths", strings(&p.allowed_paths)),
        ("forbiddenPaths", strings(&p.forbidden_paths)),
        ("protectedPaths", strings(&p.protected_paths)),
        ("forbidTestDeletion", Value::Bool(p.forbid_test_deletion)),
    ];
    m.extend(v.error.map(|e| ("error", Value::text(e))));
    object(m)
}

fn files(v: &Value) -> Vec<a::File> {
    list(v)
        .iter()
        .map(|f| a::File { path: text(f, "path").expect("path").into(), added: num(f, "added"), removed: num(f, "removed"), deleted: f.get("deleted") == Some(&Value::Bool(true)) })
        .collect()
}

#[test]
fn the_fixtures_give_the_typescripts_answers() {
    let cases = golden::cases("automerge-policy");
    assert!(cases.len() > 2000, "{}", cases.len());
    let mut wrong = Vec::new();
    for (line, case) in &cases {
        let out = case.get("o").expect("out");
        let said = || text(case, "i").expect("text");
        let made = match text(case, "fn").expect("fn") {
            "defaults" => Value::Arr(vec![
                strings(&a::protected_defaults()),
                Value::number(a::DEFAULT_MAX_FILES.into()),
                Value::number(a::DEFAULT_MAX_LINES.into()),
                Value::Bool(a::Policy::default().forbid_test_deletion),
            ]),
            "parse" => view(a::read_view(text(case, "i"))),
            // Both directions: what the TypeScript matches is held, what it does not match is not allowed.
            "match" | "fuzz" => {
                let globs: Vec<String> = case.get("globs").map_or_else(|| vec![case.get("g").expect("glob")], |g| list(g).iter().collect()).iter().map(|g| g.as_str().expect("glob").to_string()).collect();
                let paths = list(case.get("paths").expect("paths"));
                for (p, ts) in paths.iter().zip(out.as_str().expect("marks").chars()) {
                    let p = p.as_str().expect("path");
                    if ts == '1' && !a::holds(p, &globs) {
                        wrong.push(format!("looser forbidding {globs:?} {p:?}"));
                    }
                    if ts == '0' && a::allows(p, &globs) {
                        wrong.push(format!("looser allowing {globs:?} {p:?}"));
                    }
                }
                continue;
            }
            "judge" => {
                let v = a::read_view(text(case, "text"));
                let files = files(case.get("files").expect("files"));
                let s = case.get("settings").expect("settings");
                let limits = a::Limits { auto_merge: s.get("autoMerge") == Some(&Value::Bool(true)), max_files: num(s, "maxFiles") as u32, max_lines: num(s, "maxLines") as u32 };
                let t = a::tighten(limits, v.as_ref());
                let tight = object(vec![("autoMerge", Value::Bool(t.auto_merge)), ("maxFiles", Value::number(t.max_files.into())), ("maxLines", Value::number(t.max_lines.into()))]);
                let verdict = a::evaluate(v.as_ref(), &files, case.get("skip") == Some(&Value::Bool(true)));
                let why = a::why(&files, v.as_ref());
                let expected = |key: &str| out.get(key).expect("expected");
                // A line that is not a glob here holds the change, where the TypeScript reads it as matching nothing.
                let mut differ = |what: &str, made: String, ok: bool| {
                    if !ok {
                        wrong.push(format!("{what} {line}\n  made {made}"));
                    }
                };
                differ("tight", tight.write(), tight.write() == expected("tight").write());
                let made = object(vec![("allowed", Value::Bool(verdict.allowed)), ("reasons", strings(&verdict.reasons))]);
                let throws = expected("verdict").as_str() == Some("throws");
                let held = !verdict.allowed && throws;
                differ("verdict", made.write(), held || made.write() == expected("verdict").write());
                let throws = expected("why").as_str() == Some("throws");
                differ("why", strings(&why).write(), (!why.is_empty() && throws) || strings(&why).write() == expected("why").write());
                continue;
            }
            "isTest" => Value::Bool(a::is_test_file(said())),
            "deleted" => strings(&a::deleted_from_diff(said())),
            other => panic!("unknown: {other}"),
        };
        if made.write() != out.write() {
            wrong.push(format!("{line}\n  made {}", made.write()));
        }
    }
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.iter().take(40).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn a_renamed_away_path_counts_as_deleted() {
    let diff = "diff --git a/y.test.ts b/y.ts\nsimilarity index 100%\nrename from y.test.ts\nrename to y.ts\n";
    assert_eq!(a::deleted_from_diff(diff), ["y.test.ts"]);
}
