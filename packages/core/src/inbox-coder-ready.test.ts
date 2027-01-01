import { test } from "node:test";
import assert from "node:assert/strict";
import { keyRefusals } from "@kesher/providers";
import { opencodeCoder } from "./server/build-inbox.js";

test("OpenCode Go is not ready while its key is refused", () => {
  const coder = opencodeCoder({
    config: { providers: [{ id: "opencode-go", apiKey: "k" }] } as never,
    registry: { get: () => ({}), list: () => [] } as never,
    chats: () => {
      throw new Error("no chats");
    },
  });
  assert.equal(coder.ready(), true);
  keyRefusals.set("opencode-go", { at: 1, status: 401, message: "ended" });
  try {
    assert.equal(coder.ready(), false);
  } finally {
    keyRefusals.clear("opencode-go");
  }
});
