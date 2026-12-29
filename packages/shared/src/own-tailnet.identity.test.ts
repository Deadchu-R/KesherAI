import { test } from "node:test";
import assert from "node:assert/strict";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { parseTailnet } from "./own-tailnet.js";

const INPUTS = [
  "", "   ", " ", "tail1234", "Tail1234.ts.net", " tail1234.ts.net. ", "my-pc.tail1234.ts.net", "https://my-pc.tail1234.ts.net:7420/x", "cat-crocodile",
  "-tail", "tail-", "tail_1", "two words", "evil.com", "tail1234.ts.net.evil.com", "a".repeat(63), "a".repeat(64), "http://", "ftp://x y", "x".repeat(400), "x".repeat(301),
  "tail1234..", ".ts.net", "a..ts.net", "..a.ts.net", "1234", "0x1f", "http://1234", "http://0x1f", "http://10.0.0.1", "http://a.1", "http://pc.tail1234.ts.net.",
  "http://user:pw@tail1234.ts.net", "http://tail1234.ts.net?q=a@b", "http://tail1234.ts.net#x", "http:\\\\tail1234", "http://tail1234.ts.net\\x", "http://tail1234:65535", "http://tail1234:65536", "http://tail1234:abc",
  "http://[::1]", "http://tail 1234", "foo://tail1234", "foo://1234", "file://tail1234/x", "file://tail1234:1", "1http://tail1234", "tail1234.ts.net/x", "tail1234:7420", "http://ta\til1234",
  "שלום", "tail1234.TS.NET", "\u212Aite",
];

test("parseTailnet: the cases the Rust port is compared with", () => {
  const cases = INPUTS.map((input) => ({ input, out: parseTailnet(input) }));
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("own_network", cases);
  assert.deepEqual(readGolden("own_network").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
