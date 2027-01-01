//! NUI1 trial: the agent status window drawn with CPUI.
//!
//! Started by the desktop app only when `KESHER_CPUI_OVERLAY` points here. Frames come in on stdin, button presses go
//! out on stdout, and a closed stdin ends the program. Flags for the trial's own checks, never passed by the app:
//! `--capturable` (so a screenshot can see it) and `--probe` (a focusable window with a text field).
#![windows_subsystem = "windows"]

mod frame;
#[cfg(windows)]
mod win;

use std::io::{BufRead, Write};
use std::sync::mpsc::{Receiver, channel};

use cpui::{App, Color, Options, Style, Theme, Ui};
use frame::Frame;

const TITLE: &str = "KesherAI agents";
const RLM: char = '\u{200F}';
const LRM: char = '\u{200E}';
/// First-strong isolate and its end: a title or name keeps its own direction inside the right-to-left line.
const FSI: char = '\u{2068}';
const PDI: char = '\u{2069}';

const PANEL: u32 = 0x181a20;
const GREEN: u32 = 0x4ade80;
const RED: u32 = 0xb3261e;
const GREY: u32 = 0x444444;

/// A line to the app. A closed pipe is not an error: the app is going away.
fn say(line: &str) {
    let mut out = std::io::stdout();
    let _ = writeln!(out, "{line}");
    let _ = out.flush();
}

fn theme() -> Theme {
    let mut t = Theme::dark();
    t.background = Color::hex(PANEL).alpha(0.0);
    t.foreground = Color::hex(0xffffff);
    t.muted_foreground = Color::hex(0xffffff).alpha(0.7);
    t.secondary = Color::hex(GREY);
    t.secondary_foreground = Color::hex(0xffffff);
    t.danger = Color::hex(RED);
    t.danger_foreground = Color::hex(0xffffff);
    t.font_size = 12.0;
    t.font_size_sm = 11.0;
    t.control_height_sm = 24.0;
    t.radius_sm = 12.0;
    t.radius = 12.0;
    t
}

/// The green "running" dot.
fn running(ui: &mut Ui<'_>, side: u32) {
    ui.container(Style::row().w(side).h(side).rounded(side as f32 / 2.0).bg(Color::hex(GREEN))).children(|_| {});
}

struct Overlay {
    /// Lines from the stdin thread; `None` means stdin closed.
    incoming: Option<Receiver<Option<Frame>>>,
    frame: Frame,
    #[cfg_attr(not(windows), allow(dead_code))]
    capturable: bool,
    ready: bool,
}

impl Overlay {
    fn listen(ui: &mut Ui<'_>) -> Receiver<Option<Frame>> {
        let (send, receive) = channel();
        let waker = ui.waker();
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines() {
                let Ok(line) = line else { break };
                if let Some(frame) = frame::parse(&line) {
                    let _ = send.send(Some(frame));
                    waker.wake();
                }
            }
            let _ = send.send(None);
            waker.wake();
        });
        receive
    }

    fn dot(&self, ui: &mut Ui<'_>) {
        let count = self.frame.rows.len() as u32 + self.frame.more;
        let style = Style::row().w_fill().h_fill().rounded(16).bg(Color::hex(PANEL).alpha(0.92)).border(1, Color::hex(0xffffff).alpha(0.2));
        let (_, response) = ui.container(style.justify_center().items_center().gap(5)).children_with_response(|ui| {
            running(ui, 9);
            ui.text(count).font_bold();
        });
        if response.clicked() {
            say("max");
        }
    }

    fn card(&self, ui: &mut Ui<'_>) {
        let style = Style::column().w_fill().px(8).py(6).rounded(14).bg(Color::hex(PANEL).alpha(0.92)).border(1, Color::hex(0xffffff).alpha(0.15));
        ui.container(style).children(|ui| {
            // CPUI does not mirror rows: every row is filled from left to right.
            ui.row().w_fill().gap(6).items_center().children(|ui| {
                if ui.button("–").small().clicked() {
                    say("min");
                }
                if ui.button("השהה הכול · Pause all").small().clicked() {
                    say("pause");
                }
                ui.text(format_args!("{RLM}{}", self.frame.head)).font_semibold().w_fill().truncate();
            });
            for row in &self.frame.rows {
                ui.key((&row.kind, &row.id), |ui| {
                    ui.row().w_fill().h(34).gap(8).items_center().children(|ui| {
                        if ui.button("עצור · Stop").small().danger().clicked() {
                            say(&format!("stop\t{}\t{}", row.kind, row.id));
                        }
                        ui.column().w_fill().children(|ui| {
                            ui.text(format_args!("{RLM}{FSI}{}{PDI}", row.title)).w_fill().truncate();
                            ui.text(format_args!("{RLM}{FSI}{}{PDI} · {LRM}{}{LRM}", row.executor, row.elapsed)).muted().text_sm().w_fill().truncate();
                        });
                        running(ui, 8);
                    });
                });
            }
            if self.frame.more > 0 {
                ui.text(format_args!("{RLM}{LRM}+{}{LRM}", self.frame.more)).muted().w_fill();
            }
        });
    }
}

impl App for Overlay {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        if self.incoming.is_none() {
            self.incoming = Some(Self::listen(ui));
        }
        while let Some(message) = self.incoming.as_ref().and_then(|r| r.try_recv().ok()) {
            match message {
                Some(frame) => self.frame = frame,
                None => ui.quit(),
            }
        }
        let (x, y, w, h) = self.frame.rect;
        let scale = ui.scale_factor();
        ui.set_window_position(x as f32 / scale, y as f32 / scale);
        ui.set_window_size(w as f32 / scale, h as f32 / scale);
        ui.set_click_through(!self.frame.near);
        #[cfg(windows)]
        win::keep(TITLE, self.frame.rect, self.capturable);
        if self.frame.dot {
            self.dot(ui);
        } else {
            self.card(ui);
        }
        if !self.ready {
            self.ready = true;
            say("ready");
        }
    }
}

/// `--probe`: an ordinary window with one text field, to try Hebrew typing and mouse selection in CPUI. The status
/// window itself never takes the keyboard.
struct Probe {
    text: String,
    said: String,
}

impl App for Probe {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        ui.column().w_fill().p(16).gap(8).children(|ui| {
            ui.text(format_args!("{RLM}שדה ניסיון להקלדה ולבחירה בעכבר")).w_fill();
            ui.text_input(&mut self.text).autofocus();
        });
        if self.text != self.said {
            self.said.clone_from(&self.text);
            say(&format!("text\t{}", self.said));
        }
    }
}

fn main() -> Result<(), cpui::Error> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--probe") {
        return cpui::run(Options::new("KesherAI probe").size(420, 140), Probe { text: String::new(), said: String::new() });
    }
    // The first frame places the window before it opens, so it does not jump.
    let mut first = String::new();
    let Some(frame) = std::io::stdin().lock().read_line(&mut first).ok().and_then(|_| frame::parse(&first)) else {
        return Ok(());
    };
    let (x, y, w, h) = frame.rect;
    let mut options = Options::new(TITLE)
        .size(w as f32, h as f32)
        .position(x as f32, y as f32)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .focused(false)
        .skip_taskbar(true)
        .click_through(!frame.near);
    options.themes = (theme(), theme());
    let capturable = args.iter().any(|a| a == "--capturable");
    cpui::run(options, Overlay { incoming: None, frame, capturable, ready: false })
}
