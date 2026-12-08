import assert from "node:assert/strict";
import { test } from "node:test";
import { applyKvDraftPreset, draftPreset, kvAdvice, kvWarning, mtpChoiceOf, parseSpecSupport, withoutSpec } from "./kv-draft-presets.js";

const HELP = "  --spec-type [none|ngram-simple|draft-mtp]  speculative decoding\n  --spec-draft-n-max N  tokens\n";
const OK = { specType: true, mtp: true };

test("kvAdvice: 8-bit from 16384 tokens, nothing for a short or unknown context", () => {
  assert.equal(kvAdvice(32768).kv, "q8_0");
  assert.equal(kvAdvice(16384).kv, "q8_0");
  assert.equal(kvAdvice(8192).kv, undefined);
  assert.equal(kvAdvice(undefined).kv, undefined);
});

test("kvWarning: only 4-bit warns, in both languages", () => {
  assert.equal(kvWarning("q8_0"), undefined);
  assert.equal(kvWarning(undefined), undefined);
  const w = kvWarning("q4_0")!;
  assert.ok(w.he.length > 10 && /quality/.test(w.en));
});

test("parseSpecSupport reads the flags from --help, and an empty help supports nothing", () => {
  assert.deepEqual(parseSpecSupport(HELP), OK);
  assert.deepEqual(parseSpecSupport("  --spec-type [none|ngram-simple]\n"), { specType: true, mtp: false });
  assert.deepEqual(parseSpecSupport(""), { specType: false, mtp: false });
});

test("draftPreset: only with support, an MTP head and an offered number", () => {
  assert.equal(draftPreset({ specType: false, mtp: false }, true, 2).extra, undefined);
  assert.equal(draftPreset(OK, false, 2).extra, undefined);
  assert.equal(draftPreset(OK, true, 9).extra, undefined);
  assert.deepEqual(draftPreset(OK, true, 3).extra, ["--spec-type", "draft-mtp", "--spec-draft-n-max", "3"]);
});

test("withoutSpec and mtpChoiceOf read and clear the speculative-decoding arguments", () => {
  const x = ["--temp", "0.7", "--spec-type", "draft-mtp", "--spec-draft-n-max", "4", "--mlock"];
  assert.deepEqual(withoutSpec(x), ["--temp", "0.7", "--mlock"]);
  assert.equal(mtpChoiceOf(x), 4);
  assert.equal(mtpChoiceOf(["--spec-type", "ngram-simple"]), undefined);
  assert.equal(mtpChoiceOf([]), undefined);
});

test("applyKvDraftPreset: q8 for a long context, the user's own type kept, MTP replaced not doubled, nothing without support", () => {
  const a = applyKvDraftPreset({ ctx: 32768, cpuMoe: 20 }, { support: OK, mtpHead: true, mtp: 3 });
  assert.equal(a.settings.kv, "q8_0");
  assert.equal(a.settings.cpuMoe, 20);
  assert.deepEqual(a.settings.extra, ["--spec-type", "draft-mtp", "--spec-draft-n-max", "3"]);
  const again = applyKvDraftPreset(a.settings, { support: OK, mtpHead: true, mtp: 4 });
  assert.deepEqual(again.settings.extra, ["--spec-type", "draft-mtp", "--spec-draft-n-max", "4"]);
  const mine = applyKvDraftPreset({ ctx: 32768, kv: "q4_0" }, { support: OK, mtpHead: true });
  assert.equal(mine.settings.kv, "q4_0");
  assert.equal(mine.notes.length, 1);
  const none = applyKvDraftPreset({ ctx: 4096 }, { support: { specType: false, mtp: false }, mtpHead: true, mtp: 2 });
  assert.equal(none.settings.kv, undefined);
  assert.equal(none.settings.extra, undefined);
  assert.equal(none.notes.length, 2);
});
