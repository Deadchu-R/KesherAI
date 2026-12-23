import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SERVER_LINK_TEXT } from "./server-link.js";

test("the design board of the connect-link card shows the card's current words in both languages", async () => {
  const file = new URL("../../../tools/design/scenarios/server-link.json", import.meta.url);
  const { boards } = JSON.parse(await readFile(file, "utf8")) as { boards: { mocks: { body: string }[] }[] };
  for (const [i, lang] of (["he", "en"] as const).entries()) {
    const html = boards[i]!.mocks[0]!.body;
    for (const key of ["title", "cancel", "connect"] as const) assert.ok(html.includes(SERVER_LINK_TEXT[key][lang]), `${lang} ${key}`);
    for (const part of SERVER_LINK_TEXT.body[lang].split("{host}")) assert.ok(html.includes(part), `${lang} body`);
  }
});
