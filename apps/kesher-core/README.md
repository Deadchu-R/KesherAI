# kesher-core (Rust, M1)

The first step of moving KesherAI's core to Rust (research 16). M1 is the skeleton: a Cargo workspace and a
JSON-RPC 2.0 server on a **local** transport only: a Unix domain socket on Linux/macOS, a Named Pipe on Windows.
No TCP port is opened.

- `crates/kesher-rpc`: the protocol (requests, notifications, batches, standard error codes), the transport
  (newline-delimited JSON, one message per line, 16 MiB per message) and a blocking client.
- `crates/kesher-core`: the process. Methods: `core.ping`, `core.version`, `core.echo`, `core.shutdown`.

Access: the socket file is mode 0600; the pipe allows only its owner and SYSTEM, rejects remote clients, and is
created with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a second server (or a squatter) cannot take the same name.

Endpoint: `--endpoint <path | \\.\pipe\name>`, else `KESHER_CORE_ENDPOINT`, else a per-user default.

## Check

```
cargo test --manifest-path apps/kesher-core/Cargo.toml
cargo run --release --manifest-path apps/kesher-core/Cargo.toml -- bench --calls 20000
```

The tests check the M1 acceptance: a local round trip under 0.3 ms (median of 2000 calls) and no TCP code in the
crates (`std::net`, `TcpListener`, `TcpStream`, `UdpSocket` are refused).

Not yet: a `Cargo.lock` (made by the first `cargo build`), CI, and the Node side that starts the process and calls it.
