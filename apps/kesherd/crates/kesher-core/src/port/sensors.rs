//! `GET /api/pc/power`, `/gpu-list` and `/gpu-counters`: what the app otherwise reads by starting PowerShell or
//! `typeperf` on Windows, asked from Windows here (no crate: `extern` declarations). Read-only, and only on Windows:
//! elsewhere, and on anything Windows will not say, the route declines and the app reads it its own way
//! (packages/core/src/kesherd-sensors.ts). These are not routes of the app's own server.

use crate::api::{Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[
    Route { method: "GET", pattern: "/api/pc/power", handle: |_, _| sys::power().and_then(|(ac, flag)| power_json(ac, flag)).map_or_else(Response::declined, |j| Response::ok(&j)) },
    Route { method: "GET", pattern: "/api/pc/gpu-list", handle: |_, _| answer("lines", sys::gpu_entries().and_then(|e| gpu_lines(&e))) },
    Route { method: "GET", pattern: "/api/pc/gpu-counters", handle: |_, _| answer("csv", sys::gpu_counters().and_then(|(mem, util)| counters_csv(&mem, &util))) },
];

fn answer(key: &str, text: Option<String>) -> Response {
    text.map_or_else(Response::declined, |t| Response::ok(&Json::Obj(vec![(key.into(), Json::text(&t))])))
}

/// `SYSTEM_POWER_STATUS`'s `ACLineStatus` and `BatteryFlag` as the app's power reading. `None` when unknown.
fn power_json(ac: u8, flag: u8) -> Option<Json> {
    if flag == 255 {
        return None;
    }
    let battery = flag & 128 == 0;
    let power = match ac {
        _ if !battery => Some("ac"),
        0 => Some("battery"),
        1 => Some("ac"),
        _ => None,
    };
    let mut out = vec![("battery".to_string(), Json::Bool(battery))];
    if let Some(power) = power {
        out.push(("power".into(), Json::text(power)));
    }
    Some(Json::Obj(out))
}

/// One display adapter's registry values.
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
struct Adapter {
    name: String,
    /// The card's memory in bytes (0: none recorded).
    memory: u64,
    id: String,
}

/// The `name|memory|id` lines the app's PowerShell script prints (`parseWindowsGpus`). `None` without any adapter.
fn gpu_lines(adapters: &[Adapter]) -> Option<String> {
    let clean = |s: &str| s.replace(['|', '\r', '\n'], " ");
    let lines: Vec<String> = adapters.iter().map(|a| format!("{}|{}|{}", clean(&a.name), a.memory, clean(&a.id))).collect();
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// The counters in the shape of `typeperf`'s CSV (a header of counter paths, one sample row), which the app parses
/// (`parseTypeperfGpu`). Each entry is an instance name and its value. `None` without any.
fn counters_csv(mem: &[(String, f64)], util: &[(String, f64)]) -> Option<String> {
    if mem.is_empty() && util.is_empty() {
        return None;
    }
    let mut head = String::from("\"time\"");
    let mut row = String::from("\"now\"");
    let all = mem.iter().map(|m| ("GPU Process Memory", "Dedicated Usage", m)).chain(util.iter().map(|u| ("GPU Engine", "Utilization Percentage", u)));
    for (object, counter, (instance, value)) in all {
        let instance = instance.replace(['"', '\r', '\n'], "");
        head.push_str(&format!(",\"\\\\pc\\{object}({instance})\\{counter}\""));
        row.push_str(&format!(",\"{}\"", if value.is_finite() { *value } else { 0.0 }));
    }
    Some(format!("{head}\n{row}\n"))
}

#[cfg(not(windows))]
mod sys {
    use super::Adapter;

    pub(super) fn power() -> Option<(u8, u8)> {
        None
    }
    pub(super) fn gpu_entries() -> Option<Vec<Adapter>> {
        None
    }
    #[allow(clippy::type_complexity)]
    pub(super) fn gpu_counters() -> Option<(Vec<(String, f64)>, Vec<(String, f64)>)> {
        None
    }
}

#[cfg(windows)]
mod sys {
    use std::ptr::{null, null_mut};

    use super::Adapter;

    #[repr(C)]
    #[derive(Default)]
    struct PowerStatus {
        ac_line: u8,
        battery_flag: u8,
        life_percent: u8,
        status_flag: u8,
        life_time: u32,
        full_life_time: u32,
    }

    /// `PDH_FMT_COUNTERVALUE_ITEM_W`: the name, then the value's status and (8-byte aligned) the number.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Item {
        name: *const u16,
        status: u32,
        value: f64,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemPowerStatus(status: *mut PowerStatus) -> i32;
    }

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(key: isize, sub_key: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut u8, size: *mut u32) -> i32;
    }

    #[link(name = "pdh")]
    extern "system" {
        fn PdhOpenQueryW(source: *const u16, user: usize, query: *mut isize) -> u32;
        fn PdhAddEnglishCounterW(query: isize, path: *const u16, user: usize, counter: *mut isize) -> u32;
        fn PdhCollectQueryData(query: isize) -> u32;
        fn PdhGetFormattedCounterArrayW(counter: isize, format: u32, size: *mut u32, count: *mut u32, items: *mut Item) -> u32;
        fn PdhCloseQuery(query: isize) -> u32;
    }

    /// The predefined handle is the 32-bit number sign-extended.
    const HKEY_LOCAL_MACHINE: isize = 0x8000_0002_u32 as i32 as isize;
    const RRF_RT_ANY: u32 = 0xFFFF;
    const PDH_FMT_DOUBLE: u32 = 0x200;
    const PDH_MORE_DATA: u32 = 0x8000_07D2;
    /// The display adapters' class key.
    const DISPLAY: &str = r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}";
    /// The most bytes of one counter's answer.
    const MAX_ITEMS_BYTES: u32 = 4 * 1024 * 1024;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    pub(super) fn power() -> Option<(u8, u8)> {
        let mut status = PowerStatus::default();
        // SAFETY: `status` is the structure the function fills.
        let ok = unsafe { GetSystemPowerStatus(&mut status) } != 0;
        ok.then_some((status.ac_line, status.battery_flag))
    }

    /// One registry value's bytes.
    fn value(sub_key: &[u16], name: &str) -> Option<Vec<u8>> {
        let name = wide(name);
        let mut data = vec![0u8; 1024];
        let mut size = data.len() as u32;
        // SAFETY: both strings end with a zero, and `size` is the length of `data`.
        let status = unsafe { RegGetValueW(HKEY_LOCAL_MACHINE, sub_key.as_ptr(), name.as_ptr(), RRF_RT_ANY, null_mut(), data.as_mut_ptr(), &mut size) };
        if status != 0 {
            return None;
        }
        data.truncate(size as usize);
        Some(data)
    }

    fn text(sub_key: &[u16], name: &str) -> String {
        let bytes = value(sub_key, name).unwrap_or_default();
        let units: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|b| u16::from_le_bytes(*b)).take_while(|&u| u != 0).collect();
        String::from_utf16_lossy(&units)
    }

    pub(super) fn gpu_entries() -> Option<Vec<Adapter>> {
        let mut out = Vec::new();
        // The adapters are the sub-keys 0000, 0001, ...; numbers can have gaps.
        for n in 0..64 {
            let key = wide(&format!("{DISPLAY}\\{n:04}"));
            let name = text(&key, "DriverDesc");
            if name.is_empty() {
                continue;
            }
            // A QWORD, or 8 (older drivers 4) bytes.
            let memory = value(&key, "HardwareInformation.qwMemorySize").map_or(0, |b| {
                let mut all = [0u8; 8];
                if matches!(b.len(), 4 | 8) {
                    all[..b.len()].copy_from_slice(&b);
                }
                u64::from_le_bytes(all)
            });
            out.push(Adapter { name, memory, id: text(&key, "MatchingDeviceId") });
        }
        Some(out)
    }

    /// An open query, closed on drop.
    struct Query(isize);

    impl Drop for Query {
        fn drop(&mut self) {
            // SAFETY: the handle came from `PdhOpenQueryW` and is closed once.
            unsafe { PdhCloseQuery(self.0) };
        }
    }

    impl Query {
        fn add(&self, path: &str) -> Option<isize> {
            let path = wide(path);
            let mut counter = 0;
            // SAFETY: the query is open, the path ends with a zero.
            let status = unsafe { PdhAddEnglishCounterW(self.0, path.as_ptr(), 0, &mut counter) };
            (status == 0).then_some(counter)
        }
    }

    /// Every instance of a wildcard counter with its value.
    fn values(counter: isize) -> Vec<(String, f64)> {
        let (mut size, mut count) = (0u32, 0u32);
        // SAFETY: a size of 0 asks only for the size needed; nothing is written through the null pointer.
        let status = unsafe { PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, null_mut()) };
        if status != PDH_MORE_DATA || size == 0 || size > MAX_ITEMS_BYTES {
            return Vec::new();
        }
        // u64s, so the items are aligned. The names are stored in the same buffer, after the items.
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        // SAFETY: the buffer has at least `size` bytes.
        let status = unsafe { PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut size, &mut count, buffer.as_mut_ptr().cast()) };
        if status != 0 || count as usize > buffer.len() * 8 / std::mem::size_of::<Item>() {
            return Vec::new();
        }
        // SAFETY: the function wrote `count` items at the start of the buffer, which holds that many.
        let items = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<Item>(), count as usize) };
        items
            .iter()
            // 0 and 1: valid data, new data.
            .filter(|item| item.status <= 1 && !item.name.is_null())
            .map(|item| {
                let mut units = Vec::new();
                for i in 0..1024 {
                    // SAFETY: the name is a zero-terminated string inside the buffer; reading stops at the zero.
                    let unit = unsafe { *item.name.add(i) };
                    if unit == 0 {
                        break;
                    }
                    units.push(unit);
                }
                (String::from_utf16_lossy(&units), item.value)
            })
            .collect()
    }

    /// Dedicated memory and 3D use per process. Takes a second: the use is a rate between two samples.
    #[allow(clippy::type_complexity)]
    pub(super) fn gpu_counters() -> Option<(Vec<(String, f64)>, Vec<(String, f64)>)> {
        let mut handle = 0;
        // SAFETY: a null source means live data; `handle` receives the query.
        if unsafe { PdhOpenQueryW(null(), 0, &mut handle) } != 0 {
            return None;
        }
        let query = Query(handle);
        let memory = query.add(r"\GPU Process Memory(*)\Dedicated Usage")?;
        let engines = query.add(r"\GPU Engine(*engtype_3D)\Utilization Percentage")?;
        // SAFETY: the query is open.
        if unsafe { PdhCollectQueryData(query.0) } != 0 {
            return None;
        }
        std::thread::sleep(std::time::Duration::from_secs(1));
        // SAFETY: the query is open.
        if unsafe { PdhCollectQueryData(query.0) } != 0 {
            return None;
        }
        Some((values(memory), values(engines)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn power_status_reads_as_the_apps_reading() {
        let text = |ac, flag| power_json(ac, flag).map(|j| j.write());
        assert_eq!(text(1, 128).as_deref(), Some(r#"{"battery":false,"power":"ac"}"#));
        assert_eq!(text(0, 1).as_deref(), Some(r#"{"battery":true,"power":"battery"}"#));
        assert_eq!(text(1, 8).as_deref(), Some(r#"{"battery":true,"power":"ac"}"#));
        assert_eq!(text(255, 1).as_deref(), Some(r#"{"battery":true}"#));
        assert_eq!(text(1, 255), None);
    }

    #[test]
    fn adapters_and_counters_are_written_as_the_app_parses_them() {
        assert_eq!(gpu_lines(&[]), None);
        let card = Adapter { name: "AMD|Radeon".into(), memory: 8, id: "pci\\ven_1002".into() };
        assert_eq!(gpu_lines(&[card]).as_deref(), Some("AMD Radeon|8|pci\\ven_1002"));
        assert_eq!(counters_csv(&[], &[]), None);
        let csv = counters_csv(&[("pid_4_luid".into(), 2048.0)], &[("pid_4_engtype_3D".into(), 1.5)]);
        assert_eq!(
            csv.as_deref(),
            Some("\"time\",\"\\\\pc\\GPU Process Memory(pid_4_luid)\\Dedicated Usage\",\"\\\\pc\\GPU Engine(pid_4_engtype_3D)\\Utilization Percentage\"\n\"now\",\"2048\",\"1.5\"\n")
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn off_windows_every_route_declines() {
        let head = crate::protocol::parse_request(b"GET /api/pc/power HTTP/1.1").unwrap();
        let req = crate::api::Request { head: &head, params: Vec::new(), body: Vec::new() };
        for route in ROUTES {
            assert_eq!((route.handle)(&req, &crate::api::FakeHost::default()), Response::declined(), "{}", route.pattern);
        }
    }
}
