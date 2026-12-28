import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fitBox, phoneEditBox, PHONE_EDIT } from "./edit-box";

test("the box takes the height of its wrapped text plus its border, and keeps its inner scroll", () => {
  const box = { style: { height: "" }, scrollHeight: 140, offsetHeight: 98, clientHeight: 96, scrollTop: 30 };
  fitBox(box as unknown as HTMLTextAreaElement);
  assert.equal(box.style.height, "142px");
  assert.equal(box.scrollTop, 30);
});

test("the computer is left alone", () => {
  const win = { matchMedia: () => ({ matches: false }) } as unknown as Window;
  assert.equal(phoneEditBox({} as HTMLTextAreaElement, win), undefined);
});

test("styles.css hides the composer on the same screens the box is handled on", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const at = css.indexOf(`@media ${PHONE_EDIT} {\n  .chat:has(.msg.user.editing`);
  assert.ok(at >= 0);
  assert.match(css.slice(at, at + 1200), /> \.composer \{ display: none; \}/);
});
