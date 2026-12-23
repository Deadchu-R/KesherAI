//! K93: the Changes panel's git steps and texts are those of the TypeScript (tools/identity/fixtures/git-panel.ts
//! writes the fixture).

mod golden;

use std::fs;
use std::path::Path;
use std::process::Command;

use kesher_core::git_panel::*;
use kesher_core::json::{Value, Wire};

fn setup(root: &Path) {
    let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(root).status().expect("git").success(), "{args:?}");
    git(&["init", "-q", "-b", "main"]);
    for (key, value) in [("user.name", "Made Up"), ("user.email", "made@up.invalid"), ("core.autocrlf", "false"), ("commit.gpgsign", "false"), ("diff.noprefix", "false"), ("diff.mnemonicprefix", "false"), ("core.abbrev", "7")] {
        git(&["config", key, value]);
    }
    fs::write(root.join("a.txt"), "one\ntwo\nthree\n").expect("a file");
    git(&["add", "-A"]);
    git(&["commit", "-qm", "first\n\nbody of the first"]);
    fs::write(root.join("a.txt"), "one\n2\nthree\n").expect("a file");
    fs::write(root.join("new.txt"), "fresh\n").expect("a file");
}

#[test]
fn the_values_are_those_of_the_typescript() {
    let root = std::env::temp_dir().join(format!("kesherd-git-panel-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).expect("a folder");
    setup(&root);
    let mut wrong = Vec::new();
    for (line, case) in golden::cases("git-panel") {
        let i = case.get("in").expect("in");
        let text = |k: &str| i.get(k).and_then(Value::as_str);
        let t = |k: &str| text(k).expect(k);
        let flag = |k: &str| i.get(k) == Some(&Value::Bool(true));
        let list = |k: &str| i.get(k).and_then(Vec::<String>::from_value).expect("a list");
        let str = Value::Str;
        let got = match case.get("fn").and_then(Value::as_str).expect("fn") {
            "branch" => Value::Bool(valid_branch(t("name"))),
            "clean" => str(clean_message(t("text"))),
            "commitPrompt" => str(commit_prompt(t("diff"), &list("recent"), i.get("budget").and_then(Value::as_f64).expect("budget") as usize)),
            "compare" => str(compare_url(t("slug"), t("base"), t("head"))),
            "prPrompt" => str(pr_prompt(t("log"), t("stat"))),
            "prText" => {
                let (title, body) = parse_pr_text(t("text"));
                Value::Arr(vec![str(title), str(body)])
            }
            "numbered" => str(numbered_diff(t("diff"))),
            "reviewPrompt" => str(review_prompt(t("diff"))),
            "review" => Value::Arr(
                parse_review(t("text"), &list("files"))
                    .into_iter()
                    .map(|f| Value::Obj(vec![("file".into(), str(f.file)), ("line".into(), Value::number(f.line)), ("severity".into(), str(f.severity.into())), ("note".into(), str(f.note))]))
                    .collect(),
            ),
            "tokenEnv" => Value::Arr(github_token_env(t("token"), t("count").parse().unwrap_or(0)).into_iter().map(|(k, v)| Value::Arr(vec![str(k), str(v)])).collect()),
            "diff" => str(git_diff(&root, text("path"), flag("untracked")).0),
            "commit" => {
                let (result, sha) = git_commit(&root, t("message"));
                let mut out = vec![Value::Bool(result.ok)];
                if t("message").contains("second") {
                    out.push(Value::Bool(sha.is_some()));
                }
                Value::Arr(out)
            }
            "recent" => recent_messages(&root, 8).to_value(),
            "switch" => Value::Bool(git_switch(&root, t("name"), flag("create")).ok),
            "branches" => {
                let (current, mut local, remote) = git_branches(&root);
                local.sort();
                Value::Arr(vec![current.map_or(Value::Null, str), local.to_value(), remote.to_value()])
            }
            "push" => Value::Bool(git_push(&root, None).ok),
            "pull" => Value::Bool(git_pull(&root).ok),
            other => panic!("unknown function {other}"),
        };
        if &got != case.get("out").expect("out") {
            wrong.push(format!("{:.600}\n  rust: {:.600}", line, got.write()));
        }
    }
    let _ = fs::remove_dir_all(&root);
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(8).cloned().collect::<Vec<_>>().join("\n"));
}
