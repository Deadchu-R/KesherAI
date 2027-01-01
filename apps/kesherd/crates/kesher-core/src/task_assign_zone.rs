//! A real [`LocalZone`] for `task_assign`: the computer's time zone, read as JavaScript's `Date` reads it. The zone's
//! offsets are the host's to give (a [`Zone`] from `local_time`); the wall-clock rules (a time that happens twice is the
//! earlier one, a skipped time takes the offset from before) are those of `local_time`.

use crate::local_time::{self, Zone};
use crate::task_assign::LocalZone;

/// [`LocalZone`] over the host's [`Zone`].
pub struct HostZone<'a>(pub &'a dyn Zone);

impl LocalZone for HostZone<'_> {
    fn offset_at(&self, utc_ms: i64) -> i64 {
        (self.0.offset_minutes(utc_ms as f64) * 60_000.0) as i64
    }

    fn resolve_local(&self, wall_ms: i64) -> i64 {
        let seconds = local_time::from_local(self.0, 1970, 1, 1, 0, 0, wall_ms.div_euclid(1000));
        seconds as i64 + wall_ms.rem_euclid(1000)
    }
}
