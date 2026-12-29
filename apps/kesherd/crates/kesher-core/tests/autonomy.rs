//! R68: the autonomy loop's decisions answer as the TypeScript does (packages/core/src/autonomy.identity.test.ts).

mod golden;

use kesher_core::autonomy::*;
use kesher_core::json::Value;

fn items(v: &Value) -> &[Value] {
    match v {
        Value::Arr(items) => items,
        _ => panic!("not a list"),
    }
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn number(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn strings(v: &Value) -> Vec<String> {
    items(v).iter().map(|s| s.as_str().expect("text").to_string()).collect()
}

fn files(v: &Value) -> Vec<ChangedFile> {
    items(v).iter().map(|f| ChangedFile { path: text(f, "path").unwrap(), added: number(f, "added").unwrap(), removed: number(f, "removed").unwrap() }).collect()
}

fn settings(v: &Value) -> Settings {
    Settings { auto_merge: v.get("autoMerge") == Some(&Value::Bool(true)), max_files: number(v, "maxFiles").unwrap(), max_lines: number(v, "maxLines").unwrap() }
}

fn texts(v: Vec<String>) -> Value {
    Value::Arr(v.into_iter().map(Value::text).collect())
}

#[test]
fn every_decision_matches() {
    let mut seen = std::collections::BTreeMap::new();
    for (line, case) in golden::cases("autonomy") {
        let name = text(&case, "fn").unwrap();
        let input = case.get("in");
        let out = case.get("out").expect("out");
        let got = match name.as_str() {
            "consts" => {
                let mut members = vec![("CODE_PREFIX", Value::text(CODE_PREFIX)), ("CODE_PATH", Value::text(CODE_PATH))];
                members.push(("VERSION_FILES", texts(VERSION_FILES.iter().map(|s| s.to_string()).collect())));
                members.push(("FOLLOW_VERSION_FILES", texts(FOLLOW_VERSION_FILES.iter().map(|s| s.to_string()).collect())));
                members.push(("REVIEWS_PER_TICK", Value::number(REVIEWS_PER_TICK as f64)));
                Value::Obj(members.into_iter().map(|(k, v)| (k.to_string(), v)).collect())
            }
            "autoMergeWhy" => {
                let input = input.unwrap();
                let c = input.get("c").unwrap();
                let facts = ChangeFacts {
                    size: text(c, "size").unwrap(),
                    files: files(c.get("files").unwrap()),
                    allowed_paths: strings(c.get("allowedPaths").unwrap()),
                    forbidden_paths: strings(c.get("forbiddenPaths").unwrap()),
                    checks_ok: c.get("checksOk") == Some(&Value::Bool(true)),
                    review: text(c, "review"),
                };
                texts(auto_merge_why(&facts, &settings(input.get("s").unwrap())))
            }
            "linesOf" => Value::number(lines_of(&files(input.unwrap()))),
            "onlyReviewMissing" => Value::Bool(only_review_missing(&strings(input.unwrap()))),
            "reReviewDue" => {
                let input = input.unwrap();
                let p = input.get("p").unwrap();
                let facts = PrFacts {
                    stage: text(p, "stage").unwrap(),
                    why: strings(p.get("why").unwrap()),
                    ci: text(p, "ci").unwrap(),
                    size: text(p, "size").unwrap(),
                    files: number(p, "files").unwrap(),
                    lines: number(p, "lines").unwrap(),
                    review_tries: number(p, "reviewTries"),
                    next_review_at: number(p, "nextReviewAt"),
                };
                Value::Bool(re_review_due(&facts, &settings(input.get("s").unwrap()), number(input, "now").unwrap()))
            }
            "nextReviewAt" => {
                let input = input.unwrap();
                Value::number(next_review_at(number(input, "tries").unwrap(), number(input, "now").unwrap()))
            }
            "reviewWhyLine" => {
                let input = input.unwrap();
                Value::text(review_why_line(&text(input, "verdict").unwrap(), &strings(input.get("reasons").unwrap())))
            }
            "releaseBaseline" => {
                let input = input.unwrap();
                let last = input.get("lastRelease").map(|l| (number(l, "at").unwrap(), text(l, "version").unwrap()));
                Value::number(release_baseline(last.as_ref().map(|(at, v)| (*at, v.as_str())), number(input, "since").unwrap(), &text(input, "mainVersion").unwrap(), number(input, "versionCommitAt")))
            }
            other => panic!("unknown function {other}"),
        };
        assert_eq!(got.write(), out.write(), "{name}: {line}");
        *seen.entry(name).or_insert(0) += 1;
    }
    assert_eq!(seen.len(), 8,"every function has cases: {seen:?}");
    assert!(seen.values().all(|n| *n >= 1));
}
