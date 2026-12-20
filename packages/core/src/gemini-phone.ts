/**
 * Sends one simple research from the research queue to the Gemini app on the owner's phone and saves its answer.
 * Gemini is used only through the owner's own plan in the app (never an API key). The phone itself is driven through a
 * {@link PhoneDriver} (phone control: Android accessibility service / virtual display, or Mika-style app operation,
 * docs/RESEARCH_LOG.md #106); without a driver the run says so and changes nothing. One run at a time, every step is
 * visible in {@link PhoneRunner.state}, and any sign-in, CAPTCHA or unexpected screen stops the run and is reported.
 */

/** What the phone shows after a step. */
export type PhoneScreen = "ok" | "sign-in" | "captcha" | "unexpected";

/** The phone-control steps a run needs (each one reports what the screen shows afterwards). */
export interface PhoneDriver {
  /** Opens the Gemini app (a new chat). */
  openGemini(): Promise<PhoneScreen>;
  /** Puts the text in the message box (paste). */
  paste(text: string): Promise<PhoneScreen>;
  /** Presses send. */
  send(): Promise<PhoneScreen>;
  /** Waits until Gemini finished answering; "ok" only when an answer is on the screen. */
  waitForAnswer(timeoutMs: number): Promise<PhoneScreen>;
  /** Copies the last answer and returns its text. */
  copyAnswer(): Promise<{ screen: PhoneScreen; text: string }>;
}

/** The reader's side of a run (GeminiReader has all of it). */
export interface PhoneResearchSource {
  promptList(): Promise<{ prompts: Array<{ id: number; kind: "research" | "plan"; title: string; prompt: string; status: string; deep?: boolean }> }>;
  markSent(id: unknown): Promise<void>;
  savePhoneAnswer(id: number, answer: string): Promise<string>;
}

/** One visible step of the run. */
export interface PhoneStep {
  name: "pick" | "open" | "paste" | "send" | "wait" | "copy" | "save";
  at: number;
  note?: string;
}

/** The run as the card, the phone app and the hub show it. */
export interface PhoneRunState {
  status: "idle" | "running" | "done" | "stopped";
  id?: number;
  steps: PhoneStep[];
  /** Why it stopped, for the owner (sign-in, CAPTCHA, unexpected screen, no driver, error). */
  reason?: string;
  file?: string;
}

const SCREEN_REASON: Record<Exclude<PhoneScreen, "ok">, string> = {
  "sign-in": "Gemini on the phone asks to sign in. Sign in by hand, then run it again.",
  captcha: "Gemini on the phone shows a CAPTCHA. Solve it by hand, then run it again.",
  unexpected: "The phone shows a screen KesherAI did not expect. Look at the phone, then run it again.",
};

/** The shortest answer taken as a real one (an empty or tiny copy is a failed copy, not a research). */
const MIN_ANSWER = 200;
/** How long to wait for Gemini's answer on the phone. */
const ANSWER_TIMEOUT_MS = 10 * 60_000;

/** Runs one research at a time on the phone. */
export class PhoneRunner {
  private current: PhoneRunState = { status: "idle", steps: [] };
  private busy = false;

  /**
   * @param reader - The research prompts and where the answer is saved.
   * @param driver - Phone control; undefined while it is not set up.
   * @param now - The clock.
   */
  constructor(private readonly reader: PhoneResearchSource, private readonly driver: () => PhoneDriver | undefined, private readonly now: () => number = Date.now) {}

  /** @returns The last or current run, with its steps. */
  state(): PhoneRunState {
    return { ...this.current, steps: [...this.current.steps] };
  }

  /**
   * Takes a simple research (the given one, else the oldest waiting) to the Gemini app and saves its answer.
   * Never throws: a problem ends in a "stopped" state with a reason.
   *
   * @param id - A waiting research prompt's id; undefined for the oldest waiting simple one.
   */
  async run(id?: number): Promise<PhoneRunState> {
    if (this.busy) return { ...this.state(), reason: "A phone research is already running; one at a time." };
    this.busy = true;
    this.current = { status: "running", steps: [] };
    const step = (name: PhoneStep["name"], note?: string): void => {
      this.current.steps.push({ name, at: this.now(), ...(note ? { note } : {}) });
    };
    const stop = (reason: string): PhoneRunState => {
      this.current = { ...this.current, status: "stopped", reason };
      return this.state();
    };
    // A driver step: a thrown error or a screen that is not "ok" ends the run with a reason.
    const check = (screen: PhoneScreen): string | undefined => (screen === "ok" ? undefined : SCREEN_REASON[screen]);
    try {
      const d = this.driver();
      if (!d) return stop("Phone control is not set up on this computer yet.");
      const { prompts } = await this.reader.promptList();
      const waiting = prompts.filter((p) => p.kind === "research" && p.status === "not-sent");
      const p = id !== undefined ? waiting.find((x) => x.id === id) : [...waiting].filter((x) => !x.deep).sort((a, b) => a.id - b.id)[0];
      if (!p) return stop(id !== undefined ? "That research is not waiting to be sent." : "No simple research is waiting.");
      // Deep Research stays as today (by hand) unless the app supports it cleanly.
      if (p.deep) return stop("Deep Research is not sent from the phone; send it as before.");
      this.current.id = p.id;
      step("pick", `KesherAI#${p.id}`);
      step("open");
      let bad = check(await d.openGemini());
      if (bad) return stop(bad);
      step("paste");
      bad = check(await d.paste(p.prompt));
      if (bad) return stop(bad);
      step("send");
      bad = check(await d.send());
      if (bad) return stop(bad);
      // It left the phone: from here the prompt is "sent" even if the answer does not come back.
      await this.reader.markSent(p.id);
      step("wait");
      bad = check(await d.waitForAnswer(ANSWER_TIMEOUT_MS));
      if (bad) return stop(bad);
      step("copy");
      const copied = await d.copyAnswer();
      bad = check(copied.screen);
      if (bad) return stop(bad);
      if (copied.text.trim().length < MIN_ANSWER) return stop("The answer copied from the phone is empty or too short; nothing was saved.");
      const line = await this.reader.savePhoneAnswer(p.id, copied.text);
      step("save", line);
      this.current = { ...this.current, status: "done" };
      return this.state();
    } catch (e) {
      return stop(`Phone research failed: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }
}
