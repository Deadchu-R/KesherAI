//! Trial shell (docs/WORK_PARTS.md R5): starts KesherAI's local server with Node and shows its web interface in a
//! WebView2 window, the way the Electron app does. For measuring only: no tray, updates, capture or desktop bridge.
//!
//! Settings come from the environment: `KESHER_TRIAL_ROOT` (the repository, built), `KESHER_TRIAL_PORT`,
//! `KESHER_DATA_DIR`, `KESHER_TRIAL_NODE` (the Node program, default `node` from the PATH) and `KESHER_TRIAL_CDP`
//! (a debugging port, for the measurement).

#![windows_subsystem = "windows"]

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use tauri::webview::PageLoadEvent;
use tauri::{RunEvent, WebviewUrl, WebviewWindowBuilder};

/// The window is shown anyway after this long, as in the Electron app (first-show.ts).
const SHOW_FALLBACK: Duration = Duration::from_secs(3);

fn env_or(name: &str, fallback: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| fallback.to_string())
}

/// Starts the built server (`packages/core/dist/main.js`) with the built interface.
fn start_server(root: &PathBuf, port: u16, data: &str) -> std::io::Result<Child> {
    let mut cmd = Command::new(env_or("KESHER_TRIAL_NODE", "node"));
    cmd.arg(root.join("packages/core/dist/main.js"))
        .arg("--port")
        .arg(port.to_string())
        .arg("--data-dir")
        .arg(data)
        .arg("--web")
        .arg(root.join("apps/web/dist"))
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: the server has no console window.
        cmd.creation_flags(0x0800_0000);
    }
    cmd.spawn()
}

/// One `GET /api/health`; true when the server answers 200.
fn healthy(port: u16) -> bool {
    // With a short limit: Windows takes about 2 s to report that nothing listens on a local port yet.
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut s) = TcpStream::connect_timeout(&addr, Duration::from_millis(100)) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(Duration::from_secs(3)));
    let req = format!("GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n");
    if s.write_all(req.as_bytes()).is_err() {
        return false;
    }
    let mut head = [0u8; 12];
    s.read_exact(&mut head).is_ok() && head.ends_with(b"200")
}

fn main() {
    let root = PathBuf::from(env_or("KESHER_TRIAL_ROOT", "."));
    let port: u16 = env_or("KESHER_TRIAL_PORT", "7420").parse().expect("KESHER_TRIAL_PORT is not a port");
    let data = env_or("KESHER_DATA_DIR", "");
    assert!(!data.is_empty(), "KESHER_DATA_DIR is required: the trial never uses the real data folder");

    let mut server = start_server(&root, port, &data).expect("could not start the server (is Node installed?)");
    let app = tauri::Builder::default()
        .setup(move |app| {
            // As in Electron: the window is made once the server answers.
            let t0 = Instant::now();
            while !healthy(port) {
                if t0.elapsed() > Duration::from_secs(60) {
                    return Err("the server did not answer in 60 s".into());
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            let url = format!("http://127.0.0.1:{port}").parse()?;
            let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(url))
                .title("KesherAI")
                .inner_size(1440.0, 900.0)
                .min_inner_size(900.0, 600.0)
                .visible(false)
                .data_directory(PathBuf::from(&data).join("ui"))
                .on_page_load(|window, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished) {
                        let _ = window.show();
                    }
                });
            // Measuring only: a debugging port, as `--remote-debugging-port` opens in Electron. The first flag is wry's
            // own default, which passing arguments would otherwise drop.
            if let Ok(cdp) = std::env::var("KESHER_TRIAL_CDP") {
                builder = builder.additional_browser_args(&format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --remote-debugging-port={cdp}"
                ));
            }
            let window = builder.build()?;
            std::thread::spawn(move || {
                std::thread::sleep(SHOW_FALLBACK);
                let _ = window.show();
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("could not start Tauri");
    app.run(move |_, event| {
        if let RunEvent::Exit = event {
            let _ = server.kill();
        }
    });
}
