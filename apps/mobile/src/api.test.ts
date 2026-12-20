import assert from "node:assert/strict";
import { test } from "node:test";
import { samplesToWav } from "./dictate.js";
import { chatDiffs, type ChatEvent } from "./api.js";

test("samplesToWav produces a 16 kHz mono WAV header", () => {
  const wav = samplesToWav(new Int16Array(16000));
  const v = new DataView(wav);
  assert.equal(v.getUint16(22, true), 1, "mono");
  assert.equal(v.getUint32(24, true), 16000, "rate");
  assert.equal(v.getUint32(40, true), 32000, "data bytes");
});

test("chatDiffs keeps only tool_result events with a diff, newest first", () => {
  const events: ChatEvent[] = [
    { type: "assistant", seq: 1, text: "hi" },
    { type: "tool_result", seq: 2, name: "a.ts", diff: "-x\n+y" },
    { type: "tool_result", seq: 3, name: "a.ts" },
    { type: "tool_result", seq: 4, name: "b.ts", diff: "+z" },
  ];
  const diffs = chatDiffs(events);
  assert.deepEqual(diffs.map((d) => d.seq), [4, 2]);
});
