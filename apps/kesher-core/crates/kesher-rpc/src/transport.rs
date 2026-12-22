//! Local transports: a Unix domain socket (Linux/macOS) or a Windows Named Pipe. Never TCP.
//!
//! Framing: one JSON-RPC message per line (`\n`-delimited JSON). serde_json never writes a raw newline inside a
//! value, so a line is always one whole message. A line longer than [`MAX_MESSAGE_BYTES`] closes the connection.
//!
//! Access: the socket file is mode 0600 (owner only); the pipe has a DACL for the owner and SYSTEM only and
//! rejects remote (SMB) clients, and the first instance is created with FILE_FLAG_FIRST_PIPE_INSTANCE so another
//! process cannot squat on the name first and then also serve it.

use crate::protocol::{Router, PARSE_ERROR};
use std::io::{self, BufRead, BufReader, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;

/// Largest accepted message (one line), 16 MiB.
pub const MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;

/// The stream type of one connection.
#[cfg(unix)]
pub type Stream = std::os::unix::net::UnixStream;
/// The stream type of one connection (a pipe handle, read and written like a file).
#[cfg(windows)]
pub type Stream = std::fs::File;

/// The default endpoint: `KESHER_CORE_ENDPOINT` when set, else a per-user pipe name / socket path.
pub fn default_endpoint() -> String {
    if let Ok(e) = std::env::var("KESHER_CORE_ENDPOINT") {
        if !e.trim().is_empty() {
            return e;
        }
    }
    #[cfg(windows)]
    {
        // Pipe names are machine-wide; the session id keeps two signed-in users apart.
        let session = std::env::var("SESSIONNAME").unwrap_or_default();
        format!(r"\\.\pipe\kesher-core-{}", sanitize(&session))
    }
    #[cfg(unix)]
    {
        let dir = std::env::var("XDG_RUNTIME_DIR")
            .ok()
            .filter(|d| !d.is_empty())
            .unwrap_or_else(|| std::env::temp_dir().to_string_lossy().into_owned());
        // SAFETY: getuid has no preconditions and cannot fail.
        let uid = unsafe { libc_getuid() };
        format!("{}/kesher-core-{}.sock", dir.trim_end_matches('/'), uid)
    }
}

#[cfg(windows)]
fn sanitize(s: &str) -> String {
    s.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' }).collect()
}

#[cfg(unix)]
extern "C" {
    #[link_name = "getuid"]
    fn libc_getuid() -> u32;
}

/// Serves one connection until the peer closes it (or sends an over-long line).
pub fn serve_connection<S: Read + Write>(stream: S, router: &Router) -> io::Result<()> {
    let mut reader = BufReader::with_capacity(64 * 1024, stream);
    let mut line = Vec::with_capacity(4096);
    loop {
        line.clear();
        let n = (&mut reader).take(MAX_MESSAGE_BYTES as u64 + 1).read_until(b'\n', &mut line)?;
        if n == 0 {
            return Ok(());
        }
        if line.len() > MAX_MESSAGE_BYTES {
            let err = format!(
                r#"{{"jsonrpc":"2.0","id":null,"error":{{"code":{PARSE_ERROR},"message":"Message too large"}}}}"#
            );
            let out = reader.get_mut();
            out.write_all(err.as_bytes())?;
            out.write_all(b"\n")?;
            return out.flush();
        }
        let text = match std::str::from_utf8(&line) {
            Ok(t) => t.trim(),
            Err(_) => "\u{0}", // not UTF-8: answered as a parse error
        };
        if text.is_empty() {
            continue;
        }
        if let Some(mut reply) = router.handle_text(text) {
            reply.push('\n');
            let out = reader.get_mut();
            out.write_all(reply.as_bytes())?;
            out.flush()?;
        }
    }
}

/// Stops a running [`Listener`] from another thread.
#[derive(Clone)]
pub struct StopHandle {
    endpoint: String,
    stop: Arc<AtomicBool>,
}

impl StopHandle {
    /// Asks the accept loop to end. Open connections finish on their own threads.
    pub fn stop(&self) {
        if !self.stop.swap(true, Ordering::SeqCst) {
            // Wake the blocked accept with a throwaway connection.
            let _ = connect_stream(&self.endpoint);
        }
    }
}

/// A bound endpoint, ready to [`run`](Listener::run).
pub struct Listener {
    endpoint: String,
    router: Arc<Router>,
    stop: Arc<AtomicBool>,
    #[cfg(unix)]
    inner: std::os::unix::net::UnixListener,
    #[cfg(windows)]
    inner: win::PipeServer,
}

impl Listener {
    /// Binds `endpoint` (a socket path, or a `\\.\pipe\…` name on Windows). Fails if a live server already has it.
    pub fn bind(endpoint: &str, router: Router) -> io::Result<Listener> {
        #[cfg(unix)]
        let inner = unix_bind(endpoint)?;
        #[cfg(windows)]
        let inner = win::PipeServer::new(endpoint)?;
        Ok(Listener {
            endpoint: endpoint.to_string(),
            router: Arc::new(router),
            stop: Arc::new(AtomicBool::new(false)),
            inner,
        })
    }

    /// The endpoint this listener is bound to.
    pub fn endpoint(&self) -> &str {
        &self.endpoint
    }

    /// A handle that ends [`run`](Listener::run) from another thread.
    pub fn stop_handle(&self) -> StopHandle {
        StopHandle { endpoint: self.endpoint.clone(), stop: self.stop.clone() }
    }

    /// Accepts connections until stopped; each connection is served on its own thread.
    pub fn run(mut self) -> io::Result<()> {
        loop {
            let stream = self.accept()?;
            if self.stop.load(Ordering::SeqCst) {
                return Ok(());
            }
            let router = self.router.clone();
            thread::spawn(move || {
                let _ = serve_connection(stream, &router);
            });
        }
    }

    #[cfg(unix)]
    fn accept(&mut self) -> io::Result<Stream> {
        loop {
            match self.inner.accept() {
                Ok((s, _)) => return Ok(s),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        }
    }

    #[cfg(windows)]
    fn accept(&mut self) -> io::Result<Stream> {
        self.inner.accept()
    }
}

#[cfg(unix)]
impl Drop for Listener {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.endpoint);
    }
}

#[cfg(unix)]
fn unix_bind(path: &str) -> io::Result<std::os::unix::net::UnixListener> {
    use std::os::unix::fs::PermissionsExt;
    use std::os::unix::net::{UnixListener, UnixStream};
    if std::path::Path::new(path).exists() {
        if UnixStream::connect(path).is_ok() {
            return Err(io::Error::new(io::ErrorKind::AddrInUse, "kesher-core is already running on this socket"));
        }
        std::fs::remove_file(path)?; // a stale socket from a crashed run
    }
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

/// Opens a raw connection to `endpoint`.
pub fn connect_stream(endpoint: &str) -> io::Result<Stream> {
    #[cfg(unix)]
    {
        Stream::connect(endpoint)
    }
    #[cfg(windows)]
    {
        win::connect(endpoint)
    }
}

/// A blocking JSON-RPC client over the same local transport.
pub struct Client {
    reader: BufReader<Stream>,
    next_id: u64,
    line: String,
}

impl Client {
    pub fn connect(endpoint: &str) -> io::Result<Client> {
        Ok(Client { reader: BufReader::new(connect_stream(endpoint)?), next_id: 1, line: String::new() })
    }

    /// Calls `method` and waits for its reply. The outer error is the transport, the inner one the server's.
    pub fn call(
        &mut self,
        method: &str,
        params: serde_json::Value,
    ) -> io::Result<Result<serde_json::Value, crate::protocol::RpcError>> {
        let id = self.next_id;
        self.next_id += 1;
        let mut msg = serde_json::json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }).to_string();
        msg.push('\n');
        let out = self.reader.get_mut();
        out.write_all(msg.as_bytes())?;
        out.flush()?;
        self.line.clear();
        if self.reader.read_line(&mut self.line)? == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "kesher-core closed the connection"));
        }
        let mut reply: serde_json::Value = serde_json::from_str(&self.line)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        if reply["id"] != serde_json::json!(id) {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "reply id does not match the request"));
        }
        if let Some(err) = reply.get("error") {
            return Ok(Err(crate::protocol::RpcError {
                code: err["code"].as_i64().unwrap_or(crate::protocol::INTERNAL_ERROR),
                message: err["message"].as_str().unwrap_or_default().to_string(),
                data: err.get("data").cloned(),
            }));
        }
        Ok(Ok(reply["result"].take()))
    }
}

#[cfg(windows)]
mod win {
    use super::Stream;
    use std::io;
    use std::os::windows::io::FromRawHandle;
    use std::ptr;
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, LocalFree, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::Authorization::ConvertStringSecurityDescriptorToSecurityDescriptorW;

    /// SDDL_REVISION_1.
    const SDDL_REVISION: u32 = 1;
    use windows_sys::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX};
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
        PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
    };

    /// Owner rights (OW) and SYSTEM (SY) get full access; nobody else, and nothing is inherited (P).
    const SDDL: &str = "D:P(A;;GA;;;OW)(A;;GA;;;SY)";
    const BUFFER: u32 = 64 * 1024;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub struct PipeServer {
        name: Vec<u16>,
        descriptor: PSECURITY_DESCRIPTOR,
        /// The instance waiting for the next client (stored as usize so the struct is Send).
        pending: usize,
    }

    // SAFETY: the descriptor is only read, and the pending handle is only used by the thread that owns the server.
    unsafe impl Send for PipeServer {}

    impl PipeServer {
        pub fn new(endpoint: &str) -> io::Result<PipeServer> {
            if !endpoint.starts_with(r"\\.\pipe\") {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, r"a pipe name starts with \\.\pipe\"));
            }
            let mut descriptor: PSECURITY_DESCRIPTOR = ptr::null_mut();
            let sddl = wide(SDDL);
            // SAFETY: sddl is NUL-terminated; descriptor receives a LocalAlloc'ed buffer, freed in Drop.
            let ok = unsafe {
                ConvertStringSecurityDescriptorToSecurityDescriptorW(
                    sddl.as_ptr(),
                    SDDL_REVISION,
                    &mut descriptor,
                    ptr::null_mut(),
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut server = PipeServer { name: wide(endpoint), descriptor, pending: 0 };
            server.pending = server.create(true)? as usize;
            Ok(server)
        }

        fn create(&self, first: bool) -> io::Result<HANDLE> {
            let attrs = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: self.descriptor,
                bInheritHandle: 0,
            };
            let open_mode = PIPE_ACCESS_DUPLEX | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
            // SAFETY: name is NUL-terminated and attrs lives across the call.
            let h = unsafe {
                CreateNamedPipeW(
                    self.name.as_ptr(),
                    open_mode,
                    PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
                    PIPE_UNLIMITED_INSTANCES,
                    BUFFER,
                    BUFFER,
                    0,
                    &attrs,
                )
            };
            if h == INVALID_HANDLE_VALUE {
                let err = io::Error::last_os_error();
                if first && err.raw_os_error() == Some(5 /* ERROR_ACCESS_DENIED */) {
                    return Err(io::Error::new(io::ErrorKind::AddrInUse, "this pipe name is already served"));
                }
                return Err(err);
            }
            Ok(h)
        }

        /// Waits for a client on the pending instance, then opens the next instance before handing it out.
        pub fn accept(&mut self) -> io::Result<Stream> {
            loop {
                let h = self.pending as HANDLE;
                // SAFETY: h is a valid pipe handle owned by this server.
                let connected = unsafe { ConnectNamedPipe(h, ptr::null_mut()) } != 0
                    || unsafe { GetLastError() } == ERROR_PIPE_CONNECTED;
                self.pending = self.create(false)? as usize;
                if connected {
                    // SAFETY: h is an owned handle; the File closes it when dropped.
                    return Ok(unsafe { std::fs::File::from_raw_handle(h as _) });
                }
                // The client left before we got it (e.g. ERROR_NO_DATA): drop that instance and wait again.
                // SAFETY: h is owned and not used after this.
                unsafe { CloseHandle(h) };
            }
        }
    }

    impl Drop for PipeServer {
        fn drop(&mut self) {
            // SAFETY: both were allocated by this server and are not used after drop.
            unsafe {
                if self.pending != 0 {
                    CloseHandle(self.pending as HANDLE);
                }
                LocalFree(self.descriptor as _);
            }
        }
    }

    /// Opens the client end; retries while every instance is busy (up to about one second).
    pub fn connect(endpoint: &str) -> io::Result<Stream> {
        let mut tries = 0;
        loop {
            match std::fs::OpenOptions::new().read(true).write(true).open(endpoint) {
                Ok(f) => return Ok(f),
                Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && tries < 1000 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(1));
                }
                Err(e) => return Err(e),
            }
        }
    }
}
