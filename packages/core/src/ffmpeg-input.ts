/**
 * Safe FFmpeg inputs. A media file the user (or a chat) hands us can be a playlist (`.m3u8`, `.ffconcat`, a crafted
 * `.mp4` with an HLS stream inside) whose entries point at `http://`, `tcp://` or other protocols, so FFmpeg would
 * open network connections or read other files from a "plain" local file. Every input we open from a user's file
 * goes through {@link ffInput}, which allows only local files and pipes for that input and anything it nests.
 */

/** The protocols an input may use: a local file, or a pipe we opened ourselves. */
export const FF_PROTOCOLS = "file,pipe";

/**
 * The FFmpeg arguments that open one input with only local files and pipes allowed.
 *
 * @param file - The input file (or `pipe:N`).
 * @param before - Input options that must sit right before this `-i` (for example `-ss`, `-loop`, a hardware decoder).
 * @returns `[...before, "-protocol_whitelist", "file,pipe", "-i", file]`.
 */
export function ffInput(file: string, before: readonly string[] = []): string[] {
  return [...before, "-protocol_whitelist", FF_PROTOCOLS, "-i", file];
}
