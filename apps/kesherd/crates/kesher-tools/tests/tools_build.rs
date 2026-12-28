//! tools_build.rs against what build.ts does (tools/identity/fixtures/agent-build.ts): the same made-up Python gets the
//! same arguments, and the answers, refusals and approval card are the same.

#[path = "../../kesher-core/tests/golden.rs"]
mod golden;

use std::collections::VecDeque;
use std::fs;
use std::sync::atomic::AtomicBool;

use kesher_base::json::{Nullable, Value, Wire};
use kesher_core::agent::api::{ToolCall, ToolRunner};
use kesher_core::agent::command_api::{FakeCommandHost, ShellResult};
#[cfg(unix)]
use kesher_tools::tools_build::build_spec;
use kesher_tools::tools_build::BuildTools;

fn call(arguments: Value) -> ToolCall {
    let mut call = ToolCall::from_value(&Value::parse(r#"{"id":"1","name":"build_executable","arguments":{}}"#).unwrap()).unwrap();
    call.arguments = arguments;
    call
}

fn fresh(name: &str) -> std::path::PathBuf {
    let folder = std::env::temp_dir().join(format!("kesher-build-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&folder);
    fs::create_dir_all(&folder).unwrap();
    // Without Windows' `\\?\` prefix, as the tool writes paths.
    std::path::PathBuf::from(fs::canonicalize(folder).unwrap().to_string_lossy().trim_start_matches(r"\\?\"))
}

/// The real shell, with the made-up programs first on the PATH.
#[cfg(unix)]
struct Faked {
    env: Vec<(String, String)>,
}

#[cfg(unix)]
impl kesher_core::agent::command_api::CommandHost for Faked {
    fn run(&mut self, spec: &kesher_core::agent::command_api::CommandSpec, stop: &AtomicBool, output: &mut dyn FnMut(&str)) -> ShellResult {
        let mut spec = spec.clone();
        spec.env.extend(self.env.clone());
        kesher_core::agent::shell_host::ShellHost::default().run(&spec, stop, output)
    }
}

#[cfg(unix)]
#[test]
fn same_as_typescript() {
    use std::os::unix::fs::PermissionsExt;

    let base = fresh("same");
    let bin = base.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let path = format!("{}:{}", bin.display(), std::env::var("PATH").unwrap());
    let stop = AtomicBool::new(false);
    for (at, (line, case)) in golden::cases("agent-build").into_iter().enumerate() {
        let (input, out) = (case.get("in").unwrap(), case.get("out").unwrap());
        match case.get("fn").and_then(Value::as_str).unwrap() {
            "fake" => {
                for name in ["python3", "python", "sudo"] {
                    fs::write(bin.join(name), out.as_str().unwrap()).unwrap();
                    fs::set_permissions(bin.join(name), fs::Permissions::from_mode(0o755)).unwrap();
                }
            }
            "spec" => assert_eq!(&build_spec().to_value(), out, "{line}"),
            "run" => {
                let (root, state) = (base.join(format!("p{at}")), base.join(format!("s{at}")));
                fs::create_dir_all(root.join("sub")).unwrap();
                fs::create_dir_all(&state).unwrap();
                let odd = ["a $(echo marker).py", "b `echo marker`.py", "c $HOME.py", "d 'one' two.py", "e \"three\".py", "f;g&h.py"];
                for file in ["calc.py", "UP.PY", "חשבון.py", "sub/My Tool.py"].into_iter().chain(odd) {
                    fs::write(root.join(file), "print(1)\n").unwrap();
                }
                let mode = input.get("mode").and_then(Value::as_str).unwrap();
                let env = [("PATH", path.clone()), ("FAKE_MODE", mode.to_string()), ("FAKE_DIR", state.display().to_string())];
                let mut host = Faked { env: env.map(|(k, v)| (k.to_string(), v)).to_vec() };
                let mut refresh = || {};
                let mut tools = BuildTools { workspace: Some(root.clone()), platform: "linux", commands: &mut host, refresh_path: &mut refresh };
                let call = call(input.get("input").unwrap().clone());
                let plain = |s: &str| s.replace(root.to_str().unwrap(), "$DIR");

                let info = tools.info(&call).unwrap();
                let card = out.get("card").unwrap();
                assert_eq!(info.risk, "exec");
                assert_eq!(info.command.as_deref(), card.get("command").and_then(Value::as_str), "{line}");
                assert_eq!(info.preview.and_then(Result::ok).as_deref(), card.get("preview").and_then(Value::as_str), "{line}");

                match (tools.run(&call, &stop), out.get("refused")) {
                    (Ok(done), None) => {
                        let wire = done.to_value();
                        assert_eq!(wire.get("output"), out.get("output"), "{line}");
                        assert_eq!(wire.get("files"), out.get("files"), "{line}");
                    }
                    (Err(e), Some(why)) if why.as_str() == Some("outside") => assert!(e.contains("outside the project folder"), "{line}: {e}"),
                    (Err(e), Some(why)) => assert_eq!(Some(plain(&e).as_str()), why.as_str(), "{line}"),
                    (got, _) => panic!("{line}: {got:?}"),
                }
                let log = fs::read_to_string(state.join("log")).unwrap_or_default();
                assert_eq!(Some(plain(&log).as_str()), out.get("log").and_then(Value::as_str), "{line}");
            }
            other => panic!("unknown case {other}"),
        }
    }
    fs::remove_dir_all(&base).unwrap();
}

/// What the made-up shell cannot show: Windows names, no package manager, no folder, a dangerous name, the PATH read
/// again between the two looks for Python.
#[test]
fn other_platforms_and_the_card() {
    let folder = fresh("other");
    fs::write(folder.join("a.py"), "print(1)\n").unwrap();
    let stop = AtomicBool::new(false);
    let ended = |code: f64, output: &str| ShellResult { output: output.into(), code: Nullable(Some(code)), status: "Exit code.".into() };
    let entry = |text: &str| call(Value::Obj(vec![("entry".into(), Value::text(text))]));

    let mut host = FakeCommandHost { results: VecDeque::new(), ran: Vec::new() };
    let mut refreshed = 0;
    let mut refresh = || refreshed += 1;
    let mut tools = BuildTools { workspace: Some(folder.clone()), platform: "freebsd", commands: &mut host, refresh_path: &mut refresh };
    assert!(tools.run(&entry("a.py"), &stop).unwrap_err().starts_with("Python 3 is not installed"));
    assert!(tools.info(&entry("a.py; rm -rf /")).unwrap().danger.is_some());
    assert!(tools.info(&ToolCall { name: "run_command".into(), ..entry("a.py") }).is_none());
    drop(tools);
    assert_eq!(refreshed, 1);
    assert_eq!(host.ran.len(), 4);

    let mut host = FakeCommandHost::default();
    // The fake makes no file, so the last answer is the refusal.
    host.results.extend([ended(9009.0, ""), ended(0.0, "Python 3.12.1"), ended(0.0, "6.0"), ended(0.0, "done")]);
    let mut refresh = || {};
    let mut tools = BuildTools { workspace: Some(folder.clone()), platform: "win32", commands: &mut host, refresh_path: &mut refresh };
    assert!(tools.info(&entry("src\\app.py")).unwrap().preview.unwrap().unwrap().starts_with("Build app.exe from src\\app.py"));
    assert_eq!(tools.run(&entry("a.py"), &stop).unwrap_err(), "The build failed:\ndone\nExit code.");
    tools.workspace = None;
    assert_eq!(tools.run(&entry("a.py"), &stop).unwrap_err(), "This conversation has no folder to build in.");
    drop(tools);
    let ran: Vec<&str> = host.ran.iter().map(|s| s.command.as_str()).collect();
    assert_eq!(ran[..3], ["py -3 --version", "python --version", "python -m PyInstaller --version"]);
    assert!(ran[3].starts_with("python -m PyInstaller --noconfirm --clean --onefile --windowed --name \"a\" --distpath \"dist\" --workpath \"build\\pyinstaller\""), "{}", ran[3]);
    fs::remove_dir_all(&folder).unwrap();
}

/// On Windows a path stays in double quotes; one that quotes cannot keep as written is refused before anything runs.
/// A project in WSL runs through bash, so it is quoted for bash.
#[test]
fn build_tool_passes_paths_as_written() {
    let folder = fresh("paths");
    for file in ["marker & one.py", "%MARKER%.py"] {
        fs::write(folder.join(file), "print(1)\n").unwrap();
    }
    let stop = AtomicBool::new(false);
    let entry = |text: &str| call(Value::Obj(vec![("entry".into(), Value::text(text))]));
    let ended = |output: &str| ShellResult { output: output.into(), code: Nullable(Some(0.0)), status: "Exit code 0.".into() };

    let mut host = FakeCommandHost::default();
    host.results.extend([ended("Python 3.12.1"), ended("6.0"), ended("done")]);
    let mut refresh = || {};
    let mut tools = BuildTools { workspace: Some(folder.clone()), platform: "win32", commands: &mut host, refresh_path: &mut refresh };
    assert!(tools.run(&entry("%MARKER%.py"), &stop).unwrap_err().contains("cannot pass as written"));
    assert!(tools.run(&entry("marker & one.py"), &stop).unwrap_err().starts_with("The build failed"));
    drop(tools);
    assert_eq!(host.ran.len(), 3);
    assert!(host.ran[2].command.ends_with(&format!(" \"{}\"", folder.join("marker & one.py").display())), "{}", host.ran[2].command);
    fs::remove_dir_all(&folder).unwrap();
}
