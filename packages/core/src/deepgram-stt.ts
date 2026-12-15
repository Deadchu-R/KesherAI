/** Deepgram's prerecorded speech-to-text model used for credit-funded transcription. */
export const DEEPGRAM_STT_MODEL = "nova-3";

/**
 * Transcribes prerecorded audio through Deepgram's Nova-3 REST endpoint.
 *
 * @param apiKey - The user-entered Deepgram credential.
 * @param audio - The recording bytes.
 * @param language - A language code such as `he`, or `auto` to detect it.
 */
export async function deepgramTranscribe(apiKey: string, audio: Buffer, language: string): Promise<string> {
  const url = new URL("https://api.deepgram.com/v1/listen");
  url.searchParams.set("model", DEEPGRAM_STT_MODEL);
  url.searchParams.set("smart_format", "true");
  if (language === "auto") url.searchParams.set("detect_language", "true");
  else url.searchParams.set("language", language);

  const response = await fetch(url, {
    method: "POST",
    headers: { authorization: `Token ${apiKey}`, "content-type": "application/octet-stream" },
    body: new Uint8Array(audio),
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`Deepgram (${response.status})`);
  const result = await response.json() as { results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
  const text = result.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if (typeof text !== "string") throw new Error("Deepgram returned an invalid transcription.");
  return text;
}
