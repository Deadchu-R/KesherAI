/**
 * Golden lines for kesherd's chat files (store/chats.rs): the text the app's `encodeJson` writes for made-up chats and
 * whether it gzips it. A long filler is written as `<fill>` to keep the fixture small.
 */
import { gunzipSync } from "node:zlib";
import { encodeJson } from "../../../packages/core/src/library.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = async (id: string, extra: Record<string, unknown>, fill = "", count = 0) => {
  const long = fill.repeat(count);
  const chat = { id, title: "שלום \"עולם\" 😀", updatedAt: "2026-04-05T06:07:08.000Z", ...extra, ...(count ? { long } : {}) };
  const out = await encodeJson(chat);
  const gzip = typeof out !== "string";
  const text = gzip ? gunzipSync(out).toString("utf8") : out;
  cases.push({ id, fill, count, gzip, text: count ? text.replace(JSON.stringify(long).slice(1, -1), "<fill>") : text });
};

await add("small", { messages: [{ role: "user", content: "a\tb\n\u0001\u2028\\" }], n: [0, -1.5, 1e21, 1e-7, 0.1], none: null, yes: true, empty: {} });
// Above the limit in bytes but not in UTF-16 units: stays plain.
await add("hebrew", {}, "ש", 40_000);
await add("emoji", { incognito: true }, "😀", 33_000);
await add("big_1", { events: [] }, "line of a long chat\n", 4_000);
writeGolden("chats", cases);
