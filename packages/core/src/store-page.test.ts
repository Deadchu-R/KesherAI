import { test } from "node:test";
import assert from "node:assert/strict";
import { ITCH_MAX_TAGS, packageStorePage, STEAM_SHORT_MAX, type StorePageInput } from "./store-page.js";

const base: StorePageInput = {
  title: "Night Lanterns",
  tagline: { he: "הדליקו את העיר לפני הזריחה.", en: "Light the city before dawn." },
  description: { he: "פסקה ראשונה.\n\nפסקה שנייה.", en: "First paragraph.\n\nSecond paragraph." },
  features: { he: ["מצב שיתופי"], en: ["Co-op mode", "  "] },
  tags: ["Puzzle", "Cozy", "Puzzle"],
  screenshots: ["1.png", "2.png", "3.png", "4.png", "5.png"],
};

test("a full input gives Steam and itch.io copy in both languages, no issues", () => {
  const pkg = packageStorePage(base);
  assert.deepEqual(pkg.issues, []);
  assert.deepEqual(
    pkg.copies.map((c) => `${c.store}/${c.lang}`),
    ["steam/he", "itch/he", "steam/en", "itch/en"],
  );
  const steamEn = pkg.copies.find((c) => c.store === "steam" && c.lang === "en")!;
  assert.equal(steamEn.long, "First paragraph.\n\nSecond paragraph.\n\n[h2]Features[/h2]\n\n[list]\n[*] Co-op mode\n[/list]");
  assert.deepEqual(steamEn.tags, ["Puzzle", "Cozy"]);
  const itchHe = pkg.copies.find((c) => c.store === "itch" && c.lang === "he")!;
  assert.equal(itchHe.long, "# Night Lanterns\n\nפסקה ראשונה.\n\nפסקה שנייה.\n\n## תכונות\n\n- מצב שיתופי");
});

test("too long, too few and missing parts are reported in Hebrew and English", () => {
  const pkg = packageStorePage({
    ...base,
    title: " ",
    tagline: { he: "", en: "x".repeat(STEAM_SHORT_MAX + 1) },
    screenshots: ["1.png"],
    tags: Array.from({ length: ITCH_MAX_TAGS + 2 }, (_, i) => `t${i}`),
  });
  const en = pkg.issues.map((i) => `${i.store}:${i.message.en}`);
  assert.ok(en.includes("steam:The game has no title."));
  assert.ok(en.includes("steam:Steam needs at least 5 screenshots (there are 1)."));
  assert.ok(en.includes("itch:itch.io takes up to 10 tags; the first ones were kept."));
  assert.ok(en.includes("steam:The Hebrew description is missing."));
  assert.ok(en.includes(`steam:The English short description is over 300 characters (301).`));
  assert.ok(en.includes("itch:itch.io shows only 140 characters of the English tagline."));
  assert.ok(pkg.issues.every((i) => i.message.he.length > 0));
  assert.equal(pkg.copies.find((c) => c.store === "itch")!.tags.length, ITCH_MAX_TAGS);
});
