import assert from "node:assert/strict";
import { test } from "node:test";
import { framePair, onFrameSend, setFramePair, setPendingFrame, takeFrameLine, type FrameSend } from "./scene-frame";

test("framePair and setFramePair: default to off and toggle each chat independently", (t) => {
  const conv = "pair-toggle";
  t.after(() => setFramePair(conv, false));
  assert.equal(framePair(conv), false);
  assert.equal(framePair(""), false);

  setFramePair(conv, true);
  setFramePair(conv, true);
  assert.equal(framePair(conv), true);
  assert.equal(framePair("pair-toggle-other"), false);
  assert.equal(framePair(""), false);

  setFramePair(conv, false);
  setFramePair(conv, false);
  assert.equal(framePair(conv), false);
});

test("setPendingFrame and takeFrameLine: a missing or cleared frame needs no upload or notification", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => Response.json({ path: "unexpected.jpg" }));
  const events: FrameSend[] = [];
  t.after(onFrameSend((event) => events.push(event)));

  assert.equal(await takeFrameLine(""), "");
  setPendingFrame("cleared-frame", new Blob(["frame"], { type: "image/jpeg" }));
  setPendingFrame("cleared-frame");
  assert.equal(await takeFrameLine("cleared-frame"), "");
  assert.equal(fetchMock.mock.callCount(), 0);
  assert.deepEqual(events, []);
});

test("takeFrameLine: uploads only the newest frame once and supports unsubscribing", async (t) => {
  const uploads: (RequestInit["body"] | undefined)[] = [];
  t.mock.method(globalThis, "fetch", (_input: RequestInfo | URL, init?: RequestInit) => {
    uploads.push(init?.body);
    return Response.json({ path: "frame.jpg" });
  });
  const events: FrameSend[] = [];
  const listener = (event: FrameSend) => events.push(event);
  const unsubscribe = onFrameSend(listener);
  t.after(unsubscribe);
  t.after(onFrameSend(listener));

  const conv = "newest-frame";
  const newest = new Blob([], { type: "image/jpeg" });
  setPendingFrame(conv, new Blob(["older"], { type: "image/jpeg" }));
  setPendingFrame(conv, newest);
  assert.equal(await takeFrameLine("newest-frame-other"), "");
  assert.equal(await takeFrameLine(conv), "\n[attached: frame.jpg]");
  assert.equal(await takeFrameLine(conv), "");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0], newest);
  assert.deepEqual(events, [{ conv, images: 1 }]);

  unsubscribe();
  unsubscribe();
  setPendingFrame(conv, newest);
  assert.equal(await takeFrameLine(conv), "\n[attached: frame.jpg]");
  assert.deepEqual(events, [{ conv, images: 1 }]);
});

test("takeFrameLine: sends at most two frames, oldest first, and drops the before-frame when pairing is disabled", async (t) => {
  const uploads: string[] = [];
  t.mock.method(globalThis, "fetch", async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body;
    const frame = body instanceof Blob ? await body.text() : "missing";
    uploads.push(frame);
    return Response.json({ path: `${frame}.jpg` });
  });
  const events: FrameSend[] = [];
  t.after(onFrameSend((event) => events.push(event)));
  const conv = "paired-frame";
  t.after(() => setFramePair(conv, false));
  setFramePair(conv, true);

  setPendingFrame(conv, new Blob(["first"], { type: "image/jpeg" }));
  assert.equal(await takeFrameLine(conv), "\n[attached: first.jpg]");
  setPendingFrame(conv, new Blob(["second"], { type: "image/jpeg" }));
  assert.equal(await takeFrameLine(conv), "\n[attached: first.jpg]\n[attached: second.jpg]");
  setPendingFrame(conv, new Blob(["third"], { type: "image/jpeg" }));
  assert.equal(await takeFrameLine(conv), "\n[attached: second.jpg]\n[attached: third.jpg]");

  setFramePair(conv, false);
  setFramePair(conv, true);
  setPendingFrame(conv, new Blob(["fourth"], { type: "image/jpeg" }));
  assert.equal(await takeFrameLine(conv), "\n[attached: fourth.jpg]");
  assert.deepEqual(uploads, ["first", "first", "second", "second", "third", "fourth"]);
  assert.deepEqual(events, [{ conv, images: 1 }, { conv, images: 2 }, { conv, images: 2 }, { conv, images: 1 }]);
});

test("takeFrameLine: a failed upload consumes the frame without notifying listeners", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", () => Response.json({}, { status: 500 }));
  const events: FrameSend[] = [];
  t.after(onFrameSend((event) => events.push(event)));

  const conv = "";
  setPendingFrame(conv, new Blob(["frame"], { type: "image/jpeg" }));
  assert.equal(await takeFrameLine(conv), "");
  assert.equal(await takeFrameLine(conv), "");
  assert.equal(fetchMock.mock.callCount(), 1);
  assert.deepEqual(events, []);
});
