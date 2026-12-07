import { test } from "node:test";
import assert from "node:assert/strict";
import { gbText, kindText, profileLine, showBadge, targetSentence, targetShort, type TargetView } from "./device-target-view.js";

const he = (h: string) => h;
const en = (_h: string, e: string) => e;
const laptop = { ramMb: 16384, vramMb: 4096, battery: true, power: "battery" as const };
const peer: TargetView = { target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC", here: laptop, me: "Laptop" };

test("sizes and the profile line", () => {
  assert.equal(gbText(24576), "24 GB");
  assert.equal(gbText(7680), "7.5 GB");
  assert.equal(gbText(undefined), "—");
  assert.equal(profileLine(laptop, en), "RAM 16 GB · GPU memory 4 GB · Laptop on battery");
  assert.equal(profileLine({ ramMb: 65536, vramMb: 24576 }, he), "RAM 64 GB · זיכרון גרפי 24 GB");
  assert.equal(kindText("3d", en), "3D");
});

test("where heavy work goes, in both languages", () => {
  assert.equal(targetShort(peer, en), "Desk-PC");
  assert.match(targetSentence(peer, en), /goes to Desk-PC because this computer is on battery/);
  assert.match(targetSentence(peer, he), /עוברת ל-Desk-PC כי המחשב הזה על סוללה/);
  const none: TargetView = { ...peer, target: "none", reason: "low-vram" };
  delete none.name;
  assert.equal(targetShort(none, en), "No strong PC");
  assert.match(targetSentence(none, en), /too little GPU memory, and no strong computer is online/);
  assert.match(targetSentence({ ...peer, target: "here", reason: "fits" }, en), /Heavy work runs here \(Laptop\)/);
});

test("the badge shows only when heavy work leaves this computer", () => {
  assert.equal(showBadge(null), false);
  assert.equal(showBadge(peer), true);
  assert.equal(showBadge({ ...peer, target: "none" }), true);
  assert.equal(showBadge({ ...peer, target: "here", reason: "fits" }), false);
});
