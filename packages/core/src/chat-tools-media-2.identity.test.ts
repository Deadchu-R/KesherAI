import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { pictureSize, pickMusicFlow } from "./chat-tools-media.js";

test("chat media part 2 matches the Rust fixture", async () => {
  const cases: Array<{ kind: string; input: unknown; result: unknown }> = [];
  const add = (kind: string, input: unknown, result: unknown) => cases.push({ kind, input, result: result ?? null });

  for (const bytes of [
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0xe0, 0, 0, 3, 0x56],
    [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 1, 0xe0, 2, 0x80, 3],
    [0xff, 0xd8, 0xff, 0xc4, 0, 2, 0, 0, 0, 0, 0, 0],
    [0x89, 0x50, 0x4e, 0x47], [1, 2, 3], [], "שלום", {},
  ]) add("pictureSize", bytes, pictureSize((Array.isArray(bytes) ? Uint8Array.from(bytes) : bytes) as Uint8Array));

  const ids = ["music-ace-step-15-xl", "music-ace-step-15", "music-ace-step"];
  for (let mask = 0; mask < 8; mask++) {
    const ready = ids.filter((_id, index) => mask & (1 << index));
    add("pickMusicFlow", ready, pickMusicFlow((id) => ready.includes(id)));
  }
  for (const ready of [[false, "שלום"], []]) {
    add("pickMusicFlow", ready, pickMusicFlow((id) => ready.includes(id)));
  }

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_media_2", cases);
  assert.equal(JSON.stringify(readGolden("chat_tools_media_2")), JSON.stringify(cases));
});
