import { test } from "node:test";
import assert from "node:assert/strict";
import { answerInUserLanguage, needsTranslation, protect, restore, translatePrompt, userLanguage } from "./answer-language.js";
import { HEBREW_CASES, hebrewPrompt, runHebrewCheck, scoreHebrew } from "./hebrew-check.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

interface Case {
  fn: string;
  in: Record<string, unknown>;
  out: unknown;
}

async function buildCases(): Promise<Case[]> {
  const cases: Case[] = [];

  // userLanguage
  const userLangInputs = [
    "תקן לי את הבאג ב-Player.cs",
    "fix the bug",
    "",
    "שלום",
    "של",
    "مرحبا كيف حالك",
    "Привет как дела",
    "```ts\nconst x = 'שלום עולם';\n```",
    "`שלום` [עברית](https://example.com/שלום) only latin",
    "https://example.com/שלוםעברית hello",
    "אבג مرحبا Привет",
    "ab مرحب",
    "ab Прив",
  ];
  for (const text of userLangInputs) {
    cases.push({ fn: "userLanguage", in: { text }, out: userLanguage(text) ?? null });
  }

  // needsTranslation
  const needsInputs: Array<[string, "he" | "ar" | "ru"]> = [
    ["I fixed the null check in the Update method and added a guard so the player cannot move while paused.", "he"],
    ["הצ'אט מראה זוג שبنוי על רתיחות 反复", "he"],
    ["תיקנתי את הבדיקה ב-`Update()`:\n```csharp\nif (player == null) return; // guard against missing player reference here\n```", "he"],
    ["Done.", "he"],
    ["", "he"],
    ["See src/very/long/path/name/to/some/file/that/has/many/letters/in/it.ts and https://example.com/some/very/long/url/with/many/latin/letters", "he"],
    ["שלום/a", "he"],
    ["הנה תשובה בעברית עם Привет בפנים", "he"],
    ["هذا جواب عربي قصير وفيه كلمات عربية كافية", "ar"],
    ["I fixed the null check in the Update method and added a guard so the player cannot move while paused.", "ar"],
    ["Это ответ на русском языке с достаточным числом букв", "ru"],
    ["Это ответ на русском с 中文 смешано", "ru"],
    ["I fixed the null check in the Update method and added a guard so the player cannot move while paused.", "ru"],
  ];
  for (const [answer, lang] of needsInputs) {
    cases.push({ fn: "needsTranslation", in: { answer, lang }, out: needsTranslation(answer, lang) });
  }

  // protect & restore
  const protectInputs = [
    "Use `speed` here:\n```cs\nx = 1;\n```\nSee https://docs.unity3d.com/x",
    "Plain Hebrew text שלום עולם",
    "",
    "See (https://example.com/a) and `a\nb` and ```unclosed\ncode",
    "First `one` then ```\ntwo\n``` then https://example.com/three",
  ];
  for (const answer of protectInputs) {
    cases.push({ fn: "protect", in: { answer }, out: protect(answer) });
  }

  const p0 = protect("Use `speed` here:\n```cs\nx = 1;\n```\nSee https://docs.unity3d.com/x");
  const restoreInputs: Array<[string, string[]]> = [
    [p0.text.replace("Use", "השתמש ב"), p0.kept],
    ["בלי סימנים", p0.kept],
    ["text ⟦99⟧ unchanged", []],
    ["⟦01⟧ and ⟦0⟧ and ⟦1⟧", ["zero", "one"]],
    ["⟦0⟧ missing one", ["zero", "one"]],
    ["", []],
  ];
  for (const [text, kept] of restoreInputs) {
    cases.push({ fn: "restore", in: { text, kept }, out: restore(text, kept) ?? null });
  }

  // translatePrompt
  for (const lang of ["he", "ar", "ru"] as const) {
    cases.push({ fn: "translatePrompt", in: { lang }, out: translatePrompt(lang) });
  }

  // answerInUserLanguage (fake translator only)
  const answerA = "I changed the movement so the player keeps a constant speed on every computer. Use `Time.deltaTime` in Update.";
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "replace", answer: answerA, userText: "למה השחקן זז מהר מדי?" },
    out: (await answerInUserLanguage(answerA, "למה השחקן זז מהר מדי?", async (_s, t) =>
      t.replace("I changed the movement so the player keeps a constant speed on every computer. Use", "שיניתי את התנועה כך שלשחקן תהיה מהירות קבועה בכל מחשב. השתמש ב").replace("in Update.", "בתוך Update.")
    )) ?? null,
  });
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "englishUser", answer: answerA, userText: "why is it fast?" },
    out: (await answerInUserLanguage(answerA, "why is it fast?", async () => "x")) ?? null,
  });
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "blank", answer: "   ", userText: "תתקן את הקוד" },
    out: (await answerInUserLanguage("   ", "תתקן את הקוד", async () => "x")) ?? null,
  });
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "emptyReply", answer: answerA, userText: "תתקן את הקוד" },
    out: (await answerInUserLanguage(answerA, "תתקן את הקוד", async () => "  ")) ?? null,
  });
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "lostMarker", answer: answerA, userText: "תתקן את הקוד" },
    out: (await answerInUserLanguage(answerA, "תתקן את הקוד", async () => "תרגום בלי סימן")) ?? null,
  });
  cases.push({
    fn: "answerInUserLanguage",
    in: { mode: "stillEnglish", answer: answerA, userText: "תתקן את הקוד" },
    out: (await answerInUserLanguage(answerA, "תתקן את הקוד", async (_s, t) => t)) ?? null,
  });

  // HEBREW_CASES & hebrewPrompt
  cases.push({ fn: "HEBREW_CASES", in: {}, out: HEBREW_CASES });
  cases.push({ fn: "hebrewPrompt", in: { en: "Hello world." }, out: hebrewPrompt("Hello world.") });
  cases.push({ fn: "hebrewPrompt", in: { en: "" }, out: hebrewPrompt("") });

  // scoreHebrew
  const c2 = HEBREW_CASES[2]!;
  const scoreInputs: Array<[typeof c2, string]> = [
    [c2, "הרץ npm test לפני שאתה דוחף ל-GitHub."],
    [c2, "Run npm test before you push to GitHub"],
    [c2, "הרץ בדיקות לפני שאתה דוחף ל-גיטהאב."],
    [c2, "אחרי הדחיפה npm test GitHub"],
    [c2, "הרץ npm test לפני GitHub " + "תמיד תמיד תמיד תמיד ".repeat(3)],
    [c2, ""],
    [c2, "הרץ npm test לפני GitHub hello world"],
    [HEBREW_CASES[0]!, "יצרתי את הקובץ notes.md בתיקייה שלך."],
    [HEBREW_CASES[1]!, "ההורדה הסתיימה אבל הבדיקה לא התאימה אז מחקתי את הקובץ."],
    [{ en: "a b", keep: ["x", "y", "z"], stems: [["א"], ["ב"], ["ג"]] }, "א x y z"],
    [{ en: "  a   b  ", keep: [], stems: [] }, "שלום שלום שלום שלום שלום שלום שלום שלום שלום שלום שלום שלום"],
    [{ en: "a b", keep: [], stems: [["שלום"]] }, "שלום " + "אחד שתיים שלוש ארבע ".repeat(3)],
  ];
  for (const [c, out] of scoreInputs) {
    cases.push({ fn: "scoreHebrew", in: { c, out }, out: scoreHebrew(c, out) });
  }

  // runHebrewCheck (fake model only)
  {
    let n = 0;
    let t = 0;
    const rep = await runHebrewCheck("model-2b.gguf", async () => {
      n++;
      if (n === 1) throw new Error("down");
      if (n === 2) return "";
      return "קובץ תיקייה הורדה מחיקה";
    }, () => (t += 100));
    cases.push({ fn: "runHebrewCheck", in: { mode: "mixed", model: "model-2b.gguf" }, out: rep });
  }
  {
    let t = 0;
    const rep = await runHebrewCheck("empty-model.gguf", async () => "   ", () => (t += 37));
    cases.push({ fn: "runHebrewCheck", in: { mode: "allEmpty", model: "empty-model.gguf" }, out: rep });
  }

  return cases;
}

test("answer_language and hebrew_check identity fixture", async () => {
  const cases = await buildCases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("answer_language", cases);
  const golden = readGolden("answer_language");
  assert.deepEqual(
    golden.map((c) => JSON.stringify(c)),
    cases.map((c) => JSON.stringify(c)),
  );
});
