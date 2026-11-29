import assert from "node:assert/strict";
import { test } from "node:test";
import { fillCommandArgs, splitCommandArgs } from "./command-args.js";

test("$ARGUMENTS gets everything typed after the command", () => {
  assert.equal(fillCommandArgs("Review: $ARGUMENTS\nBe brief.", "src/a.ts and b.ts"), "Review: src/a.ts and b.ts\nBe brief.");
});

test("$1.. are the words, a quoted phrase is one word, a missing word is empty", () => {
  assert.deepEqual(splitCommandArgs(`one "two words" 'three'`), ["one", "two words", "three"]);
  assert.equal(fillCommandArgs("A=$1 B=$2 C=$3 D=$4", `one "two words" three`), "A=one B=two words C=three D=");
  assert.equal(fillCommandArgs("$10 and $1", "x"), "$10 and x");
});

test("a command without placeholders gets the arguments after it", () => {
  assert.equal(fillCommandArgs("Do the thing.", "now"), "Do the thing.\n\nARGUMENTS: now");
  assert.equal(fillCommandArgs("Do the thing.", ""), "Do the thing.");
});
