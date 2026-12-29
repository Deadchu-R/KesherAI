import { test } from "node:test";
import assert from "node:assert/strict";
import { isOutOfMemory, offerShown } from "./reroute-offer.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const ev = (e: object, seq: number) => ({ seq, at: "t", ...e });

const cases: unknown[] = [];
const push = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out });

for (const message of [
  "CUDA error: out of memory",
  "OOM",
  "oom",
  "cudaMalloc failed",
  "failed to allocate 4096 bytes",
  "insufficient memory",
  "not enough memory",
  "alloc failed",
  "Alloc Failed",
  "context length exceeded",
  "timeout",
  "",
]) {
  push("isOutOfMemory", message, isOutOfMemory(message));
}

const evs = [ev({ type: "user", text: "a" }, 1), ev({ type: "reroute_offer" }, 2)];
push("offerShown", evs, offerShown(evs));
push("offerShown", [...evs, ev({ type: "user", text: "b" }, 3)], offerShown([...evs, ev({ type: "user", text: "b" }, 3)]));
push("offerShown", [], offerShown([]));
push("offerShown", [ev({ type: "user", text: "a", steered: true }, 1), ev({ type: "reroute_offer" }, 2)], offerShown([ev({ type: "user", text: "a", steered: true }, 1), ev({ type: "reroute_offer" }, 2)]));

if (process.env.KESHER_GOLDEN_WRITE) {
  writeGolden("reroute_offer", cases);
} else {
  test("reroute_offer golden", () => {
    assert.deepEqual(readGolden("reroute_offer"), cases);
  });
}
