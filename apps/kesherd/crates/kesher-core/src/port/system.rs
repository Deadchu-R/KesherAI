//! `POST /api/system/screens-off` (K82): `screensOff` of `routes/system.ts`, the same program and arguments per system,
//! started through [`Host::run`]. A host that runs no programs, or a program that fails, is left to the app (503), which
//! then answers its own 501 "not supported here".

use crate::api::{Host, Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "POST", pattern: "/api/system/screens-off", handle: |_, host| screens_off(host) }];

/// SC_MONITORPOWER (2 = off) to every window, as Windows' own power button setting does.
const WINDOWS_SCRIPT: &str = "Add-Type -Namespace K -Name M -MemberDefinition '[DllImport(\"user32.dll\")] public static extern int PostMessage(int h, int m, int w, int l);'; [K.M]::PostMessage(0xFFFF, 0x0112, 0xF170, 2) | Out-Null";

/// The program and its arguments that turn the screens off on a system (`windows`, `macos`, anything else).
fn command(system: &str) -> (&'static str, Vec<String>) {
    let args: &[&str] = match system {
        "windows" => &["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT],
        "macos" => &["displaysleepnow"],
        _ => &["dpms", "force", "off"],
    };
    let program = match system {
        "windows" => "powershell.exe",
        "macos" => "pmset",
        _ => "xset",
    };
    (program, args.iter().map(|a| (*a).to_string()).collect())
}

fn screens_off(host: &dyn Host) -> Response {
    let (program, args) = command(std::env::consts::OS);
    match host.run(program, &args) {
        Ok((0, _)) => Response::ok(&Json::Obj(vec![("ok".into(), Json::Bool(true))])),
        _ => Response::declined(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    struct Fake(Mutex<Vec<(String, Vec<String>)>>, Result<(i32, String), String>);

    impl Host for Fake {
        fn data_dir(&self) -> Option<&std::path::Path> {
            None
        }
        fn run(&self, program: &str, args: &[String]) -> Result<(i32, String), String> {
            self.0.lock().unwrap().push((program.to_string(), args.to_vec()));
            self.1.clone()
        }
    }

    #[test]
    fn each_system_gets_the_program_the_app_started() {
        assert_eq!(command("macos"), ("pmset", vec!["displaysleepnow".to_string()]));
        assert_eq!(command("linux"), ("xset", vec!["dpms".into(), "force".into(), "off".into()]));
        let (program, args) = command("windows");
        assert_eq!((program, args.len(), args[0].as_str()), ("powershell.exe", 4, "-NoProfile"));
        assert!(args[3].contains("0x0112, 0xF170, 2"));
    }

    #[test]
    fn the_answer_follows_the_programs_exit() {
        let ok = Fake(Mutex::new(Vec::new()), Ok((0, String::new())));
        let done = screens_off(&ok);
        assert_eq!((done.status, done.body.as_str()), (200, r#"{"ok":true}"#));
        assert_eq!(ok.0.lock().unwrap().len(), 1);
        for failing in [Ok((1, String::new())), Err("no processes here".to_string())] {
            assert_eq!(screens_off(&Fake(Mutex::new(Vec::new()), failing)).status, 503);
        }
    }
}
