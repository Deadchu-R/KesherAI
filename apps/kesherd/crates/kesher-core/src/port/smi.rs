//! `GET /api/pc/smi?query=…` (K129): the `nvidia-smi` readings of the GPU guard and the game watch, so that the app does
//! not start a program from its own event loop every few seconds. kesherd builds the command line: the program is the
//! driver's own copy in the system's folder and the arguments are one of four fixed lists; the request only picks a list
//! by name. No shell, no window. On anything but a clean end inside the time limit the route declines, and the app runs
//! `nvidia-smi` itself (packages/core/src/smi-source.ts).

use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::AtomicBool;
use std::time::Duration;

use crate::api::{Json, Response};
use crate::engines::run::run;

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route {
    method: "GET",
    pattern: "/api/pc/smi",
    handle: |request, _| match request.query("query") {
        Ok(Some(query)) => match program() {
            Some(program) => answer(&program, &query),
            None => Response::declined(),
        },
        _ => Response::declined(),
    },
}];

/// The argument lists of gpu-guard.ts and gpu-watch.ts, with each one's time limit in seconds.
fn arguments(query: &str) -> Option<(&'static [&'static str], u64)> {
    Some(match query {
        "cards" => (&["--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit", "--format=csv,noheader,nounits"], 5),
        "pmon" => (&["pmon", "-c", "1", "-s", "um"], 2),
        "apps" => (&["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"], 2),
        "util" => (&["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"], 2),
        _ => return None,
    })
}

/// `nvidia-smi` where the driver puts it; `None` when it is not there (the app then looks on its `PATH`).
fn program() -> Option<PathBuf> {
    #[cfg(windows)]
    let path = PathBuf::from(std::env::var_os("SystemRoot")?).join("System32").join("nvidia-smi.exe");
    #[cfg(not(windows))]
    let path = PathBuf::from("/usr/bin/nvidia-smi");
    path.is_file().then_some(path)
}

fn answer(program: &std::path::Path, query: &str) -> Response {
    let Some((args, seconds)) = arguments(query) else { return Response::declined() };
    let mut command = Command::new(program);
    command.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    match run(&mut command, Some(Duration::from_secs(seconds)), &AtomicBool::new(false), &mut |_| {}) {
        Ok(ended) if ended.code == Some(0) => Response::ok(&Json::Obj(vec![("out".into(), Json::text(&ended.stdout))])),
        _ => Response::declined(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_four_readings_are_run() {
        assert_eq!(arguments("pmon").map(|(a, s)| (a.join(" "), s)), Some(("pmon -c 1 -s um".to_string(), 2)));
        for bad in ["", "pmon -c 1", "--help", "reset"] {
            assert!(arguments(bad).is_none(), "{bad}");
            assert_eq!(answer(std::path::Path::new("/bin/echo"), bad), Response::declined());
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_output_of_a_clean_end_is_answered_and_a_failure_declined() {
        let out = answer(std::path::Path::new("/bin/echo"), "util");
        assert_eq!(out.body, r#"{"out":"--query-gpu=utilization.gpu --format=csv,noheader,nounits\n"}"#);
        assert_eq!(answer(std::path::Path::new("/bin/false"), "util"), Response::declined());
    }
}
