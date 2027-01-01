//! NUI2 trial: one small Hebrew screen in CPUI, the twin of `../web/assets/index.html`.
//!
//! Sample data only. CPUI does not mirror rows, so rows are declared left to right.

use cpui::{App, Ui};

const ROWS: usize = 500;

/// Text of a sample row; the web page builds the same strings.
fn row_text(i: usize) -> String {
    let n = i + 1;
    if i % 2 == 0 {
        format!("{n}. לבדוק את הגיבוי של המחשב")
    } else {
        format!("{n}. לעדכן את README בגרסה 0.{n} (דחוף)")
    }
}

#[cfg(target_os = "android")]
#[link(name = "log")]
unsafe extern "C" {
    fn __android_log_write(priority: i32, tag: *const u8, text: *const u8) -> i32;
}

/// Writes a line to logcat, read by `../run-emulator.sh`.
fn log(text: &str) {
    #[cfg(target_os = "android")]
    {
        let text = format!("{}\0", text.replace('\0', " "));
        // SAFETY: both strings are NUL terminated and live for the call.
        unsafe { __android_log_write(4, b"NUI2\0".as_ptr(), text.as_ptr()) };
    }
    #[cfg(not(target_os = "android"))]
    println!("{text}");
}

#[derive(Default)]
struct Screen {
    frames: u32,
    draft: String,
    logged: String,
    sent: Vec<String>,
    open: usize,
    shown: bool,
}

impl App for Screen {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        // The second call comes after the first frame was drawn.
        self.frames = self.frames.saturating_add(1);
        if self.frames == 1 {
            ui.waker().wake();
        } else if self.frames == 2 {
            log("ready");
        }
        ui.column().fill().p(16).gap(8).children(|ui| {
            ui.heading("משימות לדוגמה").w_fill();
            ui.text("נפח פנוי: 476 GB בכונן C (NTFS), בדיקה אחרונה 12:30.").w_fill();
            let total = ROWS + self.sent.len();
            let mut clicked = None;
            ui.list(total).row_height(48).fill().show(|ui, row| {
                let text = match row.checked_sub(ROWS) {
                    Some(i) => self.sent[i].clone(),
                    None => row_text(row),
                };
                if ui.button(text).w_fill().clicked() {
                    clicked = Some(row);
                }
            });
            if let Some(row) = clicked {
                self.open = row;
                ui.open_dialog("task");
                log("dialog open");
            }
            ui.row().w_fill().gap(8).children(|ui| {
                let send = ui.button("שלח").primary().clicked();
                let entered = ui
                    .text_input(&mut self.draft)
                    .placeholder("כתבו הודעה")
                    .response()
                    .submitted();
                if (send || entered) && !self.draft.is_empty() {
                    log(&format!("sent {}", self.draft));
                    self.sent.push(std::mem::take(&mut self.draft));
                }
            });
        });
        let open = self.open;
        let shown = ui.dialog("task").title("פרטי המשימה").children(|ui| {
            ui.text(row_text(open % ROWS)).w_fill();
            ui.text("חזרה סוגרת את החלון הזה.").w_fill();
        });
        if self.shown && shown.is_none() {
            log("dialog closed");
        }
        self.shown = shown.is_some();
        if self.draft != self.logged {
            self.logged.clone_from(&self.draft);
            log(&format!("draft [{}]", self.draft));
        }
    }
}

/// Called by the system once the activity exists.
#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
fn android_main(android: cpui::AndroidApp) {
    log("main");
    let options = cpui::Options::new("NUI2 CPUI");
    if let Err(error) = cpui::run(android, options, Screen::default()) {
        log(&format!("error {error}"));
    }
}

/// Keeps the screen type checked on a computer, where there is no activity to start it.
#[cfg(not(target_os = "android"))]
pub fn check() -> impl App {
    log("host check");
    Screen::default()
}
