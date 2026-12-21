import { withToken } from "./api";

/**
 * Plays Hebrew Kokoro WAV chunks as they arrive from the computer.
 * @param text - The text to read aloud.
 * @param rate - Playback speed.
 * @param signal - Stops the stream and any queued playback.
 * @returns Whether playback started, so the caller can fall back without repeating speech.
 */
export async function playKokoroHebrew(text: string, rate: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return false;
  const url = new URL(withToken("/api/speech/tts/hebrew/stream"), location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const audio = new AudioContext();
  try {
    const ready = audio.resume();
    // The browser can suspend audio until it receives a user gesture.
    void ready.catch(() => undefined);
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      let started = false;
      let closed = false;
      let pending = 0;
      let tail = 0;
      let decoded = Promise.resolve();
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        signal.removeEventListener("abort", finish);
        socket.close();
        resolve(started);
      };
      const timeout = setTimeout(finish, 100_000);
      const drained = () => { if (closed && pending === 0) finish(); };
      signal.addEventListener("abort", finish, { once: true });
      socket.onopen = () => socket.send(text.slice(0, 4000));
      socket.onerror = finish;
      socket.onclose = () => { closed = true; drained(); };
      socket.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (!(data instanceof ArrayBuffer)) return finish();
        pending++;
        decoded = decoded.then(async () => {
          await ready;
          if (settled) return;
          const buffer = await audio.decodeAudioData(data);
          if (settled) return;
          const source = audio.createBufferSource();
          source.buffer = buffer;
          source.playbackRate.value = rate;
          source.connect(audio.destination);
          source.onended = () => { pending--; drained(); };
          const at = Math.max(audio.currentTime, tail);
          source.start(at);
          tail = at + buffer.duration / rate;
          started = true;
        }).catch(finish);
      };
    });
  } finally {
    await audio.close().catch(() => undefined);
  }
}
