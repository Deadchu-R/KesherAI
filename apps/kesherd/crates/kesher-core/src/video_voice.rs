//! Voice clean-up for one clip of the video export (`packages/core/src/video-voice.ts`).
//! Only the filter text is built here, from fixed numbers; nothing calls it yet.

use crate::json::Value;

/// One clip's voice clean-up.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Voice {
    /// Noise reduction: 1 light, 2 strong.
    pub n: Option<u8>,
    /// Rumble cut (highpass 80 Hz).
    pub r: bool,
    /// Soften harsh "s" sounds (de-ess).
    pub s: bool,
    /// Level the voice.
    pub l: bool,
}

/// A safe setting from anything sent: the four known fields only, off values dropped.
/// `None` when the clip's sound is left as it is.
pub fn clean_voice(given: &Value) -> Option<Voice> {
    let n = given.get("n").and_then(Value::as_f64);
    let on = |key: &str| given.get(key) == Some(&Value::Bool(true));
    let out = Voice {
        n: if n == Some(1.0) {
            Some(1)
        } else if n == Some(2.0) {
            Some(2)
        } else {
            None
        },
        r: on("r"),
        s: on("s"),
        l: on("l"),
    };
    (out != Voice::default()).then_some(out)
}

/// The FFmpeg audio filters to put after the clip's tempo and volume, or an empty text.
pub fn voice_filter(voice: Option<Voice>) -> String {
    let Some(v) = voice else {
        return String::new();
    };
    let mut out = String::new();
    if v.r {
        out.push_str(",highpass=f=80");
    }
    // As `cleanVoice` again in the TypeScript: only 1 and 2 count.
    match v.n {
        Some(1) => out.push_str(",afftdn=nr=12:nf=-40"),
        Some(2) => out.push_str(",afftdn=nr=24:nf=-40"),
        _ => {}
    }
    if v.s {
        out.push_str(",deesser=i=0.4");
    }
    if v.l {
        out.push_str(",dynaudnorm=f=250:g=5:p=0.9");
    }
    out
}
