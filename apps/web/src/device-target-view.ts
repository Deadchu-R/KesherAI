/**
 * Device capability profile and the laptop guard in the interface (CH-15): the words the chat header badge, the
 * `device-target` chat surface and Connections › My devices show. Pure (no React or network), so it is tested on its
 * own; the router itself is packages/core/src/device-profile.ts and answers `GET /api/devices/target`.
 */

/** A computer's profile as the server sends it (device-profile.ts `DeviceProfile`). */
export interface ProfileView {
  ramMb: number;
  vramMb?: number;
  battery?: boolean;
  power?: "ac" | "battery";
  /** A game is running on it: it gets no heavy work. */
  game?: boolean;
}

/** `GET /api/devices/target`: where a job runs, why, and this computer's profile and name. */
export interface TargetView {
  target: "here" | "peer" | "none";
  reason: "light" | "fits" | "battery" | "low-vram" | "game" | "pinned";
  heavy: boolean;
  id?: string;
  name?: string;
  /** This chat's computer choice ("here" or a `device-…` id) when it has one; unset = auto. */
  runOn?: string;
  /** Set when the choice was refused (offline, laptop, game, too small): the pick above is then the automatic one. */
  refused?: string;
  /** The server's plain sentence for a refused choice, in the page's language. */
  note?: string;
  here: ProfileView;
  me: string;
}

/** The job kinds the panel lets the user check (the server's `JOB_KINDS`). */
export const TARGET_KINDS = ["image", "video", "music", "3d", "chat", "code"] as const;
/** One of {@link TARGET_KINDS}. */
export type TargetKind = (typeof TARGET_KINDS)[number];

type Tr = (he: string, en: string) => string;

/**
 * Megabytes as a short "24 GB" / "7.5 GB".
 *
 * @param mb - Megabytes (undefined or 0: none).
 */
export function gbText(mb?: number): string {
  if (!mb) return "—";
  const gb = mb / 1024;
  return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10} GB`;
}

/**
 * One line about a computer: RAM, graphics memory, and for a laptop its power.
 *
 * @param p - The profile.
 * @param L - The Hebrew/English picker.
 */
export function profileLine(p: ProfileView, L: Tr): string {
  const parts = [`RAM ${gbText(p.ramMb)}`, `${L("זיכרון גרפי", "GPU memory")} ${gbText(p.vramMb)}`];
  if (p.battery) parts.push(p.power === "battery" ? L("לפטופ על סוללה", "Laptop on battery") : p.power === "ac" ? L("לפטופ בחשמל", "Laptop plugged in") : L("לפטופ", "Laptop"));
  if (p.game) parts.push(L("משחק פעיל", "Game running"));
  return parts.join(" · ");
}

/**
 * The `runOn` value a chat stores for one of My devices (the model menu's provider id: the first 8 characters of its id).
 *
 * @param deviceId - The device's id from `/api/devices`.
 */
export function runChoiceOf(deviceId: string): string {
  return `device-${deviceId.slice(0, 8)}`;
}

/**
 * The kind of job in words.
 *
 * @param k - The kind.
 * @param L - The Hebrew/English picker.
 */
export function kindText(k: TargetKind, L: Tr): string {
  const m: Record<TargetKind, [string, string]> = { image: ["תמונות", "Pictures"], video: ["וידאו", "Video"], music: ["מוזיקה", "Music"], "3d": ["תלת-ממד", "3D"], chat: ["צ'אט", "Chat"], code: ["קוד", "Code"] };
  return L(...m[k]);
}

/**
 * Where the work runs, short (the header badge): "Here", the other computer's name, or "No strong PC".
 *
 * @param t - The router's answer.
 * @param L - The Hebrew/English picker.
 */
export function targetShort(t: TargetView, L: Tr): string {
  return t.target === "here" ? L("כאן", "Here") : t.target === "peer" ? (t.name ?? L("מחשב אחר", "Another computer")) : L("אין מחשב חזק", "No strong PC");
}

/**
 * The sentence for the card and the panel: where heavy work goes and why.
 *
 * @param t - The router's answer.
 * @param L - The Hebrew/English picker.
 */
export function targetSentence(t: TargetView, L: Tr): string {
  const why = t.reason === "battery" ? L("המחשב הזה על סוללה", "this computer is on battery")
    : t.reason === "game" ? L("משחק רץ במחשב הזה", "a game is running on this computer")
      : L("אין כאן מספיק זיכרון גרפי", "this computer has too little GPU memory");
  if (t.target === "peer" && t.reason === "pinned") return L(`עבודה כבדה עוברת ל-${t.name ?? "מחשב אחר"} כפי שנבחר לצ'אט הזה.`, `Heavy work goes to ${t.name ?? "another computer"} as chosen for this chat.`);
  if (t.target === "here") return t.heavy ? L(`עבודה כבדה רצה כאן (${t.me}).`, `Heavy work runs here (${t.me}).`) : L("עבודה קלה: רצה כאן.", "Light work: runs here.");
  if (t.target === "peer") return L(`עבודה כבדה עוברת ל-${t.name ?? "מחשב אחר"} כי ${why}.`, `Heavy work goes to ${t.name ?? "another computer"} because ${why}.`);
  return L(`עבודה כבדה לא תרוץ עכשיו כי ${why}, ואין מחשב חזק מחובר. אפשר מודל קטן או לחכות.`, `Heavy work will not run now because ${why}, and no strong computer is online. Use a small model or wait.`);
}

/**
 * Whether the header shows the badge: only when it says something (heavy work leaves this computer or cannot run),
 * so a single strong PC keeps a clean header.
 *
 * @param t - The router's answer for pictures (the usual heavy job).
 */
export function showBadge(t: TargetView | null): boolean {
  return !!t && t.heavy && t.target !== "here";
}
