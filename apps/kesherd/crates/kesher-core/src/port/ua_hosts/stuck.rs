//! The hosts of the stuck stops, the run time log and the work drive (UA-09). The resume card is the app's: `resume.push`
//! is not in [`crate::tasks::app_link::CALLS`] yet, so with the real link a stop reaches the phone and the lead but not
//! the card. The worktree path rules (UA-10, [`crate::worktree_safety`]) are pure and need no host.

use std::path::Path;
use std::sync::Arc;

use super::{copied, for_claude, notify, object};
use crate::eta_log::{other_work_drive, EtaLog, StuckDeps, StuckStops};
use crate::json::Value;
use crate::work::AppPort;

pub(crate) struct StuckHost {
    app: Arc<dyn AppPort>,
}

impl StuckDeps for StuckHost {
    fn phone(&mut self, title: &str, body: &str, path: &str) {
        let opts = vec![("path", Value::text(path)), ("category", Value::text("tasks")), ("tags", Value::Arr(vec![Value::text("hourglass")]))];
        notify(self.app.as_ref(), title, body, opts);
    }

    fn lead(&mut self, kind: &str, text: &str) {
        for_claude(self.app.as_ref(), kind, text);
    }

    fn resume(&mut self, item: Value) {
        self.app.tell("resume.push", object(vec![("item", item)]));
    }

    fn hebrew(&self) -> bool {
        copied(self.app.as_ref(), "lang").as_deref() == Some("he")
    }
}

/// The record of stops in the app's `stuck-stops.json`.
pub(crate) fn stuck_stops(data: &Path, app: Arc<dyn AppPort>) -> StuckStops<StuckHost> {
    StuckStops::new(data.join("stuck-stops.json"), StuckHost { app })
}

/// The app's `eta-log.json`.
pub(crate) fn eta_log(data: &Path) -> EtaLog {
    EtaLog::load(&data.join("eta-log.json"))
}

/// The disk a path is on; `None` when the path is not there.
#[cfg(unix)]
fn device(path: &str) -> Option<u64> {
    std::os::unix::fs::MetadataExt::dev(&std::fs::metadata(path).ok()?).into()
}

/// Windows tells drives apart by their letter alone.
#[cfg(not(unix))]
fn device(_: &str) -> Option<u64> {
    None
}

/// The drive of the work folders when it is not the system drive (health.ts).
pub(crate) fn work_drive(dir: Option<&str>) -> Option<String> {
    let system = if cfg!(windows) {
        format!("{}\\", std::env::var("SystemDrive").unwrap_or_else(|_| "C:".to_string()))
    } else {
        std::env::temp_dir().to_string_lossy().into_owned()
    };
    other_work_drive(dir, &system, cfg!(windows), &device)
}

#[cfg(test)]
mod tests {
    use super::super::fakes;
    use super::*;
    use crate::eta_log::StuckStop;

    #[test]
    fn a_stop_that_waits_reaches_the_lead_the_phone_and_the_card_once() {
        let root = fakes::temp("stuck");
        let app = fakes::App::with(r#"{"lang":"en"}"#);
        let mut stops = stuck_stops(&root, app.clone());
        let stop = StuckStop { chat: false, reference: "r-1".into(), title: "Sort".into(), minutes: 20.0, waits: true, at: 5.0 };
        assert!(stops.record(&stop));
        assert!(!stops.record(&stop));
        assert_eq!((app.told("forClaude").len(), app.told("notify").len(), app.told("resume.push").len()), (1, 1, 1));
        assert!(root.join("stuck-stops.json").exists());
        assert!(eta_log(&root).records().is_empty());
        assert_eq!(work_drive(None), None);
        let _ = std::fs::remove_dir_all(root);
    }
}
