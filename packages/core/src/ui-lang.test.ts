/** Notifications follow the interface's language (ui-lang.ts). */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { bi, chosenLang, fromEn, fromHe, initUiLang, oneLanguage, setUiLang } from "./ui-lang.js";

after(() => initUiLang(undefined));

test("until the page says, texts stay as they were written", () => {
  initUiLang(undefined);
  assert.equal(chosenLang(), undefined);
  assert.equal(bi("שלום", "Hello"), "שלום / Hello");
  assert.equal(fromHe("שלום", "Hello"), "שלום");
  assert.equal(fromEn("שלום", "Hello"), "Hello");
  assert.equal(oneLanguage("שלום / Hello"), "שלום / Hello");
});

test("the choice is kept for the next start", async () => {
  const file = join(await mkdtemp(join(tmpdir(), "ui-lang-")), "ui-lang.json");
  initUiLang(file);
  setUiLang("en");
  initUiLang(file);
  assert.equal(chosenLang(), "en");
  assert.equal(bi("שלום", "Hello"), "Hello");
  assert.equal(fromHe("שלום", "Hello"), "Hello");
});

test("two-language texts: only the chosen half", () => {
  initUiLang(undefined);
  setUiLang("en");
  assert.equal(oneLanguage("💤 Codex: אין משימות / no work is ready"), "💤 Codex: no work is ready");
  assert.equal(oneLanguage("3 עבדו קודם.\nNo agent is running."), "No agent is running.");
  assert.equal(oneLanguage("Waiting: the drive is away. / ממתין: הכונן לא מחובר."), "Waiting: the drive is away.");
  assert.equal(oneLanguage("docs / notes"), "docs / notes");
  setUiLang("he");
  assert.equal(oneLanguage("☁ כולם סיימו / All ended"), "☁ כולם סיימו");
  assert.equal(oneLanguage("3 עבדו קודם.\nNo agent is running."), "3 עבדו קודם.");
  assert.equal(fromEn("שלום", "Hello"), "שלום");
});
