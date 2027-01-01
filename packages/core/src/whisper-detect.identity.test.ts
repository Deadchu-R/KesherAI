import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { cleanTranscript, WhisperEngine } from "./whisper.js";

interface Reply {
  body?: string;
  status?: number;
  failure?: string;
}

const detectReplies: Reply[] = [
  { body: "" },
  { body: "{}" },
  { body: "not JSON" },
  { body: "false" },
  { body: JSON.stringify({ language_probabilities: { English: 0.1, Hebrew: 0.75, EN: "0.2", fra: 4, ru: -1, עברית: 0.5 } }) },
  { body: '{"language_probabilities":{"he":0.1,"en":0.2,"he":0.3,"ar":1e999}}' },
  { body: JSON.stringify({ language_probabilities: { de: "Infinity", ar: null, yi: true, ja: [0.3], fr: {} }, detected_language: "EN" }) },
  { body: JSON.stringify({ language_probabilities: ["en", 0.9], detected_language: "hEbReW", detected_language_probability: "0x2" }) },
  { body: JSON.stringify({ language_probabilities: 7, detected_language: ["eng"] }) },
  { body: JSON.stringify({ detected_language: "he", detected_language_probability: 0 }) },
  { body: JSON.stringify({ detected_language: "עברית", detected_language_probability: 1 }) },
  { body: JSON.stringify({ detected_language: "en", detected_language_probability: {} }) },
  { body: '{"detected_language":"en","detected_language_probability":1e308}' },
  { status: 503, body: '{"detected_language":"en"}' },
  { failure: "השרת לא זמין 🌧️" },
];

const transcripts: Array<Reply & { language: string; size?: number }> = [
  { language: "auto", body: '{"text":""}' },
  { language: "he", size: 2 ** 21, body: JSON.stringify({ text: " \n[00:00:01.000 --> 00:00:02.000] שלום 😀\r\n[NOISE]\n עולם\u00a0  טוב \t", language: "HE" }) },
  { language: "EN", body: '{"text":"[MUSIC]\\nhello"}' },
  { language: "eng", body: '{"text":null}' },
  { language: "עברית", body: "{}" },
  { language: "en", body: "[]" },
  { language: "en", body: "null" },
  { language: "en", body: "" },
  { language: "en", body: "{" },
  { language: "en", body: "<html>unavailable</html>" },
  { language: "en", body: '{"text":"שלום 😀",}' },
  { language: "en", body: '{\r\n"text" "hello"}' },
  { language: "en", body: '{"text":"hello"} false' },
  { language: "en", body: '{"text":"\\q"}' },
  { language: "en", body: '{"text":"\\u012x"}' },
  { language: "en", body: '{"text":"\\\\unfinished' },
  { language: "en", body: '{"text":"hello","extra":1e+}' },
  { language: "en", body: "[1 2]" },
  { language: "en", body: "          x          " },
  { language: "en", body: '{"text":42}' },
  { language: "en", body: '{"text":"hello","detected_language":42}' },
  { language: "en", status: 413, body: '{"text":"ignored"}' },
  { language: "he", failure: "השרת לא זמין 🌧️" },
];

test("whisper server detection and transcription match the Rust fixture", async (t) => {
  const file = fileURLToPath(import.meta.url);
  const engine = Object.assign(new WhisperEngine(".", () => ".", {} as never, async () => ({ nvidia: false })), {
    // Only the general model exists. These paths exercise stat without creating model files.
    modelPath: (key: string) => key === "he" ? `${file}.missing` : file,
    serverBinary: async () => "fake",
    server: async () => 1,
    binary: async () => undefined,
  });
  const cases = [];
  const inputs = [
    ...detectReplies.map((reply) => ({ kind: "detect" as const, language: "auto", size: 0, reply })),
    ...transcripts.map(({ language, size = 0, ...reply }) => ({ kind: "transcribe" as const, language, size, reply })),
  ];
  for (const input of inputs) {
    const { kind, language, size, reply } = input;
    const wav = Buffer.alloc(size, 0x5a);
    const requests: Array<{ language: string; detect: boolean; size: number }> = [];
    const fetch = t.mock.method(globalThis, "fetch", async (_url, init) => {
      const form = init?.body;
      assert.ok(form instanceof FormData);
      const file = form.get("file");
      assert.ok(file instanceof Blob);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), wav);
      const requestedLanguage = form.get("language");
      assert.equal(typeof requestedLanguage, "string");
      requests.push({ language: requestedLanguage!, detect: form.get("detect_language") === "true", size: file.size });
      if (reply.failure !== undefined) throw new Error(reply.failure);
      return new Response(reply.body, { status: reply.status ?? 200 });
    });
    try {
      let result;
      if (kind === "detect") {
        result = { probabilities: (await engine.detectLanguages(wav)) ?? null };
      } else {
        // Use the server path directly so its errors are visible before the CLI fallback.
        result = await engine["fast"](wav, language).then(
          (text) => {
            assert.ok(text !== undefined);
            return { text: cleanTranscript(text) };
          },
          (error: Error) => ({ error: error.message }),
        );
      }
      assert.equal(requests.length, 1);
      cases.push({ ...input, request: requests[0], result });
    } finally {
      fetch.mock.restore();
    }
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("whisper_detect", cases);
  assert.deepEqual(readGolden("whisper_detect").map((value: unknown) => JSON.stringify(value)), cases.map((value) => JSON.stringify(value)));
});
