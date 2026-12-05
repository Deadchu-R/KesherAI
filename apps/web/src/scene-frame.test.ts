import { test } from "node:test";
import assert from "node:assert/strict";
import { onFrameSend, setFramePair, setPendingFrame, takeFrameLine, type FrameSend } from "./scene-frame";

/** A stand-in for the real upload: records what was sent and gives each frame its own path. */
function recorder() {
  const sent: string[] = [];
  const upload = async (_conv: string, name: string) => {
    sent.push(name);
    return `path/${name}`;
  };
  return { sent, upload };
}

/** One step of the live view: a new frame arrives, then the chat sends its message. */
async function step(conv: string, upload: (c: string, n: string, b: Blob) => Promise<string>): Promise<string> {
  setPendingFrame(conv, new Blob([new Uint8Array([1])], { type: "image/jpeg" }));
  return takeFrameLine(conv, upload);
}

test("budget: by default only the after-frame of a step goes to the model", async () => {
  const conv = "chat-default";
  const { sent, upload } = recorder();
  // Two steps in a row: one image each, and no before-frame is ever kept or sent.
  assert.match(await step(conv, upload), /scene-view\.jpg\]/);
  assert.match(await step(conv, upload), /scene-view\.jpg\]/);
  assert.deepEqual(sent, ["scene-view.jpg", "scene-view.jpg"]);
  setFramePair(conv, false);
});

test("budget: with the pair switch on, the second step sends before + after", async () => {
  const conv = "chat-pair";
  setFramePair(conv, true);
  const { sent, upload } = recorder();
  const seen: FrameSend[] = [];
  const off = onFrameSend((s) => seen.push(s));
  // The first step has no before-frame yet: one image.
  await step(conv, upload);
  // The second: the previous frame goes first (before), then the new one.
  await step(conv, upload);
  off();
  assert.deepEqual(sent, ["scene-view.jpg", "scene-view-before.jpg", "scene-view.jpg"]);
  // The per-step log reports what each send actually carried.
  assert.deepEqual(seen.map((s) => s.images), [1, 2]);
  setFramePair(conv, false);
});

test("budget: no pending frame means no line and no send", async () => {
  const conv = "chat-empty";
  const { sent, upload } = recorder();
  assert.equal(await takeFrameLine(conv, upload), "");
  assert.deepEqual(sent, []);
});
