//! CPUI trial: a small Hebrew disk check window.
//!
//! std cannot read drive sizes, so the drives are fixed sample data.
//! CPUI does not mirror rows, so the children of each row are added from left to right.
#![windows_subsystem = "windows"]

use cpui::{App, Color, Options, Ui};
use std::io::Write;
use std::time::Instant;

/// Drive letter, size in GB, used GB.
const DRIVES: [(char, u32, u32); 3] = [('C', 476, 391), ('D', 931, 212), ('E', 58, 57)];
const BAR: u32 = 420;

struct DiskCheck {
    start: Instant,
    drawn: bool,
    checks: u32,
}

impl App for DiskCheck {
    fn ui(&mut self, ui: &mut Ui<'_>) {
        if !self.drawn {
            self.drawn = true;
            // Read by the trial workflow. A closed stdout is not an error here.
            let _ = writeln!(std::io::stdout(), "first_ui_ms={}", self.start.elapsed().as_millis());
        }
        ui.column().w_fill().p(24).gap(14).children(|ui| {
            ui.heading("בדיקת דיסקים").w_fill();
            ui.text("נתוני דוגמה: כמה מקום תפוס וכמה פנוי בכל כונן.").muted().w_fill();
            for (letter, total, used) in DRIVES {
                let free = total - used;
                ui.text(format_args!("כונן {letter}: ‏{total} GB בסך הכול")).w_fill();
                let filled = BAR * used / total;
                // Right to left: the used part starts at the right edge.
                ui.row().w_fill().justify_end().children(|ui| {
                    ui.row().w(BAR - filled).h(10).bg(Color::hex(0xd4d4d8)).children(|_| {});
                    ui.row().w(filled).h(10).bg(Color::hex(0x2563eb)).children(|_| {});
                });
                ui.text(format_args!("בשימוש: {used} GB, פנוי: {free} GB")).muted().w_fill();
            }
            ui.row().w_fill().justify_end().gap(12).children(|ui| {
                if self.checks > 0 {
                    ui.text(format_args!("נבדק שוב ({})", self.checks)).muted();
                }
                if ui.button("בדוק שוב").primary().clicked() {
                    self.checks += 1;
                }
            });
        });
    }
}

fn main() -> Result<(), cpui::Error> {
    let app = DiskCheck { start: Instant::now(), drawn: false, checks: 0 };
    cpui::run(Options::new("בדיקת דיסקים").size(480, 420), app)
}
