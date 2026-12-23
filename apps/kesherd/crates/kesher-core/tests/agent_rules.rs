//! The permission rules answer as the TypeScript does: replays `fixtures/agent-rules.tsv`, which
//! packages/agent/src/kesherd-rules-parity.test.ts writes and checks.

use kesher_core::agent_rules::*;

/// The fixture's fields: tab separated, with `\\`, `\t`, `\n` and `\r` escaped.
fn fields(line: &str) -> Vec<String> {
    line.split('\t')
        .map(|f| {
            let mut out = String::new();
            let mut chars = f.chars();
            while let Some(c) = chars.next() {
                out.push(if c != '\\' {
                    c
                } else {
                    match chars.next() {
                        Some('t') => '\t',
                        Some('n') => '\n',
                        Some('r') => '\r',
                        other => other.expect("an escape"),
                    }
                });
            }
            out
        })
        .collect()
}

fn opt(value: Option<&str>) -> String {
    value.map_or("-".into(), |v| format!("={v}"))
}

const WORKSPACES: [Option<&str>; 3] = [None, Some(r"C:\Work\game"), Some("/home/u/proj")];

#[test]
fn matches_the_typescript() {
    let mut wrong = Vec::new();
    let mut seen = 0;
    for line in include_str!("fixtures/agent-rules.tsv").lines() {
        let f = fields(line);
        let f: Vec<&str> = f.iter().map(String::as_str).collect();
        let (got, want): (Vec<String>, &[&str]) = match f[0] {
            "split" => (split_compound(f[1]), &f[2..]),
            "words" => (command_words(f[1]), &f[2..]),
            "write" => (vec![opt(policy_write_target(f[1]).as_deref())], &f[2..]),
            "danger" => (vec![opt(danger_reason(f[2], WORKSPACES[f[1].parse::<usize>().unwrap()]))], &f[3..]),
            "outside" => (vec![opt(delete_outside(f[2], WORKSPACES[f[1].parse::<usize>().unwrap()]).as_deref())], &f[3..]),
            "classify" => {
                let v = classify_command(f[1], WORKSPACES[1]);
                (vec![v.level.name().into(), v.blocked.to_string(), v.reason], &f[2..])
            }
            "summary" => {
                let v = classify_command(f[1], WORKSPACES[1]);
                (vec![approval_summary(v.level, v.blocked, f[1])], &f[2..])
            }
            "path" => (vec![is_policy_path(f[1]).to_string(), opt(policy_file_ask(Risk::Write, Some(f[1])).as_deref())], &f[2..]),
            "decide" => {
                let mode = match f[1] {
                    "plan" => Mode::Plan,
                    "ask" => Mode::Ask,
                    "auto-edit" => Mode::AutoEdit,
                    _ => Mode::Auto,
                };
                let risk = match f[2] {
                    "safe" => Risk::Safe,
                    "read" => Risk::Read,
                    "write" => Risk::Write,
                    _ => Risk::Exec,
                };
                let (action, reason) = match decide(mode, risk, f[3] == "true", f[4].strip_prefix('='), None) {
                    Verdict::Allow => ("allow", String::new()),
                    Verdict::Ask(r) => ("ask", r),
                    Verdict::Deny(r) => ("deny", r),
                };
                (vec![action.into(), reason], &f[5..])
            }
            "field" => {
                let field = FormField {
                    name: f[1].into(),
                    id: f[2].into(),
                    kind: f[3].into(),
                    autocomplete: f[4].into(),
                    label: f[5].into(),
                    placeholder: f[6].into(),
                };
                (vec![opt(sensitive_field(&field))], &f[7..])
            }
            other => panic!("unknown line kind {other}"),
        };
        seen += 1;
        if got != want {
            wrong.push(format!("{} {:?}: rust {got:?}, ts {want:?}", f[0], f[1]));
        }
    }
    assert!(seen > 5000, "the fixture was read");
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(25).cloned().collect::<Vec<_>>().join("\n"));
}

#[test]
fn stricter_than_the_typescript() {
    assert!(danger_reason("git.exe push origin", None).is_some());
    assert!(danger_reason("reg.exe add HKLM\\x", None).is_some());
}

#[test]
fn hostile_input_does_not_blow_up() {
    let long = "$(".repeat(2000) + &"\"".repeat(2000) + &" rm -rf / ".repeat(2000);
    assert_eq!(classify_command(&long, None).level, RiskLevel::High);
    assert!(danger_reason(&"format-".repeat(5000), None).is_none_or(|r| !r.is_empty()));
}
