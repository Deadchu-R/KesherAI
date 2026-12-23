/**
 * The "Build your own hub" wizard (Settings › Kesher Cloud): the steps of apps/hub/README.md, each with its link, its
 * words and what a check of the new hub says about it. KesherAI asks for no key: secrets are typed by the owner in
 * Cloudflare's own dashboard.
 */
import type { HubSetup } from "@kesher/shared";

/** `GET /api/hub/check` (packages/core/src/hub-check.ts). */
export interface HubCheckAnswer {
  url: string;
  state: "ok" | "old" | "off" | "not-a-hub" | "unreachable" | "bad-url";
  setup?: HubSetup;
}

/** The steps, in order. */
export type HubStepId = "fork" | "deploy" | "google" | "email" | "pair";

/** `done` / `todo`: what the check found; `unknown`: not checked yet; `manual`: nothing can check it. */
export type HubStepState = "done" | "todo" | "unknown" | "manual";

/** A step's words and link. */
export interface HubStep {
  id: HubStepId;
  title: [he: string, en: string];
  text: [he: string, en: string];
  /** A line kept left to right (a path in another console, a setting's name). */
  code?: string;
  link: { href: string; label: [he: string, en: string] };
}

/** The wizard's steps. The last one's link is the hub page's Pair tab, so it is filled in from the address. */
export const HUB_STEPS: readonly HubStep[] = [
  {
    id: "fork",
    title: ["עותק משלכם של הקוד", "Your own copy of the code"],
    text: ["ב-GitHub: צרו Fork של KesherAI. כפתור 'פרוס ל-Cloudflare' לא עובד כאן, כי המרכז משתמש בקוד משותף.", "On GitHub: fork KesherAI. A 'Deploy to Cloudflare' button does not work here, because the hub uses shared code."],
    link: { href: "https://github.com/Deadchu-R/KesherAI/fork", label: ["פתח את GitHub ↗", "Open GitHub ↗"] },
  },
  {
    id: "deploy",
    title: ["העלאה ל-Cloudflare", "Deploy to Cloudflare"],
    text: ["Create ‹ Import a repository ‹ ה-Fork שלכם. תיקיית השורש היא apps/hub, פקודת הבנייה ריקה. אחר כך הדביקו כאן למעלה את כתובת המרכז ולחצו בדוק.", "Create › Import a repository › your fork. The root directory is apps/hub, the build command is empty. Then paste the hub's address above and press Check."],
    code: "Root directory: apps/hub",
    link: { href: "https://dash.cloudflare.com/?to=/:account/workers-and-pages/create", label: ["פתח את Cloudflare ↗", "Open Cloudflare ↗"] },
  },
  {
    id: "google",
    title: ["התחברות עם Google", "Google sign-in"],
    text: ["צרו OAuth client ID מסוג Web application, עם כתובת המרכז תחת Authorised JavaScript origins. את המזהה הקלידו ב-Cloudflare כסוד בשם הזה:", "Create an OAuth client ID of type Web application, with the hub's address under Authorised JavaScript origins. Type the ID in Cloudflare as a secret with this name:"],
    code: "GOOGLE_CLIENT_ID",
    link: { href: "https://console.cloud.google.com/apis/credentials", label: ["פתח את Google Cloud ↗", "Open Google Cloud ↗"] },
  },
  {
    id: "email",
    title: ["מי רשאי להיכנס", "Who may sign in"],
    text: ["ב-Cloudflare, ב-Worker שלכם: Settings ‹ Variables and Secrets ‹ Add, סוג Secret, עם כתובת חשבון Google שלכם. מקלידים שם בלבד: KesherAI לא מבקש ולא שומר מפתחות.", "In Cloudflare, on your Worker: Settings › Variables and Secrets › Add, type Secret, with your Google account's address. Type it there only: KesherAI never asks for or keeps a key."],
    code: "ALLOWED_EMAIL",
    link: { href: "https://dash.cloudflare.com/?to=/:account/workers-and-pages", label: ["פתח את Cloudflare ↗", "Open Cloudflare ↗"] },
  },
  {
    id: "pair",
    title: ["חיבור המחשב", "Pair this computer"],
    text: ["שמרו את הכתובת, לחצו 'חבר למרכז שלי' ואשרו בדף המרכז את הקוד, אחרי שהשוויתם את 6 הספרות.", "Save the address, press 'Connect to my hub' and approve the code on the hub page, after comparing the 6 digits."],
    link: { href: "", label: ["פתח את לשונית החיבור ↗", "Open the Pair tab ↗"] },
  },
];

/**
 * What is known about a step.
 *
 * @param id - The step.
 * @param check - The last check's answer, if any.
 * @param paired - Whether this computer is paired with the checked address.
 * @returns Its state.
 */
export function hubStepState(id: HubStepId, check: HubCheckAnswer | undefined, paired: boolean): HubStepState {
  if (id === "fork") return "manual";
  if (id === "pair") return paired ? "done" : check ? "todo" : "unknown";
  if (!check) return "unknown";
  if (id === "deploy") return check.state === "ok" || check.state === "old" ? "done" : "todo";
  // An older hub (or one that did not answer) says nothing about its settings.
  if (!check.setup) return "unknown";
  return (id === "google" ? check.setup.googleClientId : check.setup.allowedEmail) ? "done" : "todo";
}

/**
 * The line under the address after a check.
 *
 * @param check - The answer.
 * @returns Hebrew and English.
 */
export function hubCheckText(check: HubCheckAnswer): [he: string, en: string] {
  switch (check.state) {
    case "ok":
      return check.setup?.allowedEmail && check.setup.googleClientId
        ? ["המרכז עונה וכל הגדרות החובה קיימות.", "The hub answers and every required setting is there."]
        : ["המרכז עונה. חסרות בו הגדרות, ראו למטה.", "The hub answers. Some settings are missing, see below."];
    case "old":
      return ["המרכז עונה, אבל בגרסה ישנה שלא מדווחת על ההגדרות. עדכנו את ה-Fork ופרסו שוב.", "The hub answers, but an older one that does not report its settings. Update your fork and deploy again."];
    case "off":
      return ["המרכז כבוי (HUB_DISABLED).", "The hub is switched off (HUB_DISABLED)."];
    case "not-a-hub":
      return ["בכתובת הזו עונה משהו אחר, לא מרכז KesherAI.", "Something else answers at this address, not a KesherAI hub."];
    case "unreachable":
      return ["אין תשובה מהכתובת. בדקו שהפריסה הסתיימה ושהכתובת נכונה.", "No answer from this address. Check that the deploy finished and the address is right."];
    case "bad-url":
      return ["הכתובת צריכה להתחיל ב-https://", "The address must start with https://"];
  }
}
