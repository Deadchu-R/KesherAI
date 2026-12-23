//! Heavy work sent elsewhere (K129): the words and the checks of packages/core/src/heavy-route.ts: change them
//! together. `tests/engine_heavy.rs` replays what the TypeScript writes. The requests to the other computer, the
//! files and the job table are not ported.

use crate::json::Value;

/// The video memory heavy work needs here, MB.
const HEAVY_VRAM_MB: u64 = 6144;
/// The largest starting file sent to another computer.
pub const MAX_SEND_BYTES: u64 = 25 * 1024 * 1024;

fn pick(he: bool, hebrew: impl Into<String>, english: impl Into<String>) -> String {
    if he {
        hebrew.into()
    } else {
        english.into()
    }
}

/// Why heavy work does not run here (`reason`: `battery`, `game`, `pinned` or `low-vram`).
pub fn why_not_here(reason: &str, he: bool) -> String {
    match reason {
        "battery" => pick(he, "המחשב הזה על סוללה, ועבודה כבדה לא רצה על מחשב נייד על סוללה", "this computer is on battery, and heavy work never runs on a laptop on battery"),
        "game" => pick(he, "משחק רץ עכשיו במחשב הזה, ועבודה כבדה לא רצה בזמן משחק", "a game is running on this computer, and heavy work never runs during a game"),
        "pinned" => pick(he, "הצ'אט הזה מוגדר להריץ עבודה כבדה במחשב אחר", "this chat is set to run heavy work on another computer"),
        _ => {
            let gb = HEAVY_VRAM_MB / 1024;
            pick(he, format!("למחשב הזה אין מספיק זיכרון גרפי (צריך לפחות {gb} GB)"), format!("this computer does not have enough graphics memory (it needs at least {gb} GB)"))
        }
    }
}

/// The line when a chat's chosen computer could not take a job; empty without a refusal.
pub fn choice_note(target: &str, refused: Option<&str>, asked: Option<&str>, name: Option<&str>, he: bool) -> String {
    let why = match refused {
        Some("unknown-computer") => pick(he, "הוא עוד לא דיווח על החומרה שלו או שהוא לא ברשימה", "it has not reported its hardware yet, or it is not in My devices"),
        Some("offline") => pick(he, "הוא לא מחובר עכשיו", "it is offline now"),
        Some("light") => pick(he, "הוא מחשב נייד על סוללה", "it is a laptop on battery"),
        Some("game-running") => pick(he, "משחק רץ בו עכשיו", "a game is running on it now"),
        Some("too-small") => pick(he, "אין בו מספיק זיכרון לעבודה הזו", "it does not have enough memory for this job"),
        _ => return String::new(),
    };
    let who = asked.map_or_else(|| pick(he, "המחשב הזה", "this computer"), str::to_string);
    let then = match target {
        "here" => pick(he, "העבודה רצה במחשב הזה לפי החומרה", "it runs on this computer by hardware"),
        "peer" => pick(he, format!("העבודה עברה ל-{} לפי החומרה", name.unwrap_or("מחשב אחר")), format!("it went to {} by hardware", name.unwrap_or("another computer"))),
        _ => pick(he, "אין עכשיו מחשב אחר שיכול לקחת אותה", "no other computer can take it now"),
    };
    pick(he, format!("הבחירה של הצ'אט ({who}) לא התקבלה: {why}. {then}."), format!("This chat's choice ({who}) was not used: {why}. {then}."))
}

/// The message when a heavy job (`image`, `video`, `music`, `3d`, `chat` or `code`) runs nowhere now.
pub fn heavy_refusal(target: &str, reason: &str, name: Option<&str>, kind: &str, he: bool) -> String {
    let what = match kind {
        "image" => pick(he, "יצירת תמונות", "making pictures"),
        "video" => pick(he, "יצירת סרטונים", "making videos"),
        "music" => pick(he, "יצירת מוזיקה וצלילים", "making music and sounds"),
        "3d" => pick(he, "יצירת מודלים בתלת־ממד", "making 3D models"),
        "chat" => pick(he, "מודל צ'אט גדול", "a big chat model"),
        _ => pick(he, "מודל קוד גדול", "a big code model"),
    };
    let why = why_not_here(reason, he);
    let mb = MAX_SEND_BYTES / 1_048_576;
    if let Some(name) = name.filter(|n| target == "peer" && !n.is_empty()) {
        return pick(
            he,
            format!("לא הופעל: {what} — {why}. {name} יכול להריץ את זה, אבל את הקובץ שהעבודה מתחילה ממנו אי אפשר לשלוח (גדול מ-{mb} MB): פתחו את KesherAI ב-{name} ובקשו שם."),
            format!("Not run: {what}: {why}. {name} can run it, but the file this job starts from cannot be sent (over {mb} MB): open KesherAI on {name} and ask there."),
        );
    }
    let fix = match reason {
        "game" => pick(he, "סיימו את המשחק או הדליקו את המחשב החזק שלכם (בהמכשירים שלי), ונסו שוב.", "Close the game, or turn on your strong computer (in My devices), and try again."),
        "battery" => pick(he, "חברו את המטען, או הדליקו את המחשב החזק שלכם (בהמכשירים שלי), ונסו שוב.", "Plug in the charger, or turn on your strong computer (in My devices), and try again."),
        _ => pick(he, "הדליקו מחשב חזק יותר (בהמכשירים שלי) או בחרו מודל בענן, ונסו שוב.", "Turn on a stronger computer (in My devices) or pick a cloud model, and try again."),
    };
    pick(
        he,
        format!("לא הופעל: {what} — {why}, ואין עכשיו מחשב אחר מחובר שיכול לקחת את זה. {fix}"),
        format!("Not run: {what}: {why}, and no other computer of yours that can take it is online now. {fix}"),
    )
}

/// Whether a job may still run here.
pub fn may_run_here(target: &str, reason: &str) -> bool {
    target == "here" || (target == "none" && reason == "low-vram")
}

/// The input as it may go to another computer: of the first 32, plain values with plain names, text cut at 10,000
/// UTF-16 units, and never `download`.
pub fn forward_input(input: &[(String, Value)]) -> Vec<(String, Value)> {
    let plain = |k: &str| !k.is_empty() && k.len() <= 40 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    input
        .iter()
        .take(32)
        .filter(|(k, _)| k != "download" && plain(k))
        .filter_map(|(k, v)| {
            let v = match v {
                Value::Str(s) => {
                    let mut units = 0;
                    Value::Str(s.chars().take_while(|c| {
                        units += c.len_utf16();
                        units <= 10_000
                    }).collect())
                }
                Value::Bool(_) => v.clone(),
                Value::Num(_) if v.as_f64().is_some_and(f64::is_finite) => v.clone(),
                _ => return None,
            };
            Some((k.clone(), v))
        })
        .collect()
}

/// A result file's path as it may be written here: relative, plain characters, no `..`, a media kind.
pub fn safe_rel(rel: &str) -> Option<String> {
    let mut clean = rel.replace('\\', "/");
    while let Some(rest) = clean.strip_prefix("./") {
        clean = rest.trim_start_matches('/').to_string();
    }
    let plain = clean.chars().all(|c| c.is_ascii_alphanumeric() || "_ .()/-".contains(c));
    let kinds = "png jpg jpeg webp gif mp4 webm mov wav mp3 flac ogg glb gltf obj fbx stl ply usdz";
    let media = clean.rsplit_once('.').is_some_and(|(_, ext)| kinds.split(' ').any(|k| ext.eq_ignore_ascii_case(k)));
    let inside = !clean.starts_with('/') && clean.split('/').all(|p| p != ".." && !p.is_empty());
    (clean.len() <= 200 && plain && media && inside).then_some(clean)
}
