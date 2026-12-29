//! The ComfyUI manager shared with its settings page (W-6, MD-10; routes/comfy.ts): install and start run on their own
//! thread, and the page is answered from the manager's board meanwhile. The caller checks access and saves the
//! settings. Nothing calls it yet, the app owns ComfyUI.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, TryLockError};
use std::thread::{self, JoinHandle};

use super::comfy_manager::{read, view, Board, ComfyHost, ComfyManager, ComfySetup};
use super::comfy_page::{change_settings, has_comfy, live_body, page_view, ComfySettings};
use crate::json::Value;

/// How long a start waits for ComfyUI to answer.
const START_TIMEOUT_MS: u64 = 300_000;
const IDLE: u8 = 0;
const INSTALL: u8 = 1;
const START: u8 = 2;

struct Work<H> {
    manager: ComfyManager,
    host: H,
}

/// What the page's requests share.
pub struct ComfyState<H: ComfyHost + Send> {
    work: Mutex<Work<H>>,
    board: Board,
    /// The folders as they are; the port and the own folder come from the settings.
    setup: ComfySetup,
    settings: Mutex<ComfySettings>,
    /// The work on its own thread: [`IDLE`], [`INSTALL`] or [`START`].
    busy: Mutex<u8>,
    stop: Arc<AtomicBool>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<H: ComfyHost + Send + 'static> ComfyState<H> {
    /// `stop` is the host's own flag: a Stop during a start ends its programs too.
    pub fn new(setup: ComfySetup, settings: ComfySettings, host: H, stop: Arc<AtomicBool>) -> Arc<Self> {
        let manager = ComfyManager::new(setup.clone());
        let board = manager.board();
        Arc::new(ComfyState { work: Mutex::new(Work { manager, host }), board, setup, settings: Mutex::new(settings), busy: Mutex::new(IDLE), stop })
    }

    fn setup_now(&self) -> ComfySetup {
        let settings = lock(&self.settings);
        let folder = settings.folder.as_deref().map(Into::into);
        ComfySetup { port: settings.port, folder, ..self.setup.clone() }
    }

    /// The manager, unless it is in use.
    fn idle(&self) -> Option<MutexGuard<'_, Work<H>>> {
        let mut work = match self.work.try_lock() {
            Ok(work) => work,
            Err(TryLockError::Poisoned(e)) => e.into_inner(),
            Err(TryLockError::WouldBlock) => return None,
        };
        work.manager.setup = self.setup_now();
        Some(work)
    }

    fn status(&self) -> Value {
        match self.idle() {
            Some(mut work) => work.manager.status(),
            None => view(&self.setup_now(), &read(&self.board)),
        }
    }

    /// `GET /api/comfy`, also while an install or a start runs.
    pub fn page(&self) -> Value {
        let status = self.status();
        page_view(status, &lock(&self.settings))
    }

    /// `GET /api/comfy/live`; `queue` is ComfyUI's `/queue`, `None` when it did not answer.
    pub fn live(&self, queue: Option<&Value>) -> Value {
        let status = self.status();
        let flag = |key: &str| status.get(key) == Some(&Value::Bool(true));
        let phase = status.get("phase").and_then(Value::as_str);
        live_body(flag("installed"), flag("managed") && flag("running"), phase, queue)
    }

    /// Runs `work` on a thread; `None` when other work already runs there.
    fn begin(self: &Arc<Self>, kind: u8, work: impl FnOnce(&mut Work<H>, &AtomicBool) + Send + 'static) -> Option<JoinHandle<()>> {
        let mut busy = lock(&self.busy);
        if *busy != IDLE {
            return None;
        }
        *busy = kind;
        self.stop.store(false, Ordering::Relaxed);
        if kind == INSTALL {
            // The answer to the request already says so.
            read(&self.board).phase = Some("installing");
        }
        let state = Arc::clone(self);
        Some(thread::spawn(move || {
            // Also after a panic, so the next request can work.
            struct Done<'a>(&'a Mutex<u8>);
            impl Drop for Done<'_> {
                fn drop(&mut self) {
                    *lock(self.0) = IDLE;
                }
            }
            let _done = Done(&state.busy);
            let mut held = lock(&state.work);
            held.manager.setup = state.setup_now();
            work(&mut held, &state.stop);
        }))
    }

    /// `POST /api/comfy/install`: the answer, and the thread when this request started it.
    pub fn install(self: &Arc<Self>) -> (Value, Option<JoinHandle<()>>) {
        // The failure is in the state the page reads.
        let thread = self.begin(INSTALL, |w, _| drop(w.manager.install(&mut w.host)));
        (self.page(), thread)
    }

    /// `POST /api/comfy/start`.
    pub fn start(self: &Arc<Self>) -> (Value, Option<JoinHandle<()>>) {
        let thread = self.begin(START, |w, stop| drop(w.manager.start(&mut w.host, START_TIMEOUT_MS, stop)));
        (self.page(), thread)
    }

    /// `POST /api/comfy/stop`: ends a start on its way, then ComfyUI. An install goes on, as in the app.
    pub fn stop(&self) -> Value {
        // Held to the end, so no start slips in between.
        let busy = lock(&self.busy);
        if *busy != INSTALL {
            if *busy == START {
                self.stop.store(true, Ordering::Relaxed);
            }
            let mut work = lock(&self.work);
            let Work { manager, host } = &mut *work;
            manager.stop(host);
        }
        drop(busy);
        self.page()
    }

    /// `PUT /api/comfy`; `local` says the request came from this computer. The settings after it are for the caller to
    /// save.
    ///
    /// # Errors
    /// The status and text of [`change_settings`]; nothing is changed then.
    pub fn change(&self, body: &Value, local: bool) -> Result<(Value, ComfySettings), (u16, &'static str)> {
        let settings = {
            let mut settings = lock(&self.settings);
            change_settings(&mut settings, body, local, &has_comfy)?;
            settings.clone()
        };
        Ok((self.page(), settings))
    }
}
