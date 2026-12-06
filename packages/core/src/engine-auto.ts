/**
 * Quiet engine install: the llama.cpp build for this computer's graphics card (NVIDIA, AMD or Intel; the processor
 * when there is none) is fetched in the background on its own, so a new user never has to press an install button.
 * Which build is picked is `enginePlatform` + `LlamaEngine.install`; this file only decides WHEN to start it.
 */

/** What the decision looks at. */
export interface AutoEngineState {
  /** Whether a llama-server binary is installed. */
  installed: boolean;
  /** The user's switch (Settings, `engines.autoInstall`); unset means on. */
  autoInstall: boolean | undefined;
  /** Whether the engine is installing, downloading or loading now. */
  busy: boolean;
  /** Whether an install already failed in this run (do not hammer the network; the user can still start it by hand). */
  failedBefore: boolean;
}

/**
 * Whether the engine should be installed now without asking: it is missing, the user did not switch the habit off,
 * nothing else is running on the engine, and an earlier try in this run did not fail.
 *
 * @param s - The state to decide on.
 * @returns True when the quiet install should start.
 */
export function autoEngineDue(s: AutoEngineState): boolean {
  return !s.installed && s.autoInstall !== false && !s.busy && !s.failedBefore;
}
