import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPhoneLog } from "./phone-log.js";

test("phone log: personal data is taken out", () => {
  const out = cleanPhoneLog(
    "mail a.b@example.com\nGET http://192.168.1.5:7420/api/x?token=abc123 Bearer qwertyuiop\n" +
      "C:\\Users\\someone\\x /home/someone/y key=sk-abcdefghijklmnop call +972 50 123 4567\n" +
      "ZmFrZWJhc2U2NGZha2ViYXNlNjRmYWtlYmFzZTY0ZmFrZQ==\nNano: error 7 at 362 ms",
  );
  assert.doesNotMatch(out, /example\.com|abc123|qwertyuiop|someone|abcdefghijklmnop|123 4567|ZmFrZWJh/);
  assert.match(out, /<email>/);
  assert.match(out, /Nano: error 7 at 362 ms/);
});
