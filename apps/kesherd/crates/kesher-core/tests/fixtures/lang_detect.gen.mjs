/* global structuredClone, Buffer */
// Writes lang_detect.json from the TypeScript. Run from the repository root:
// node apps/kesherd/crates/kesher-core/tests/fixtures/lang_detect.gen.mjs
import { writeFileSync } from "node:fs";
import { transcribeInParts } from "../../../../../../packages/core/src/lang-detect.ts";

const RATE = 100;
/** A mono WAV from `[seconds, loudness]` stretches. */
function wav(stretches) {
  const samples = stretches.flatMap(([s, loud]) => Array.from({ length: Math.round(s * RATE) }, (_, i) => (i % 2 ? -loud : loud)));
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(v, 44 + i * 2));
  return b;
}

const cases = [];
/** `detect` is answered in turn (the last one repeats); `texts` by language. */
async function add(c) {
  const calls = [];
  let n = 0;
  const engine = {
    detect: async (w) => {
      calls.push(`detect ${w.length}`);
      return c.detect[Math.min(n++, c.detect.length - 1)] ?? undefined;
    },
    transcribe: async (w, lang) => {
      calls.push(`transcribe ${w.length} ${lang}`);
      return c.texts[lang] ?? "";
    },
  };
  const out = await transcribeInParts(engine, wav(c.wav), c.mine, c.timed);
  cases.push({ ...structuredClone(c), out: out ?? null, calls });
}

const mine = ["he", "en"];
const hebrew = "שלום לכולם וברוכים הבאים";
const english = "hello everyone and welcome";
const texts = { he: hebrew, en: english, ru: "привет всем и добро пожаловать", fr: "bonjour à tous" };
await add({ wav: [[30, 900]], mine, texts, detect: [{ he: 0.8, en: 0.1 }] });
await add({ wav: [[60, 900]], mine, texts, detect: [{ he: 0.2, en: 0.6 }, { he: 0.9, en: 0.05 }] });
await add({ wav: [[30, 900]], mine, texts, detect: [{ ru: 0.95, he: 0.02 }] });
await add({ wav: [[30, 900]], mine, texts, detect: [{ ru: 0.5, he: 0.1, en: 0.12 }] });
await add({ wav: [[30, 900]], mine, texts, detect: [{ fr: 0.99 }] });
await add({ wav: [[30, 900]], mine, texts: { he: english, en: english }, detect: [{ he: 0.7, en: 0.3 }] });
await add({ wav: [[30, 900]], mine, texts: { he: "שלום ".repeat(20), en: "a".repeat(40) }, detect: [{ he: 0.7, en: 0.3 }] });
await add({ wav: [[30, 900]], mine, texts: { he: "אחד שתיים שלוש ארבע חמש ".repeat(6), en: english }, detect: [{ he: 0.5, en: 0.5 }] });
await add({ wav: [[30, 900]], mine, texts, detect: [null] });
await add({ wav: [[30, 900]], mine: [], texts, detect: [{ he: 1 }] });
await add({ wav: [], mine, texts, detect: [{ he: 1 }] });
await add({ wav: [[285, 900], [0.5, 0], [34, 900]], mine, texts, detect: [{ he: 0.9 }] });
await add({ wav: [[290, 900], [1, 3], [400, 900], [2, 0], [100, 900]], mine, texts: { he: "[0:01] שלום לכולם\n[1:59] להתראות חברים", en: "[0:02] hello there everyone" }, detect: [{ he: 0.9 }, { he: 0.9 }, { he: 0.9 }, { en: 0.9 }], timed: true });
await add({ wav: [[700, 500]], mine, texts: { he: "" }, detect: [{ he: 0.9 }] });

writeFileSync("apps/kesherd/crates/kesher-core/tests/fixtures/lang_detect.json", `${JSON.stringify(cases, null, 1)}\n`);
