import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("the lead chat is the first entry of the menu, above New chat, in every menu", () => {
  const menu = src("./AppMenu.tsx");
  const main = menu.slice(menu.indexOf("main: ["));
  assert.ok(main.indexOf('key: "lead"') > 0 && main.indexOf('key: "lead"') < main.indexOf('key: "new-chat"'));
  assert.match(menu, /href: "#\/lead"/);
  assert.match(src("./Sidebar.tsx"), /e\.href === "#\/lead" && <LeadBadge/);
  assert.match(src("./MoreMenu.tsx"), /e\.href === "#\/lead" && <LeadBadge/);
  assert.match(src("./AppBar.tsx"), /<MoreItems app=\{app\}/);
});

test("the approval card answers through the inbox answer route with allow and deny", () => {
  const card = src("./pages/LeadLive.tsx");
  assert.match(card, /\/api\/inbox\/answer/);
  assert.match(card, /answer\("allow"\)/);
  assert.match(card, /answer\("deny"\)/);
});
