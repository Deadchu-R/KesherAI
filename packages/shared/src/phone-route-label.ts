/**
 * The readable label of a phone question's route (r-20261220-19). The server appends the router's reason to the
 * "answered by" model, e.g. `id (GPU model was already loaded)`; the interface shows it in the user's language with
 * these words, never the raw English reason. Pure; both languages live here so the phone, the computer and the chat
 * card say the same.
 */

/** Reason part (English, as `routePhoneQuestion` writes it) and its words in both languages. */
const PARTS: ReadonlyArray<{ re: RegExp; he: string; en: string }> = [
  { re: /^a game runs, no local model$/, he: "משחק רץ, בלי מודל מקומי", en: "a game is running, no local model" },
  { re: /^CPU model is loaded$/, he: "מודל המעבד כבר טעון", en: "the CPU model is loaded" },
  { re: /^GPU model was already loaded$/, he: "מודל כרטיס המסך כבר היה טעון", en: "the GPU model was already loaded" },
  { re: /^CPU model, allowed to load now$/, he: "מודל המעבד, מותר לטעון עכשיו", en: "the CPU model, allowed to load now" },
  { re: /^no local model ready \(by day nothing is loaded for a phone question\)$/, he: "אין מודל מקומי מוכן (ביום לא טוענים מודל בשביל שאלה מהטלפון)", en: "no local model is ready (by day nothing is loaded for a phone question)" },
  { re: /^no local model set up$/, he: "לא הוגדר מודל מקומי", en: "no local model is set up" },
  { re: /^no provider with quota left$/, he: "אין ספק עם מכסה פנויה", en: "no provider has quota left" },
  { re: /^provider$/, he: "ספק ענן", en: "a cloud provider" },
];

/** `quota out: a, b` → the provider names. */
const QUOTA_OUT = /^quota out: (.+)$/;

/**
 * One route reason in words.
 *
 * @param reason - The router's reason (English, parts joined by "; ").
 * @param lang - `"he"` or `"en"`.
 * @returns The reason in that language; a part this does not know stays as it is.
 */
export function phoneRouteLabel(reason: string, lang: "he" | "en"): string {
  return reason
    .split("; ")
    .map((p) => {
      const q = QUOTA_OUT.exec(p);
      if (q) return lang === "he" ? `המכסה נגמרה אצל ${q[1]}` : `quota is out at ${q[1]}`;
      const hit = PARTS.find((x) => x.re.test(p));
      return hit ? hit[lang] : p;
    })
    .join("; ");
}

/**
 * The "answered by" text of a quick answer: the model, and the route's reason in words when the server added one.
 *
 * @param model - `id` or `id (reason)` as the server returns it.
 * @param lang - `"he"` or `"en"`.
 * @returns The model id (left to right), then the reason in that language in brackets.
 */
export function answeredByLabel(model: string, lang: "he" | "en"): string {
  const m = /^(.*?) \((.+)\)$/.exec(model);
  return m ? `${m[1]} (${phoneRouteLabel(m[2]!, lang)})` : model;
}
