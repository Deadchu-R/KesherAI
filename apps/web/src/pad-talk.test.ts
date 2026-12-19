import { test } from "node:test";
import assert from "node:assert/strict";
import { SHOULDER_IDLE, chatMic, setTalking, shoulderStep, type ShoulderState } from "./pad-talk.js";

/** Runs frames of [lb, rb] and collects what each asked for. */
function run(frames: Array<[boolean, boolean]>): string[] {
  let s: ShoulderState = SHOULDER_IDLE;
  const out: string[] = [];
  for (const [lb, rb] of frames) {
    const r = shoulderStep(s, lb, rb);
    s = r.state;
    if (r.fire) out.push(r.fire);
    if (r.talk) out.push(r.talk);
  }
  return out;
}

test("LB or RB alone acts when let go", () => {
  assert.deepEqual(run([[true, false], [true, false], [false, false]]), ["LB"]);
  assert.deepEqual(run([[false, true], [false, false]]), ["RB"]);
});

test("holding both talks, letting both go finishes, with no page turn", () => {
  assert.deepEqual(run([[true, false], [true, true], [true, true], [false, true], [false, false]]), ["start", "stop"]);
  assert.deepEqual(run([[true, true], [false, false], [true, false], [false, false]]), ["start", "stop", "LB"]);
});

test("chatMic prefers the page's chat, then the Game Helper's", () => {
  const page = { id: "page" } as unknown as HTMLElement;
  const game = { id: "game" } as unknown as HTMLElement;
  const doc = (found: Record<string, HTMLElement>) => ({ querySelector: (q: string) => found[q] ?? null }) as unknown as Document;
  assert.equal(chatMic(doc({ "main .box-bar .chip.mic": page, ".game-chat .box-bar .chip.mic": game })), page);
  assert.equal(chatMic(doc({ ".game-chat .box-bar .chip.mic": game })), game);
  assert.equal(chatMic(doc({})), null);
});

test("setTalking presses the microphone only when its state must change", () => {
  let clicks = 0;
  const mic = (pressed: boolean) => ({ click: () => void clicks++, getAttribute: () => String(pressed) });
  assert.equal(setTalking(mic(false), "start"), true);
  assert.equal(setTalking(mic(true), "start"), false);
  assert.equal(setTalking(mic(true), "stop"), true);
  assert.equal(setTalking(mic(false), "stop"), false);
  assert.equal(setTalking(null, "start"), false);
  assert.equal(clicks, 2);
});
