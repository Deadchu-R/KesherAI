//! The work group's channel to the app (W-2, [`crate::host_link`]): the app takes its calls with `POST /v1/work-host`
//! and answers them with packages/core/src/kesherd-work.ts. The settings copy is the task engine's: the app sends it
//! there.

use std::time::Duration;

use super::{AppPort, ASK};
use crate::host_link::{Closed, HostLink, Unanswered};
use crate::json::Value;
use crate::tasks::app_link::{AppLink, APP};

/// Every host call of the work group by name. A name that is not here is refused.
pub const CALLS: &[(&str, Closed)] = &[("notify", Closed::Keep), ("busy", Closed::Fail), ("selfWork.run", Closed::Fail), ("selfWork.restart", Closed::Fail)];

/// A restart may have to start the self-work worker first: the app waits a minute for it.
const RESTART: Duration = Duration::from_secs(90);

/// The server's channel: what `POST /v1/work-host` and the loops share.
pub static HOST: HostLink = HostLink::new(CALLS);

/// The channel and the settings copy, as the hosts' app.
pub struct Linked {
    host: &'static HostLink,
    settings: &'static AppLink,
}

impl Linked {
    /// The calls go over `host`; the copy is `settings`'.
    pub const fn new(host: &'static HostLink, settings: &'static AppLink) -> Linked {
        Linked { host, settings }
    }

    /// The server's own.
    pub const fn server() -> Linked {
        Linked::new(&HOST, &APP)
    }
}

impl AppPort for Linked {
    fn copy(&self) -> Option<Value> {
        self.settings.copy()
    }

    fn tell(&self, name: &str, args: Value) -> bool {
        self.host.tell(name, args)
    }

    fn ask(&self, name: &str, args: Value) -> Result<Value, Unanswered> {
        self.host.ask(name, args, if name == "selfWork.restart" { RESTART } else { ASK })
    }
}
