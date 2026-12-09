import type { CSSProperties } from "react";
/**
 * Colour coding of the tool categories on the All tools page (REDESIGN_PLAN: "colour-coded"). Each category gets one
 * hue, so a section is told apart by more than its icon. Pure, so it can be tested without a browser.
 */

/** Fixed hues (degrees on the colour wheel) of the known categories; keep them apart so neighbours differ. */
const HUES: Record<string, number> = {
  games: 275,
  art: 330,
  code: 205,
  study: 45,
  writing: 15,
  research: 170,
  everyday: 95,
  system: 225,
  more: 250,
  // Model kinds (Models page tabs); `code` and `more` above are shared.
  chat: 150,
  image: 330,
  video: 300,
  music: 20,
  speech: 60,
  storage: 180,
  // The menu's page groups (sidebar pins and the home tools): the same colours as the nearest tool category.
  create: 330,
  work: 45,
  assistant: 150,
  // The Knowledge page's groups (knowledge-groups.ts): folders, web pages, both.
  folders: 205,
  web: 170,
  mixed: 275,
  // The library store's categories (library-groups.ts; `web` above is shared).
  engine: 125,
  language: 85,
  ai: 255,
  // The plugin store's states (plugin-store-filter.ts; `installed` is the same green as `online`).
  installed: 140,
  update: 45,
  available: 205,
  // The Designs canvas's rows (shared design-categories.ts; `chat` above is shared): apart from each other.
  tools: 80,
  editors: 345,
  engines: 125,
  models: 195,
  devices: 240,
  autonomy: 30,
  settings: 355,
  design: 315,
  other: 270,
  // The Personas page's groups (editable-groups.ts; `chat` and `knowledge`-like blue are apart): agent, knowledge base.
  agent: 310,
  knowledge: 205,
  // The Prompts page's groups (editable-groups.ts): fields form, text after the command, fixed text.
  form: 285,
  input: 175,
  fixed: 35,
  // The computers menu's states (ComputersMenu): ready, asleep, not answering.
  online: 140,
  asleep: 45,
  offline: 0,
  // The Downloads page's states (download-filter.ts; `finished` is the green of `installed`, `failed` a red apart from `waiting`).
  running: 205,
  waiting: 45,
  finished: 140,
  failed: 5,
};

/**
 * The hue of a category. Known ids have a fixed hue; any other id (a plugin's category) gets a stable one from its
 * text, so it keeps the same colour on every device and in every session.
 *
 * @param id - The category id.
 * @returns A hue from 0 to 359.
 */
export function categoryHue(id: string): number {
  const fixed = HUES[id];
  if (fixed !== undefined) return fixed;
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return h;
}

/**
 * The CSS colour of a category. Lightness and saturation depend on the theme so the colour reads on a dark panel and
 * on a light one (text stays the theme's own colour; this one is only a stripe and a tint).
 *
 * @param id - The category id.
 * @param light - True on a light theme.
 * @returns An `hsl(...)` colour.
 */
export function categoryColor(id: string, light: boolean): string {
  return `hsl(${categoryHue(id)} ${light ? 55 : 70}% ${light ? 42 : 68}%)`;
}

/**
 * The inline style that hands a category's colour to the CSS (`var(--cat)`), so a page only sets one variable and the
 * stylesheet decides where the stripe and the tint go.
 *
 * @param id - The category id.
 * @param light - True on a light theme.
 * @returns A style object with the `--cat` custom property (typed as CSS properties so it can go on `style`).
 */
export function categoryStyle(id: string, light: boolean): CSSProperties {
  return { "--cat": categoryColor(id, light) } as CSSProperties;
}
