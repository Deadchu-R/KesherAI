//! The terminal page's SSH and editor routes and its agent CLI buttons (MC4.2): [`crate::machine_routes`] over the real
//! computer. They start programs, so beyond the token and `guard_rules/machine.rs`:
//! - they answer only while the app's `config.json` has `kesherd.enabled` on and `kesherd.owners.machine` set to
//!   `kesherd` (both off by default), else 501, which leaves the request to the app;
//! - a request is taken as from this computer only when the app says so ([`LOCAL_HEADER`]). The app writes a forwarded
//!   request anew, so no header of its caller arrives here.
//!
//! The app's forwarding (`rust-forward.ts`) lists none of them yet. Not served: the terminal itself and the editor's
//! read and save of a conversation's file.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, PoisonError};

use crate::api::{Host, Json, Request, Response};
use crate::ide::IdeRoutes;
use crate::machine::{this_computer, Machine, Programs, RealPrograms};
use crate::machine_routes::{handle, App, Asked};

use super::Route;

/// Set by the app, to `1`, on a request from this computer (`isLocalRequest`).
const LOCAL_HEADER: &str = "x-kesher-local";

const fn route(method: &'static str, pattern: &'static str) -> Route {
    Route { method, pattern, handle: serve }
}

pub(super) static ROUTES: &[Route] = &[
    route("GET", "/api/agent-clis"),
    route("GET", "/api/ssh"),
    route("POST", "/api/ssh/key"),
    route("POST", "/api/ssh/check"),
    route("POST", "/api/ssh/install"),
    route("POST", "/api/ssh/path"),
    route("GET", "/api/ides"),
    route("GET", "/api/ides/look"),
    route("POST", "/api/ides/open"),
];

/// The editor list and looks, kept between requests.
static IDES: LazyLock<Mutex<IdeRoutes>> = LazyLock::new(Mutex::default);

/// No route here reads a conversation's folder.
struct OnPath<'a>(&'a dyn Fn(&str) -> bool);

impl App for OnPath<'_> {
    fn folder(&self, _: &str) -> Option<PathBuf> {
        None
    }
    fn on_path(&self, name: &str) -> bool {
        (self.0)(name)
    }
}

/// Whether the settings give the machine group to kesherd. No file, a bad one or anything else there: no.
fn owned(data: Option<&Path>) -> bool {
    let read = || {
        let mut text = String::new();
        fs::File::open(data?.join("config.json")).ok()?.take(4 * 1024 * 1024).read_to_string(&mut text).ok()?;
        let config = Json::parse(&text)?;
        let kesherd = config.get("kesherd")?;
        Some(matches!(kesherd.get("enabled"), Some(Json::Bool(true))) && kesherd.get("owners")?.get("machine")?.as_str() == Some("kesherd"))
    };
    read() == Some(true)
}

fn serve(req: &Request<'_>, host: &dyn Host) -> Response {
    let Some(on_path) = super::agent_clis::on_path() else { return Response::declined() };
    let now = u64::try_from(crate::server::now_ms()).unwrap_or(0);
    this_computer(|machine| answer(req, host, &OnPath(&on_path), now, machine, &mut RealPrograms))
}

fn answer(req: &Request<'_>, host: &dyn Host, app: &dyn App, now: u64, machine: &Machine<'_>, programs: &mut dyn Programs) -> Response {
    if !owned(host.data_dir()) {
        return Response::error(501, "kesherd does not own this group");
    }
    let body = std::str::from_utf8(&req.body).ok().and_then(Json::parse).unwrap_or(Json::Null);
    let query = |name: &str| req.head.query_value(name);
    let asked = Asked {
        method: &req.head.method,
        path: &req.head.path,
        query: &query,
        body: &body,
        // The token was checked before this.
        signed_in: true,
        local: req.head.header(LOCAL_HEADER) == Some("1"),
    };
    // Only the editor routes use what is kept, so only they wait for it: an SSH install takes many minutes.
    let mut unused = IdeRoutes::default();
    let mut shared;
    let ides = if asked.path.starts_with("/api/ides") {
        shared = IDES.lock().unwrap_or_else(PoisonError::into_inner);
        &mut *shared
    } else {
        &mut unused
    };
    match handle(app, ides, &asked, now, machine, programs) {
        Some((status, value)) => Response { status, body: value.write(), file: None, bytes: None },
        None => Response::declined(),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::machine::Platform;
    use crate::protocol::parse_request;

    /// Keeps what would have run.
    #[derive(Default)]
    struct Fake(Vec<String>);

    impl Programs for Fake {
        fn run(&mut self, program: &str, _: &[String], _: Duration) -> (i32, String) {
            self.0.push(program.to_string());
            (0, "kesher-ok".to_string())
        }
        fn start(&mut self, program: &str, _: &[String]) {
            self.0.push(program.to_string());
        }
    }

    struct Data(PathBuf);

    impl Host for Data {
        fn data_dir(&self) -> Option<&Path> {
            Some(&self.0)
        }
    }

    fn ask(data: &Data, method: &str, path: &str, headers: &str, body: &str) -> (u16, Vec<String>) {
        let head = parse_request(format!("{method} {path} HTTP/1.1\r\n{headers}").as_bytes()).unwrap();
        let request = Request { head: &head, params: Vec::new(), body: body.as_bytes().to_vec() };
        let env = |_: &str| None;
        // A made-up Windows computer, so that install is tried too.
        let machine = Machine { platform: Platform::Windows, env: &env, home: data.0.clone(), exists: &|_| false };
        let mut programs = Fake::default();
        let response = answer(&request, data, &OnPath(&|_| false), 0, &machine, &mut programs);
        (response.status, programs.0)
    }

    fn folder(name: &str, config: Option<&str>) -> Data {
        let folder = std::env::temp_dir().join(format!("kesher-page-{}-{name}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        if let Some(config) = config {
            fs::write(folder.join("config.json"), config).unwrap();
        }
        Data(folder)
    }

    const ON: &str = r#"{"kesherd":{"enabled":true,"owners":{"machine":"kesherd"}}}"#;
    const CHECK: &str = r#"{"target":"me@box"}"#;

    #[test]
    fn nothing_runs_unless_the_settings_give_the_group_to_kesherd() {
        let off = [
            None,
            Some("not json"),
            Some("{}"),
            Some(r#"{"kesherd":{"enabled":true}}"#),
            Some(r#"{"kesherd":{"enabled":false,"owners":{"machine":"kesherd"}}}"#),
            Some(r#"{"kesherd":{"enabled":true,"owners":{"machine":"app","games":"kesherd"}}}"#),
        ];
        for (i, config) in off.into_iter().enumerate() {
            let data = folder(&format!("off{i}"), config);
            for route in ROUTES {
                assert_eq!(ask(&data, route.method, route.pattern, "x-kesher-local: 1", CHECK), (501, Vec::new()), "{config:?} {}", route.pattern);
            }
            fs::remove_dir_all(&data.0).unwrap();
        }
    }

    #[test]
    fn ssh_runs_only_for_a_request_the_app_marks_as_from_this_computer() {
        let data = folder("local", Some(ON));
        for headers in ["Host: 127.0.0.1", "x-kesher-local: 0", "x-kesher-local: true"] {
            for (method, path) in [("GET", "/api/ssh"), ("POST", "/api/ssh/key"), ("POST", "/api/ssh/check"), ("POST", "/api/ssh/install")] {
                assert_eq!(ask(&data, method, path, headers, CHECK), (403, Vec::new()), "{headers} {path}");
            }
        }
        assert_eq!(ask(&data, "POST", "/api/ssh/check", "x-kesher-local: 1", CHECK), (200, vec!["ssh".to_string()]));
        // The path is only worked out, also for another device.
        assert_eq!(ask(&data, "POST", "/api/ssh/path", "Host: x", CHECK), (200, Vec::new()));
        fs::remove_dir_all(&data.0).unwrap();
    }

    /// Looks, while its program runs, whether the editor routes could be answered.
    struct Looks(bool);

    impl Programs for Looks {
        fn run(&mut self, _: &str, _: &[String], _: Duration) -> (i32, String) {
            // Another test may hold the lock for a moment, but never for seconds.
            self.0 = (0..200).any(|_| {
                let free = IDES.try_lock().is_ok();
                if !free {
                    std::thread::sleep(Duration::from_millis(10));
                }
                free
            });
            (0, "kesher-ok".to_string())
        }
        fn start(&mut self, _: &str, _: &[String]) {}
    }

    #[test]
    fn a_long_ssh_program_does_not_hold_up_the_other_routes() {
        let data = folder("held", Some(ON));
        let head = parse_request(b"POST /api/ssh/check HTTP/1.1\r\nx-kesher-local: 1").unwrap();
        let request = Request { head: &head, params: Vec::new(), body: CHECK.as_bytes().to_vec() };
        let machine = Machine { platform: Platform::Linux, env: &|_| None, home: data.0.clone(), exists: &|_| false };
        let mut programs = Looks(false);
        assert_eq!(answer(&request, &data, &OnPath(&|_| false), 0, &machine, &mut programs).status, 200);
        assert!(programs.0, "the editors' lock was held while ssh ran");
        fs::remove_dir_all(&data.0).unwrap();
    }
}
