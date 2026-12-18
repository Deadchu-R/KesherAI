# kesher-lead-daemon

Localhost daemon for the lead chat (router model + agents): axum on tokio, made to run inside a Tauri v2 app or on its own.

- **Loopback only:** binds `127.0.0.1` (port from config; 0 = any free port, written to `<data_dir>/daemon.port`).
- **Local key auth:** every `/v1/*` route needs `Authorization: Bearer <key>`. The key is 256 random bits in hex,
  kept in `<data_dir>/daemon.key` (owner-only on Unix) and made on first start. It is never printed or logged.
- **Telemetry:** `<data_dir>/telemetry.db`, SQLite in WAL mode. Numbered migrations tracked in `PRAGMA user_version`
  (tables `requests`, `handoffs`, `model_calls`).
- **W3C trace context:** an incoming `traceparent` is continued (or a new trace starts). The server span goes to
  `requests`, and each handoff is a child span in `handoffs` with the same `trace_id`. Responses carry `traceparent`.

## Routes

| Route | Auth | What |
| --- | --- | --- |
| `GET /health` | open | `{ ok, service, version }` |
| `POST /v1/handoff` | bearer | body `{ from, to, summary }` (summary ≤ 4096 bytes); logs a child span, returns `{ trace_id, span_id, traceparent }` |
| `GET /v1/trace/{trace_id}` | bearer | every request and handoff of that trace, oldest first |

## Run

```sh
cargo run -- <data_dir>          # KESHER_DAEMON_PORT=4870 to fix the port
cargo test                       # migration, auth, loopback and trace propagation tests
```

## Tauri v2

```rust
tauri::Builder::default()
    .setup(|app| {
        let data_dir = app.path().app_data_dir()?.join("lead-daemon");
        let daemon = tauri::async_runtime::block_on(kesher_lead_daemon::start(
            kesher_lead_daemon::DaemonConfig { data_dir, port: 0 },
        ))?;
        app.manage(daemon);
        Ok(())
    })
```

`start` needs a tokio runtime; Tauri's async runtime is one. Abort `Daemon::task` to stop the server.
