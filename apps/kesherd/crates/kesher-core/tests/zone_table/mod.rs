//! A time zone from the table a generator recorded (tools/identity/zones.mjs).

use kesher_core::json::Value;
use kesher_core::local_time::Zone;

pub struct Table(Vec<(f64, f64)>);

impl Table {
    pub fn new(rows: &Value) -> Table {
        let Value::Arr(rows) = rows else { panic!("a table") };
        Table(rows.iter().map(|row| match row {
            Value::Arr(pair) => (pair[0].as_f64().expect("from"), pair[1].as_f64().expect("offset")),
            _ => panic!("a row"),
        }).collect())
    }
}

impl Zone for Table {
    fn offset_minutes(&self, utc_ms: f64) -> f64 {
        let after = self.0.partition_point(|row| row.0 <= utc_ms);
        self.0[after.saturating_sub(1)].1
    }
}
