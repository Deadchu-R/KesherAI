//! Safe FFmpeg inputs (port of `packages/core/src/ffmpeg-input.ts`): every input opened from a user's file allows only
//! local files and pipes, for the input and anything it nests.

/// The protocols an input may use: a local file, or a pipe we opened ourselves.
pub const FF_PROTOCOLS: &str = "file,pipe";

/// The FFmpeg arguments that open one input with only local files and pipes allowed:
/// `[...before, "-protocol_whitelist", "file,pipe", "-i", file]`.
pub fn ff_input(file: &str, before: &[&str]) -> Vec<String> {
    let mut args: Vec<String> = before.iter().map(|s| s.to_string()).collect();
    args.extend(["-protocol_whitelist", FF_PROTOCOLS, "-i", file].iter().map(|s| s.to_string()));
    args
}
