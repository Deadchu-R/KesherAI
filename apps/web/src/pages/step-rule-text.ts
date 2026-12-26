// Apart from StepTiers.tsx so the step-permissions chat surface, which does not show it, stays in its size budget.
import { getLocale, he$ } from "../i18n";

/**
 * The policy's reason in the owner's language (the rules KesherAI's policy names, in Hebrew).
 *
 * @param rule - The reason as the server names it.
 */
export function stepRuleText(rule: string): string {
  const he: Record<string, string> = {
    "on the command list": "ברשימת הפקודות",
    "not on the command list": "לא ברשימה המותרת",
    "edited by you": "נערך על ידך",
    "only KesherAI commits and pushes": "רק KesherAI מבצע קומיט ודוחף",
    "git history and branches are KesherAI's": "היסטוריה וענפים של git רק דרך KesherAI",
    "no installs": "בלי התקנות",
    "no network": "בלי רשת",
    "secret files": "קבצי סודות",
    "outside the worktree": "מחוץ לתיקיית העבודה",
    "reading inside the project": "קריאה בתוך הפרויקט",
    "inside the allowed paths": "בתוך הנתיבים המותרים",
    "outside the allowed paths": "מחוץ לנתיבים המותרים",
    "a forbidden path": "נתיב אסור",
    "an unknown kind of step": "סוג צעד לא מוכר",
    "not allowed in a task": "לא מותר במשימה",
    "your rule: always allow this kind": "הכלל שלך: מאושר תמיד לסוג הזה",
    "your rule: blocked this kind": "הכלל שלך: הסוג הזה חסום",
  };
  return getLocale() === "he" ? he$(he[rule] ?? rule) : rule;
}
