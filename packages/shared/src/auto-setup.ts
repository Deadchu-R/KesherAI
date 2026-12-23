/**
 * Settings → Computer: "Set up by itself". One pure view for the two quiet set-up habits of the local engine:
 * installing the llama.cpp build that fits this computer's card (`engines.autoInstall`, on unless switched off) and
 * downloading the starter chat model (`engines.autoModelGb`, only with the user's consent to a size). The server
 * route builds the input from the hardware, disk and config; the page only draws the result. Nothing here loads a
 * model, and a running game holds the download back (a download starts the model too).
 */

/** The biggest consent the config accepts, in GB (matches `engines.autoModelGb`). */
export const AUTO_MODEL_MAX_GB = 200;

/** What the view needs to know. */
export interface AutoSetupInput {
  /** `engines.autoInstall`: unset means on. */
  autoInstall?: boolean;
  /** `engines.autoModelGb`: unset or 0 means ask first. */
  autoModelGb?: number;
  /** The starter model picked for this hardware, when one fits. */
  starter?: { name: string; sizeGb: number };
  /** Whether the engine program is installed. */
  engineInstalled: boolean;
  /** Whether a chat model is already set up. */
  hasChatModel: boolean;
  /** Free disk space where models go, in GB (unknown: undefined). */
  freeGb?: number;
  /** Whether a game (or another heavy program) is running now. */
  gameRunning?: boolean;
}

/** Why the model download is not going to start by itself right now. */
export type AutoModelState =
  | "ask-first" // no consent given
  | "no-starter" // nothing in the list runs on this computer
  | "have-model" // a chat model is already set up
  | "too-big" // the starter is bigger than the consent
  | "no-room" // the disk would not keep 5 GB free
  | "waiting-engine" // the engine is not installed yet
  | "game" // a game runs; the download waits for it to end
  | "ready"; // it starts within a few minutes

/** The view the page draws. */
export interface AutoSetupView {
  /** The engine install habit is on. */
  installOn: boolean;
  /** The engine program is installed. */
  engineInstalled: boolean;
  /** The consent in GB (0: ask first). */
  consentGb: number;
  /** State of the model download. */
  model: AutoModelState;
  /** The starter model, when one fits. */
  starter?: { name: string; sizeGb: number };
  /** Consent choices in GB, 0 first; the starter's size (rounded up) is among them when there is one. */
  choices: number[];
}

/** Disk space that must stay free after the download, in GB (the same number the quiet download uses). */
export const AUTO_MODEL_KEEP_FREE_GB = 5;

/** Fixed consent steps offered next to the starter's own size, in GB. */
const STEPS_GB = [8, 16, 32, 64];

/**
 * Turns anything a request sent into a consent size: a finite number from 0 to 200, rounded up to a whole GB.
 *
 * @param value - The raw value.
 * @returns The size in GB, or null when it is not a usable number.
 */
export function normalizeConsentGb(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > AUTO_MODEL_MAX_GB) return null;
  return Math.ceil(value);
}

/**
 * The consent sizes to offer: "ask first" (0), the starter's own size rounded up, and a few round steps, sorted,
 * without repeats, never above the maximum.
 *
 * @param starterGb - Size of the starter model in GB, when one fits.
 * @returns The sizes in GB, 0 first.
 */
export function consentChoices(starterGb?: number): number[] {
  const set = new Set<number>([0, ...STEPS_GB]);
  if (starterGb !== undefined && Number.isFinite(starterGb) && starterGb > 0) set.add(Math.min(AUTO_MODEL_MAX_GB, Math.ceil(starterGb)));
  return [...set].sort((a, b) => a - b);
}

/**
 * The welcome's consent step: one checkbox to let the starter model download by itself. Shown only when there is a
 * starter and no chat model yet; ticked when the consented size already covers it.
 *
 * @param v - The auto-setup view.
 * @returns The checkbox (`gb`: the size to consent to when ticked), or null when there is nothing to ask.
 */
export function welcomeConsent(v: Pick<AutoSetupView, "model" | "consentGb" | "starter">): { checked: boolean; gb: number; name: string; sizeGb: number } | null {
  if (!v.starter || v.model === "have-model" || v.model === "no-starter") return null;
  const gb = normalizeConsentGb(v.starter.sizeGb);
  return gb === null ? null : { checked: v.consentGb >= gb, gb, name: v.starter.name, sizeGb: v.starter.sizeGb };
}

/**
 * Builds the view: what the two habits will do now, in order of what blocks first.
 *
 * @param i - The state of config, hardware and disk.
 * @returns The view for the card.
 */
export function autoSetupView(i: AutoSetupInput): AutoSetupView {
  const consentGb = normalizeConsentGb(i.autoModelGb ?? 0) ?? 0;
  const starter = i.starter && Number.isFinite(i.starter.sizeGb) && i.starter.sizeGb > 0 ? i.starter : undefined;
  let model: AutoModelState;
  if (consentGb <= 0) model = "ask-first";
  else if (i.hasChatModel) model = "have-model";
  else if (!starter) model = "no-starter";
  else if (starter.sizeGb > consentGb) model = "too-big";
  else if (i.freeGb === undefined || i.freeGb < starter.sizeGb + AUTO_MODEL_KEEP_FREE_GB) model = "no-room";
  else if (!i.engineInstalled) model = "waiting-engine";
  else if (i.gameRunning) model = "game";
  else model = "ready";
  return { installOn: i.autoInstall !== false, engineInstalled: i.engineInstalled, consentGb, model, ...(starter ? { starter } : {}), choices: consentChoices(starter?.sizeGb) };
}
