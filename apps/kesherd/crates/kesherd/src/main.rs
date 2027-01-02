//! `kesherd`: KesherAI's local service, first slice (docs/KESHERD.md).
//!
//! ```text
//! KESHERD_TOKEN=<secret> kesherd [--port 7429] [--host 127.0.0.1] [--heartbeat-secs 15] [--data-dir <folder>]
//!     [--allow-pty] [--task-engine] [--web-dir <folder>] [--detach-dir <folder> --build <hex>] [--supervise <program> [args…]]
//! kesherd --print-spec | --version | --help
//! ```
//! Exit codes: 0 done, 2 bad arguments or no token, 3 the address could not be bound. A data directory that cannot be
//! used is not fatal: kesherd says so and runs without saving. 4: another background kesherd holds the folder.

use std::net::TcpListener;
use std::path::Path;
use std::process::ExitCode;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use kesher_core::detach::{self, Detached};
use kesher_core::download::app_folder;
use kesher_core::model_hosts::chat::{Env, HostModel};
use kesher_core::model_hosts::records::RunRecords;
use kesher_core::model_hosts::app_rules::AppRules;
use kesher_core::model_hosts::background::with_background;
use kesher_core::model_hosts::tools::HostedSource;
use kesher_core::session_host::drive::{FolderAttachments, NoDocuments, Parts};
use kesher_core::model_hosts::app_keys::TURN_APP;
use kesher_core::launcher::{supervise, CommandSpawner, LauncherStatus, Policy, SystemClock};
use kesher_core::pty::kill_sessions_on_stop;
use kesher_core::tasks::engine::seat_app_engine;
use kesher_core::work::seated::seat_app_work;
use kesher_core::{parse_args, read_token, seat_turns, serve_with, Command, ServiceStatus, StateError, StateStore, DATA_DIR_ENV, NAME, PORT_ENV, RPC, SPEC, TOKEN_ENV, USAGE, VERSION};
use kesher_games::KesherGames;
use kesher_tools::chat_hosts::chat_runners;
use kesher_tools::chat_skills::with_skills;
use kesher_tools::chat_web::with_web;
use kesher_tools::KesherTools;

/// The launcher's status, saved in `dir` when there is one. Without a usable store it only lives in memory: a locked
/// or damaged file must not keep the service down.
fn launcher_status(dir: Option<&Path>) -> LauncherStatus {
    let Some(dir) = dir else { return LauncherStatus::default() };
    let opened: Result<LauncherStatus, StateError> = StateStore::open(dir).and_then(LauncherStatus::with_store);
    opened.unwrap_or_else(|e| {
        eprintln!("{NAME}: running without saved state: {e}");
        LauncherStatus::default()
    })
}

/// The app starts the background mode detached, which on Windows means without a console: every console program kesherd
/// then started would open a window. So it starts itself once more with a hidden console, and the first copy ends.
#[cfg(windows)]
fn restarted_with_hidden_console(args: &[String]) -> bool {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetConsoleCP() -> u32;
    }
    // SAFETY: takes nothing; 0 when the process has no console.
    if unsafe { GetConsoleCP() } != 0 {
        return false;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    std::process::Command::new(exe).args(args).creation_flags(CREATE_NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn().is_ok()
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let env_port = std::env::var(PORT_ENV).ok();
    let config = match parse_args(&args, env_port.as_deref()) {
        Ok(Command::Serve(c)) => c,
        Ok(Command::PrintSpec) => {
            print!("{SPEC}");
            return ExitCode::SUCCESS;
        }
        Ok(Command::Version) => {
            println!("{NAME} {VERSION} (rpc {RPC})");
            return ExitCode::SUCCESS;
        }
        Ok(Command::Help) => {
            println!("{USAGE}");
            return ExitCode::SUCCESS;
        }
        Err(e) => {
            eprintln!("{NAME}: {e}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    #[cfg(windows)]
    if config.detach_dir.is_some() && restarted_with_hidden_console(&args) {
        return ExitCode::SUCCESS;
    }
    // In the background mode the token is the key file's, so nothing kesherd starts inherits it.
    let read = match &config.detach_dir {
        Some(dir) => {
            std::env::remove_var(TOKEN_ENV);
            detach::read_key(dir)
        }
        None => read_token(std::env::var(TOKEN_ENV).ok()),
    };
    let token = match read {
        Ok(t) => t,
        Err(e) => {
            eprintln!("{NAME}: {e}");
            return ExitCode::from(2);
        }
    };
    let data_dir = match config.data_dir_or(std::env::var_os(DATA_DIR_ENV)) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{NAME}: {e}");
            return ExitCode::from(2);
        }
    };
    // One background service per folder: the lock is held until this process ends.
    let _owner = match config.detach_dir.as_deref().map(detach::lock) {
        Some(Err(e)) => {
            eprintln!("{NAME}: {e}");
            return ExitCode::from(4);
        }
        lock => lock.and_then(Result::ok),
    };
    let listener = match TcpListener::bind(config.addr) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("{NAME}: cannot listen on {}: {e}", config.addr);
            return ExitCode::from(3);
        }
    };
    println!("{NAME} {VERSION} (rpc {RPC}) listening on http://{}", config.addr);
    let launcher = Arc::new(launcher_status(data_dir.as_deref()));
    if let Some(mut line) = config.supervise {
        // The program and its arguments come from the command line only, never from a request.
        let program = line.remove(0);
        println!("{NAME}: supervising {program}");
        let (status, mut spawner) = (Arc::clone(&launcher), CommandSpawner { program, args: line, env: Vec::new() });
        std::thread::spawn(move || {
            let reason = supervise(&mut spawner, &SystemClock::new(), &Policy::default(), &status, &AtomicBool::new(false));
            eprintln!("{NAME}: the supervised program stopped: {reason:?}");
        });
    }
    // Told to stop (not on Windows), kesherd ends the programs it started first: terminals and runs.
    kill_sessions_on_stop();
    // The hosted chats' hosts, used only while the app handed over the chat turns: a change runs only on a card or a
    // pass of the app; the rules and web settings are the app's, read from its files; documents stay with the app.
    seat_turns(Box::new(|data| Parts {
        model: Arc::new(HostModel::new(Env::system(data, &TURN_APP))),
        tools: Box::new(HostedSource::new(with_web(
            with_background(
                with_skills(chat_runners(|_| None, {
                    let data = data.to_path_buf();
                    move |chat| RunRecords::new(&data, chat)
                }), data.to_path_buf()),
                data,
            ),
            data,
        ))),
        rules: Arc::new(AppRules::new(data)),
        attachments: Box::new(FolderAttachments(Box::new(NoDocuments))),
        checkpoints: data.join("checkpoints"),
    }));
    let mut status = ServiceStatus::new(launcher).games(Arc::new(KesherGames)).tools(Arc::new(KesherTools));
    if config.allow_pty {
        println!("{NAME}: terminals are on (--allow-pty): a caller with the token can run any program");
        status = status.allow_pty();
    }
    let mut background = None;
    if let Some(dir) = app_folder(data_dir.as_deref()) {
        status = status.app_dir(dir);
    }
    if let Some(dir) = config.web_dir {
        println!("{NAME}: serving the web files of {} under /web/", dir.display());
        status = status.web_dir(dir);
    }
    if let Some(dir) = &config.detach_dir {
        let port = listener.local_addr().map_or(config.addr.port(), |a| a.port());
        let detached = Arc::new(Detached::new(dir, &token, port, &config.build));
        if let Err(e) = detached.write_record() {
            eprintln!("{NAME}: {e}");
            return ExitCode::from(2);
        }
        detach::watch_stop(Arc::clone(&detached));
        background = Some(Arc::clone(&detached));
        status = status.detached(detached);
    }
    if config.task_engine {
        match app_folder(data_dir.as_deref()) {
            Some(dir) => {
                println!("{NAME}: the task engine is seated (--task-engine); it runs only when the settings hand it the inbox");
                let seat = seat_app_engine(&dir, background);
                seat_app_work(&dir, seat);
            }
            None => eprintln!("{NAME}: --task-engine needs the app's data folder; the task engine is not seated"),
        }
    }
    serve_with(listener, Arc::from(token), Duration::from_secs(config.heartbeat_secs), Arc::new(status));
    ExitCode::SUCCESS
}
