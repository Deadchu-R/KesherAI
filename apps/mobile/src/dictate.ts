/**
 * On-device voice dictation: the phone records to a WAV file in memory, then whisper.cpp on the
 * desktop transcribes it (the desktop route already owns the engine and models). A pure recorder
 * here means no native speech module is needed on the phone.
 */

/** A 16 kHz mono PCM recorder built on React Native's native recording, keeping samples in memory. */
export interface Recorder {
  /** How many seconds were recorded so far. */
  seconds(): number;
  /** The WAV bytes recorded so far (16 kHz mono 16-bit PCM). */
  wav(): ArrayBuffer;
  stop(): void;
}

const RATE = 16000;

/**
 * Turns raw 16 kHz mono 16-bit samples into a WAV ArrayBuffer (the desktop transcribes it).
 *
 * @param samples - The PCM samples, little-endian Int16.
 * @returns The complete WAV file bytes.
 */
export function samplesToWav(samples: Int16Array): ArrayBuffer {
  const out = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(out);
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, samples[i], true);
  return out;
}

/**
 * A recorder that keeps PCM samples it is given by the native layer (getSamples), and produces a WAV.
 *
 * @param getSamples - The native recording source (e.g. react-native-audio-api), 16 kHz mono Int16.
 * @returns A {@link Recorder} that does not write to disk.
 */
export function makeRecorder(getSamples: () => Int16Array): Recorder {
  let stopped = false;
  return {
    seconds: () => getSamples().length / RATE,
    wav: () => samplesToWav(getSamples()),
    stop: () => { stopped = true; },
  };
}
