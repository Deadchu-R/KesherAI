//! K143: Unreal's status, compile, Python, package and plugin tools answer as the TypeScript does
//! (tools/identity/fixtures/unreal-build.ts writes the fixture). The programs are a fake that records its arguments.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::fs;
use std::path::{Path, PathBuf};

use kesher_games::unreal_build::{build_tool, Call, Programs, Run, Setup};
use kesher_games::unreal_install::Engine;
use kesher_core::json::Value;

struct Fake {
    out: String,
    code: i32,
    make: Option<PathBuf>,
    argv: Option<String>,
}

impl Programs for Fake {
    fn run(&mut self, call: &Call) -> Run {
        self.argv = Some(call.args.iter().map(|a| format!("{a}\n")).collect());
        if let Some(file) = &self.make {
            fs::create_dir_all(file.parent().expect("a folder")).expect("a folder");
            fs::write(file, "x").expect("a made file");
        }
        Run { code: self.code, out: self.out.clone(), note: String::new() }
    }

    fn open(&mut self, _: &Path, _: &[String]) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn the_answers_are_those_of_the_typescript() {
    let temp = std::env::temp_dir().join(format!("kesherd-unreal-build-{}", std::process::id()));
    let _ = fs::remove_dir_all(&temp);
    fs::create_dir_all(&temp).expect("a folder");
    // The long form of the folder, without Windows' verbatim prefix.
    let root = PathBuf::from(fs::canonicalize(&temp).expect("a path").to_string_lossy().trim_start_matches(r"\\?\"));
    let cases = golden::cases("games-unreal-build");
    let Some(Value::Obj(files)) = cases[0].1.get("in") else { panic!("files") };
    for (rel, body) in files {
        let file = rel.split('/').fold(root.clone(), |p, part| p.join(part));
        fs::create_dir_all(file.parent().expect("a folder")).expect("a folder");
        fs::write(file, body.as_str().expect("text")).expect("a file");
    }
    let under = |rel: &str| rel.split('/').fold(root.clone(), |p, part| p.join(part));
    let engines = [Engine { version: "5.4".into(), path: under("engines/UE_5.4").to_string_lossy().into_owned(), source: false }];
    let env = |name: &str| match name {
        "ANDROID_HOME" => Some(under("sdk").to_string_lossy().into_owned()),
        "JAVA_HOME" => Some(under("jdk").to_string_lossy().into_owned()),
        _ => None,
    };
    // Both sides with forward slashes first: on Windows a path may come with either.
    let slashed_root = root.to_string_lossy().replace('\\', "/");
    let slashed = |s: &str| s.replace('\\', "/").replace(&slashed_root, "ROOT");
    let (logs, home, project) = (under("logs"), under("home"), under("Game/Game.uproject"));
    let mut wrong = Vec::new();
    for (line, case) in &cases[1..] {
        let tool = case.get("fn").and_then(Value::as_str).expect("fn");
        let i = case.get("in").expect("in");
        let want = case.get("out").expect("out");
        let setup = Setup {
            project: (i.get("project") == Some(&Value::Bool(true))).then_some(project.as_path()),
            engines: &engines,
            logs: &logs,
            home: &home,
            platform: "linux",
            env: &env,
            mcp_port: 1,
            preflight: &|_, _, _| Vec::new(),
            stamp: "2026-01-02T03-04-05",
        };
        if tool == "unreal_package" && i.get("code").and_then(Value::as_f64) == Some(1.0) {
            let _ = fs::remove_dir_all(under("Game/Builds"));
        }
        let mut fake = Fake {
            out: i.get("out").and_then(Value::as_str).expect("out").into(),
            code: i.get("code").and_then(Value::as_f64).expect("code") as i32,
            make: i.get("make").and_then(Value::as_str).map(under),
            argv: None,
        };
        let got = build_tool(&setup, &mut fake, tool, i.get("input").expect("input"));
        let argv = fake.argv.as_deref().map(slashed);
        let wanted_argv = want.get("argv").and_then(Value::as_str).map(|s| s.replace('\\', "/"));
        let (text, expected) = match got {
            Ok(a) => (format!("{} {}", a.is_error, slashed(&a.output)), format!("{} {}", want.get("isError") == Some(&Value::Bool(true)), want.get("output").and_then(Value::as_str).unwrap_or("-").replace('\\', "/"))),
            Err(e) => (slashed(&e), want.get("error").and_then(Value::as_str).unwrap_or("-").replace('\\', "/")),
        };
        if text != expected || argv != wanted_argv {
            wrong.push(format!("{:.200}\n  want: {expected} {wanted_argv:?}\n  rust: {text} {argv:?}", line));
        }
    }
    let _ = fs::remove_dir_all(&root);
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.iter().take(6).cloned().collect::<Vec<_>>().join("\n"));
}
