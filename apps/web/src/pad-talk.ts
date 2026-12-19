/**
 * Push-to-talk on a game controller (research X-36, c-38 idea 9): hold LB and RB together to speak into the chat box,
 * let go to finish. Works in the Game Helper's window over a fullscreen game too, so a question can be spoken without
 * a keyboard. LB or RB alone still turns the page (or asks in the Game Helper); they act when let go, so a chord does
 * not also turn the page.
 */

/** The shoulder buttons' state between frames. */
export interface ShoulderState {
  lb: boolean;
  rb: boolean;
  /** Both were held together since the last time both were up (a talk chord, not a page turn). */
  chord: boolean;
}

export const SHOULDER_IDLE: ShoulderState = { lb: false, rb: false, chord: false };

/** What one frame of the shoulder buttons asks for. */
export interface ShoulderStep {
  state: ShoulderState;
  /** A single button let go without the chord: its own action. */
  fire?: "LB" | "RB";
  /** Start speaking (both now held) or finish (both let go after the chord). */
  talk?: "start" | "stop";
}

/**
 * Advances the shoulder buttons by one frame.
 *
 * @param s - The state from the last frame.
 * @param lb - LB is down now.
 * @param rb - RB is down now.
 * @returns The next state and what to do.
 */
export function shoulderStep(s: ShoulderState, lb: boolean, rb: boolean): ShoulderStep {
  if (lb && rb && !s.chord) return { state: { lb, rb, chord: true }, talk: "start" };
  if (s.chord) {
    if (!lb && !rb) return { state: SHOULDER_IDLE, talk: "stop" };
    return { state: { lb, rb, chord: true } };
  }
  const fire = s.lb && !lb ? "LB" : s.rb && !rb ? "RB" : undefined;
  return { state: { lb, rb, chord: false }, ...(fire ? { fire } : {}) };
}

/**
 * The chat box's microphone button: the page's own chat first, then the Game Helper's chat (it has no `main`).
 *
 * @param root - Where to look (the document).
 */
export function chatMic(root: Pick<Document, "querySelector">): HTMLElement | null {
  return root.querySelector<HTMLElement>("main .box-bar .chip.mic") ?? root.querySelector<HTMLElement>(".game-chat .box-bar .chip.mic");
}

/**
 * Starts or finishes dictation on the microphone button, only when it is not already in that state.
 *
 * @param mic - The microphone button (or none).
 * @param want - "start" to speak, "stop" to finish.
 * @returns Whether the button was pressed.
 */
export function setTalking(mic: Pick<HTMLElement, "click" | "getAttribute"> | null, want: "start" | "stop"): boolean {
  if (!mic) return false;
  const recording = mic.getAttribute("aria-pressed") === "true";
  if (recording === (want === "start")) return false;
  mic.click();
  return true;
}
