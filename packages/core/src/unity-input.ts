import { readResult, type UnityCli } from "./unity-cli.js";

/**
 * GE-2 (research c-20261122-19 §Input): drive the player of a playing Unity scene the way `InputTestFixture` does,
 * through virtual devices the KesherAI Bridge package adds (a Gamepad: left stick = move, south button = jump,
 * west button = interact). KesherAI sends one input frame at a time as `kesher_inject_input`; the package holds it
 * for `holdMs`, then lets go. Only the open editor in Play Mode can take input, so this never starts a batch Unity.
 */
export interface InputFrame {
  /** Move vector (left stick), each part -1…1; [0, 1] is forward. */
  move?: [number, number];
  /** Press jump during the frame. */
  jump?: boolean;
  /** Press interact during the frame. */
  interact?: boolean;
  /** How long the frame is held, 16 ms – 10 s (default 250). */
  holdMs?: number;
}

/** What the package answers. */
export interface InputResult {
  ok: boolean;
  /** Whether the editor was in Play Mode. */
  playing?: boolean;
  /** Old Input Manager only: the package cannot add virtual devices there. */
  legacy?: boolean;
}

/** A user-facing message in English and Hebrew. */
export interface InputError {
  en: string;
  he: string;
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/**
 * Checks a frame and turns it into the command's flags (`--move "[x,y]" --jump true --hold 250`).
 *
 * @param frame - The frame as given (from a tool call or a route, so not trusted).
 * @returns The flags, or an error in both languages.
 */
export function inputFlags(frame: InputFrame): { flags: string[] } | { error: InputError } {
  const move = frame.move;
  if (move !== undefined && (!Array.isArray(move) || move.length !== 2 || !move.every((n) => typeof n === "number" && Number.isFinite(n)))) {
    return { error: { en: "move must be two numbers [x, y], each from -1 to 1.", he: "התנועה צריכה להיות שני מספרים [x, y], כל אחד בין 1- ל-1." } };
  }
  if (!move && !frame.jump && !frame.interact) return { error: { en: "Give a move, jump or interact.", he: "צריך לתת תנועה, קפיצה או פעולה." } };
  const hold = Math.round(clamp(typeof frame.holdMs === "number" && Number.isFinite(frame.holdMs) ? frame.holdMs : 250, 16, 10_000));
  const flags: string[] = [];
  if (move) flags.push("--move", JSON.stringify(move.map((n) => Math.round(clamp(n, -1, 1) * 1000) / 1000)));
  if (frame.jump) flags.push("--jump", "true");
  if (frame.interact) flags.push("--interact", "true");
  flags.push("--hold", String(hold));
  return { flags };
}

/**
 * Sends one input frame to the open Unity editor's playing scene.
 *
 * @param unity - Unity's CLI with a project open in KesherAI.
 * @param frame - The frame (see {@link InputFrame}).
 * @returns The package's answer, or an error in both languages (no project, not playing, an older package).
 */
export async function injectUnityInput(unity: Pick<UnityCli, "cliRaw" | "activeProject">, frame: InputFrame): Promise<InputResult | { error: InputError }> {
  const project = unity.activeProject;
  if (!project) return { error: { en: "Open a Unity project in KesherAI first (the Unity page).", he: "קודם פותחים פרויקט Unity ב-KesherAI (עמוד Unity)." } };
  const checked = inputFlags(frame);
  if ("error" in checked) return checked;
  const hold = Number(checked.flags[checked.flags.length - 1]);
  const run = await unity.cliRaw(["command", "kesher_inject_input", ...checked.flags, "--project-path", project, "--result-only", "--timeout", String(Math.ceil(hold / 1000) + 10)], hold + 15_000);
  if (run.code !== 0) {
    const text = `${run.stderr}\n${run.stdout}`;
    if (/kesher_inject_input|Unknown command|not found/i.test(text)) return { error: { en: "This project's KesherAI Bridge package is older: update it (“Add to a project…”) to send input.", he: "חבילת KesherAI Bridge בפרויקט ישנה: צריך לעדכן אותה (\"הוספה לפרויקט…\") כדי לשלוח קלט." } };
    return { error: { en: `Unity did not take the input: ${text.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`, he: "Unity לא קיבל את הקלט (העורך פתוח?)." } };
  }
  const value = readResult(run.stdout) as Partial<InputResult> & { error?: string };
  if (value?.legacy) return { error: { en: "The project uses the old Input Manager only: turn on the Input System (Player settings › Active Input Handling).", he: "הפרויקט משתמש רק ב-Input Manager הישן: צריך להפעיל את Input System (Player settings › Active Input Handling)." } };
  if (value?.playing === false) return { error: { en: "Press Play first: input goes to a playing scene.", he: "קודם לוחצים Play: הקלט נשלח לסצנה שרצה." } };
  if (typeof value?.error === "string") return { error: { en: value.error, he: "Unity החזיר שגיאה: " + value.error } };
  return { ok: true, playing: true };
}
