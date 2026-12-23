/**
 * The hub page's "a required setting is missing" screen: which one, and where the owner adds it. Shown instead of a
 * sign-in that would fail. It only reads the yes/no flags of `/api/config` and asks for no value.
 */
import { missingHubSettings, type HubSetup } from "../../../packages/shared/src/hub-setup.js";
import { h, L } from "./dom.js";

/** What each setting is, in the reader's words, and the path to it in the other console (kept left to right). */
const WHAT: Record<string, { he: string; en: string; path?: string }> = {
  GOOGLE_CLIENT_ID: { he: "מזהה הלקוח להתחברות עם Google. הוא מסתיים ב-.apps.googleusercontent.com. יוצרים אותו ב-Google Cloud:", en: "The client ID for Google sign-in. It ends in .apps.googleusercontent.com. Create it in Google Cloud:", path: "APIs & Services › Credentials › OAuth client ID › Web application" },
  ALLOWED_EMAIL: { he: "כתובת חשבון Google היחיד שיוכל להיכנס.", en: "The address of the one Google account that may sign in." },
};

/**
 * The card for a hub with a required setting missing.
 *
 * @param setup - The flags from `/api/config`.
 * @param origin - This hub's address (the Google console needs it as an allowed origin).
 * @returns The card, or null when nothing is missing.
 */
export function setupMissingCard(setup: HubSetup | undefined, origin: string): HTMLElement | null {
  const missing = setup ? missingHubSettings(setup) : [];
  if (!missing.length) return null;
  return h(
    "div",
    { class: "card pad stack start setup-missing", role: "alert" },
    h("b", null, L("המרכז עוד לא מוכן: חסרה הגדרה", "This hub is not ready yet: a setting is missing")),
    ...missing.map((name) => {
      const w = WHAT[name]!;
      return h("div", { class: "stack start" }, h("code", { dir: "ltr" }, name), h("span", { class: "mut sm" }, L(w.he, w.en)), w.path ? h("code", { class: "sm", dir: "ltr" }, w.path) : null);
    }),
    h("span", { class: "sm" }, L("איפה מוסיפים את הערך: בלוח הבקרה של Cloudflare, ב-Worker שלכם, סוג Secret. מקלידים אותו שם, לא כאן ולא ב-KesherAI.", "Where to add the value: in the Cloudflare dashboard, on your Worker, type Secret. Type it there, not here and not in KesherAI.")),
    h("code", { class: "sm", dir: "ltr" }, "Workers & Pages › your Worker › Settings › Variables and Secrets › Add"),
    missing.includes("GOOGLE_CLIENT_ID") ? h("span", { class: "mut sm" }, L("ב-Google הוסיפו גם את הכתובת הזו תחת Authorised JavaScript origins:", "In Google, also add this address under Authorised JavaScript origins:"), h("br", null), h("code", { dir: "ltr" }, origin)) : null,
    h("a", { class: "btn", href: "https://dash.cloudflare.com/", target: "_blank", rel: "noopener noreferrer" }, L("פתח את Cloudflare ↗", "Open Cloudflare ↗")),
    h("button", { type: "button", class: "btn pri", onclick: () => location.reload() }, L("הוספתי, בדוק שוב", "I added it, check again")),
  );
}
