//! JavaScript's `Date`, for the texts both the core and the tool crates write.

/// `new Date(ms).toISOString()` for years 1970 to 9999.
pub fn iso(ms: f64) -> String {
    let ms = ms.max(0.0) as u64;
    let (days, rest) = (ms / 86_400_000, ms % 86_400_000);
    // Civil date from days since 1970 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + u64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000)
}

#[cfg(test)]
mod tests {
    use super::iso;

    #[test]
    fn epoch_zero() {
        assert_eq!(iso(0.0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn negative_clamps_to_epoch() {
        assert_eq!(iso(-1.0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(-86_400_000.0), "1970-01-01T00:00:00.000Z");
    }

    #[test]
    fn leap_day_2024_and_the_day_after() {
        assert_eq!(iso(1_709_164_800_000.0), "2024-02-29T00:00:00.000Z");
        assert_eq!(iso(1_709_251_200_000.0), "2024-03-01T00:00:00.000Z");
    }

    #[test]
    fn end_of_year_1999() {
        assert_eq!(iso(946_684_799_999.0), "1999-12-31T23:59:59.999Z");
    }

    #[test]
    fn leap_century_2000() {
        assert_eq!(iso(951_782_400_000.0), "2000-02-29T00:00:00.000Z");
        assert_eq!(iso(951_868_800_000.0), "2000-03-01T00:00:00.000Z");
    }

    #[test]
    fn milliseconds_are_kept() {
        assert_eq!(iso(1_709_210_096_789.0), "2024-02-29T12:34:56.789Z");
    }

    #[test]
    fn far_date_year_9999() {
        assert_eq!(iso(253_402_300_799_999.0), "9999-12-31T23:59:59.999Z");
    }
}
