/**
 * Why computer control cannot work on this computer, as `GET /api/computer/support` reports it (the probe is
 * packages/core/src/computer-probe.ts). Read by Settings and by the model's tools.
 */

/** A reason computer control is unavailable (or partly unavailable, on a Mac). */
export type ComputerProblem = "no-display" | "wayland" | "no-xdotool" | "no-screenshot-tool" | "mac-accessibility" | "mac-screen" | "unsupported-system";

/** What the probe found. */
export interface ComputerSupport {
  platform: "windows" | "macos" | "linux" | "other";
  /** Linux: the desktop session. */
  session?: "x11" | "wayland" | "none";
  /** No problem found. */
  ok: boolean;
  problems: ComputerProblem[];
  /** Linux: the D-Bus portals' versions and the accessibility bus (for the Wayland work later). */
  linux?: { remoteDesktopPortal?: number; screenCastPortal?: number; atspi: boolean };
}

/** Each problem in the user's words. Nothing is installed or changed for them. */
export const COMPUTER_PROBLEM_TEXT: Record<ComputerProblem, { he: string; en: string }> = {
  "no-display": { he: "אין כאן מסך גרפי (לא X11 ולא Wayland).", en: "There is no graphical desktop here (neither X11 nor Wayland)." },
  wayland: { he: "זו הפעלת Wayland, ושליטה במחשב עוד לא נתמכת בה. התחברו להפעלת X11 (\"Xorg\" במסך הכניסה).", en: "This is a Wayland session, and computer control does not support it yet. Sign in to an X11 session (\"Xorg\" on the sign-in screen)." },
  "no-xdotool": { he: "חסר xdotool. התקינו אותו ממנהל החבילות של ההפצה (KesherAI לא מתקין לבד).", en: "xdotool is missing. Install it with your distribution's package manager (KesherAI does not install it)." },
  "no-screenshot-tool": { he: "אין כלי לצילום מסך: צריך ImageMagick (הפקודה import) או scrot.", en: "No screenshot tool: ImageMagick (the import command) or scrot is needed." },
  "mac-accessibility": { he: "חסרה הרשאת נגישות: הגדרות המערכת ‹ פרטיות ואבטחה ‹ נגישות ‹ אשרו את KesherAI.", en: "Accessibility permission is missing: System Settings › Privacy & Security › Accessibility › allow KesherAI." },
  "mac-screen": { he: "חסרה הרשאת הקלטת מסך: הגדרות המערכת ‹ פרטיות ואבטחה ‹ הקלטת מסך ‹ אשרו את KesherAI.", en: "Screen Recording permission is missing: System Settings › Privacy & Security › Screen Recording › allow KesherAI." },
  "unsupported-system": { he: "שליטה במחשב לא נתמכת במערכת ההפעלה הזו.", en: "Computer control is not supported on this operating system." },
};
