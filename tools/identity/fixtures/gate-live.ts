/**
 * TO-08 (docs/RUST_SPLIT.md): the live sentence translator (packages/shared/src/sentence-stream.ts) as the TypeScript
 * runs it: how a stream is cut into sentences and code blocks, and what the translated answer and its pieces are, with
 * a stand-in translator. Made-up text only.
 *
 * Writes `gate-live.jsonl`; `packages/core/src/gate-live.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/gate-live.ts`.
 */
import { LiveTranslation, SentenceSplitter, type SentenceChunk } from "../../../packages/shared/src/sentence-stream.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];

/** The text in pieces of `size` characters (code points). */
const pieces = (text: string, size: number): string[] => {
  const all = [...text];
  const out: string[] = [];
  for (let i = 0; i < all.length; i += size) out.push(all.slice(i, i + size).join(""));
  return out;
};

const TEXTS: [string, string][] = [
  ["empty", ""],
  ["spaces only", "  \n\n "],
  ["english", "Hello there. How are you? Fine!\nNext line"],
  ["hebrew", "שלום לך. מה שלומך? גרסה 3.5 יצאה׃ סוף"],
  ["closers", 'He said "stop." (Really!) ‘Yes?’ Then… [done.] end'],
  ["code block", "Run this:\n```js\nconst a = 1. b = 2;\n```\nThen `x.y()` works. Ok."],
  ["open fence", "```\nhalf. done"],
  ["fence without a line end", "```a. b```"],
  ["fence then text on its line", "```a``` and. more\nlast"],
  ["fence in the middle", "Look ```x. y``` here. End"],
  ["indented fence", "\n\n  ```\nA. B.\n```\n\nAfter. "],
  ["open inline code", "A `b. c. d\ne` f. g"],
  ["list", "1. One\n2. Two.\n\n- Three!\r\nFour?  \n"],
  ["marks without space", "a.b.c?d!e...f"],
  ["other spaces", "One.\u00a0Two.\u2003Three.\tFour.\ufeffFive."],
  ["leading spaces", "   Indented. Next.   "],
  ["emoji", "Done 🎉. Next 👍! 🙂"],
];

for (const [why, text] of TEXTS) {
  for (const size of [1, 3, 7, 1000]) {
    const s = new SentenceSplitter();
    const steps: SentenceChunk[][] = [];
    for (const d of pieces(text, size)) steps.push(s.push(d));
    steps.push(s.flush());
    cases.push({ part: "split", why: `${why} / ${size}`, deltas: pieces(text, size), chunks: steps.map((c) => c.map((x) => [x.text, x.gap, x.keep])) });
  }
}

/** The stand-in translator: what it answers for a sentence, by the case's rule. */
async function live(why: string, deltas: string[], rule: string, stopAfter?: number): Promise<void> {
  const asked: string[] = [];
  const parts: string[] = [];
  const stop = new AbortController();
  const translate = async (s: string): Promise<string> => {
    asked.push(s);
    if (asked.length === stopAfter) stop.abort();
    if (rule === "fail-second" && asked.length === 2) throw new Error("no translator");
    if (rule === "empty") return "  ";
    return rule === "padded" ? `  [${s}]\n` : `[${s}]`;
  };
  const t = new LiveTranslation(translate, (p) => parts.push(p), stop.signal);
  for (const d of deltas) t.push(d);
  const end = await t.finish().then((text) => ({ text }), (e: Error) => ({ error: e.message }));
  cases.push({ part: "live", why, deltas, rule, stopAfter: stopAfter ?? null, asked, parts, ...end });
}

await live("in order, code passes", ["One. Tw", "o.\n```\ncode.\n```\n", "Three"], "brackets");
await live("a failure stops asking", ["One. Two. Three. Four."], "fail-second");
await live("padded answers are trimmed", ["One. Two.\n\nThree.\n"], "padded");
await live("an empty answer keeps the sentence", ["One. Two. "], "empty");
await live("stopped", ["One. Two. Three."], "brackets", 1);
await live("nothing", [], "brackets");

writeGolden("gate-live", cases);
