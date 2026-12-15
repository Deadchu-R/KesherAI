import { APP_PAGES, SETTINGS_SECTIONS, parsePageRef } from "../src/page-surface";

export const widths = [390, 1280];
export const fixtures = [
  "מילהארוכה".repeat(40),
  "https://example.invalid/" + "path".repeat(100),
  "A179BD".repeat(64),
  "בדיקה English 123 עברית ".repeat(16),
];

/** Expand literal App routes and all registered chat pages into standalone and panel visits. */
export function visits(source: string) {
  const routes = new Set([
    "#/", "#/c/overflow", "#/study", "#/canvas/overflow",
    ...Object.keys(APP_PAGES).map(name => "#/" + name),
    ...SETTINGS_SECTIONS.map(name => "#/settings/" + name),
  ]);
  for (const match of source.matchAll(/hash\s*===\s*"(#\/[\w/-]+)"/g)) routes.add(match[1]!);
  return [...routes].flatMap(hash => parsePageRef(hash)
    ? [{ hash, embed: false }, { hash, embed: true }]
    : [{ hash, embed: false }]);
}

/** Classify horizontal measurements, tolerating one pixel of layout rounding. */
export function violations(box: {
  scroll: number; client: number; scrolling: boolean; truncated: boolean;
  left: number; right: number; parentLeft: number; parentRight: number; parentScrolls: boolean;
}) {
  const reasons = [];
  if (box.client && box.scroll > box.client + 1 && !box.scrolling && !box.truncated) reasons.push("text");
  if (!box.parentScrolls && (box.left < box.parentLeft - 1 || box.right > box.parentRight + 1)) reasons.push("parent");
  return reasons;
}
