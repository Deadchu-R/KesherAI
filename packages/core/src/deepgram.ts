/**
 * Deepgram speech to text (docs/research SYNTHESIS CH-14): a cloud option that reads Hebrew well (Nova-3), paid from
 * the free credit of the user's own account. The key is the one the user typed in "Add connection" (type `deepgram`);
 * it is never put in a message. The connection is speech only: it lists no chat models.
 */
import type { Provider, ProviderConfig, ProviderFactory } from "@kesher/providers";
import { redact } from "./free-cloud.js";

/** Deepgram's API. */
export const DEEPGRAM_BASE = "https://api.deepgram.com/v1";

/** The model used: Nova-3 reads Hebrew and English. */
export const DEEPGRAM_MODEL = "nova-3";

const MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".webm": "audio/webm",
  ".mp4": "video/mp4",
};

/**
 * The address of one transcription request.
 *
 * @param baseUrl - The API's base URL.
 * @param language - `auto` (Deepgram detects it) or a code like `he`.
 * @returns The `/listen` URL with the model and language.
 */
export function deepgramUrl(baseUrl: string, language?: string): string {
  const q = new URLSearchParams({ model: DEEPGRAM_MODEL, smart_format: "true" });
  if (language && language !== "auto") q.set("language", language);
  else q.set("detect_language", "true");
  return `${baseUrl.replace(/\/$/, "")}/listen?${q.toString()}`;
}

/**
 * Sends a recording to Deepgram and returns the text.
 *
 * @param apiKey - The user's key.
 * @param data - The recording's bytes.
 * @param ext - Its type, e.g. `.wav` (sets the content type; Deepgram also reads it from the bytes).
 * @param language - `auto` or a code like `he`.
 * @param opts - The base URL and (for tests) the fetch to use.
 * @returns The text.
 * @throws When Deepgram answers with an error (the key is removed from the text).
 */
export async function deepgramTranscribe(apiKey: string, data: Buffer, ext: string, language?: string, opts: { baseUrl?: string; fetch?: typeof fetch } = {}): Promise<string> {
  const doFetch = opts.fetch ?? fetch;
  const res = await doFetch(deepgramUrl(opts.baseUrl ?? DEEPGRAM_BASE, language), {
    method: "POST",
    headers: { authorization: `Token ${apiKey}`, "content-type": MIME[ext.toLowerCase()] ?? "application/octet-stream" },
    body: new Uint8Array(data),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(redact(`Deepgram answered ${res.status}: ${(await res.text()).slice(0, 200)}`, apiKey));
  const json = (await res.json()) as { results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> } };
  return String(json.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "").trim();
}

/** The `deepgram` connection: speech only, so it lists no models; Settings › Speech offers it as "cloud:<id>". */
export const deepgramFactory: ProviderFactory = {
  type: "deepgram",
  displayName: "Deepgram (speech to text)",
  categories: [],
  create: (config: ProviderConfig): Provider => ({
    id: config.id,
    name: config.name ?? config.id,
    location: "cloud",
    capabilities: {},
    checkHealth: async () => !!config.apiKey,
    listModels: async () => [],
  }),
};
