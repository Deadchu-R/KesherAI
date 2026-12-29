//! WAV automation and effects orchestration for the Sound editor.

pub const MAX_BYTES: u64 = 200 * 1024 * 1024;
const MAX_FRAMES: usize = 44100 * 60 * 20;

/// Decoded audio with one sample vector per channel.
#[derive(Clone, Debug, PartialEq)]
pub struct Pcm {
    pub rate: u32,
    pub channels: Vec<Vec<f32>>,
}

impl Pcm {
    fn frames(&self) -> usize {
        self.channels.first().map_or(0, Vec::len)
    }
}

fn u16_at(bytes: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(bytes[offset..offset + 2].try_into().unwrap())
}

fn u32_at(bytes: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(bytes[offset..offset + 4].try_into().unwrap())
}

/// Reads RIFF/WAVE integer PCM or floating-point samples.
pub fn read_wav(bytes: &[u8]) -> Result<Pcm, String> {
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a WAV file".into());
    }
    let mut format = None;
    let mut offset = 12;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32_at(bytes, offset + 4) as usize;
        let body = offset + 8;
        if id == b"fmt " && body + 16 <= bytes.len() {
            let mut kind = u16_at(bytes, body);
            if kind == 0xfffe && size >= 26 {
                if body + 26 > bytes.len() {
                    return Err("Offset is outside the bounds of the DataView".into());
                }
                kind = u16_at(bytes, body + 24);
            }
            format = Some((
                kind,
                usize::from(u16_at(bytes, body + 2)),
                u32_at(bytes, body + 4),
                u16_at(bytes, body + 14),
            ));
        } else if let (b"data", Some((kind, count, rate, bits))) = (id, format) {
            if !matches!((kind, bits), (1, 8 | 16 | 24 | 32) | (3, 32 | 64)) {
                let label = match kind {
                    1 => "PCM".into(),
                    3 => "float".into(),
                    _ => format!("type {kind}"),
                };
                return Err(format!("unsupported format ({label}, {bits} bit)"));
            }
            if !(1..=8).contains(&count) || !(1000..=400000).contains(&rate) {
                return Err("unusual channel count or rate".into());
            }
            let width = usize::from(bits / 8);
            let data = &bytes[body..bytes.len().min(body.saturating_add(size))];
            let frames = data.len() / (width * count);
            if frames > MAX_FRAMES {
                return Err("too long (over 20 minutes)".into());
            }
            let mut channels = vec![Vec::new(); count];
            for channel in &mut channels {
                channel.reserve_exact(frames);
            }
            for frame in data.chunks_exact(width * count) {
                for (channel, sample) in channels.iter_mut().zip(frame.chunks_exact(width)) {
                    channel.push(decode_sample(kind, bits, sample));
                }
            }
            return Ok(Pcm { rate, channels });
        }
        offset = body.saturating_add(size).saturating_add(size % 2);
    }
    Err("no sound data found".into())
}

fn decode_sample(kind: u16, bits: u16, sample: &[u8]) -> f32 {
    match (kind, bits) {
        (3, 32) => f32::from_le_bytes(sample.try_into().unwrap()),
        (3, 64) => f64::from_le_bytes(sample.try_into().unwrap()) as f32,
        (1, 8) => (f32::from(sample[0]) - 128.0) / 128.0,
        (1, 16) => f32::from(i16::from_le_bytes(sample.try_into().unwrap())) / 32768.0,
        (1, 24) => {
            let signed = i32::from_le_bytes([0, sample[0], sample[1], sample[2]]) >> 8;
            signed as f32 / 8388608.0
        }
        (1, 32) => i32::from_le_bytes(sample.try_into().unwrap()) as f32 / 2147483648.0,
        _ => unreachable!("format validated before decoding"),
    }
}

/// Writes interleaved 16-bit PCM with the editor's asymmetric full-scale conversion.
pub fn write_wav(pcm: &Pcm) -> Vec<u8> {
    let count = pcm.channels.len();
    let frames = pcm.frames();
    let data = frames * count * 2;
    let stride = (count * 2) as u32;
    let mut out = Vec::with_capacity(44 + data);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(data as u32).wrapping_add(36).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    for (value, width) in [
        (16, 4), (1, 2), (count as u32, 2), (pcm.rate, 4),
        (pcm.rate.wrapping_mul(stride), 4), (stride, 2), (16, 2),
    ] {
        out.extend_from_slice(&value.to_le_bytes()[..width]);
    }
    out.extend_from_slice(b"data");
    out.extend_from_slice(&(data as u32).to_le_bytes());
    for frame in 0..frames {
        for channel in &pcm.channels {
            let x = f64::from(channel.get(frame).copied().unwrap_or(0.0)).clamp(-1.0, 1.0);
            let scaled = if x < 0.0 { x * 32768.0 } else { x * 32767.0 };
            let sample = (scaled + 0.5).floor() as i16;
            out.extend_from_slice(&sample.to_le_bytes());
        }
    }
    out
}
