/**
 * Sends one simple research to the Gemini app on the owner's Android phone and brings the answer back.
 *
 * Gemini is used only through the owner's own plan in the app (never an API key). The phone is driven over adb
 * (USB debugging, which the owner turns on): `uiautomator dump` reads the screen, `input` taps and types. Steps are
 * visible (`PhoneRun.steps`), one research runs at a time, and the run stops with a reason on a sign-in, a CAPTCHA or
 * any screen it does not know. Deep Research is not sent here.
 */
import { adb, adbPath } from "./android-phone.js";
import { androidTools } from "./unreal-tools.js";

/** The Gemini app's package on Android. */
export const GEMINI_PACKAGE = "com.google.android.apps.bard";

/** One text node of the phone's screen. */
export interface ScreenNode {
  text: string;
  desc: string;
  clickable: boolean;
  editable: boolean;
  /** Centre of the node, in pixels. */
  x: number;
  y: number;
}

/** What the phone can do; the adb driver below, a fake in tests. */
export interface PhoneDriver {
  launch(pkg: string): Promise<void>;
  screen(): Promise<ScreenNode[]>;
  tap(x: number, y: number): Promise<void>;
  type(text: string): Promise<void>;
  scrollDown(): Promise<void>;
}

/**
 * Parses `uiautomator dump` XML.
 *
 * @param xml - The dump.
 * @returns The nodes that have text or a description, or are editable.
 */
export function parseScreen(xml: string): ScreenNode[] {
  const out: ScreenNode[] = [];
  const un = (s: string) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#10;/g, "\n").replace(/&amp;/g, "&");
  for (const m of xml.matchAll(/<node\b[^>]*>/g)) {
    const tag = m[0];
    const attr = (n: string) => un(new RegExp(`\\s${n}="([^"]*)"`).exec(tag)?.[1] ?? "");
    const b = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr("bounds"));
    if (!b) continue;
    const editable = /EditText/.test(attr("class"));
    const text = attr("text");
    const desc = attr("content-desc");
    if (!text && !desc && !editable) continue;
    out.push({ text, desc, clickable: attr("clickable") === "true", editable, x: Math.round((Number(b[1]) + Number(b[3])) / 2), y: Math.round((Number(b[2]) + Number(b[4])) / 2) });
  }
  return out;
}

const SIGN_IN = /sign in|log in|choose an account|verify it'?s you|התחבר|כניסה|בחירת חשבון/i;
const CAPTCHA = /captcha|i'?m not a robot|unusual traffic|אימות שאינך רובוט/i;
const SEND = /^(?:send message|send|שלח(?:ת)? הודעה|שליחה|שלח)$/i;
const STOP = /^(?:stop response|stop|stop generating|עצירה|עצור)$/i;

/**
 * @param nodes - The screen.
 * @returns A reason to stop when the screen is a sign-in or a CAPTCHA, else undefined.
 */
export function blockedReason(nodes: readonly ScreenNode[]): string | undefined {
  const all = nodes.map((n) => `${n.text}\n${n.desc}`).join("\n");
  if (CAPTCHA.test(all)) return "Gemini on the phone asks for a CAPTCHA. Solve it on the phone, then run again.";
  if (SIGN_IN.test(all) && !nodes.some((n) => n.editable)) return "The Gemini app on the phone needs sign-in. Sign in on the phone, then run again.";
  return undefined;
}

/** Whether Gemini is still writing (a stop button is shown). */
export function stillWritingOnPhone(nodes: readonly ScreenNode[]): boolean {
  return nodes.some((n) => STOP.test(n.desc.trim()) || STOP.test(n.text.trim()));
}

/** The lines of the screen that are the answer: text that is neither the owner's prompt nor a control. */
export function answerLines(nodes: readonly ScreenNode[], prompt: string): string[] {
  const head = prompt.trim().slice(0, 40);
  return nodes.filter((n) => !n.editable && !n.clickable && n.text.trim().length > 0 && !(head && n.text.includes(head))).map((n) => n.text.trim());
}

/** The visible steps of a run. */
export type PhoneStep = "pick" | "open" | "paste" | "send" | "wait" | "copy" | "save";

/** One run, as the phone app, the PC and the hub show it. */
export interface PhoneRun {
  id?: number;
  state: "running" | "done" | "stopped";
  steps: Array<{ step: PhoneStep; at: number; note?: string }>;
  /** Why it stopped, for the owner. */
  reason?: string;
  file?: string;
}

/** What a runner needs from the phone and from the reader. */
export interface PhoneRunnerDeps {
  driver: PhoneDriver;
  /** The waiting research prompt with this id, or the next one. */
  pick: (id?: number) => Promise<{ id: number; prompt: string; deep?: boolean } | undefined>;
  /** Saves the answer as a research result; resolves with its file. */
  save: (id: number, text: string) => Promise<string | undefined>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Max wait for the answer (ms). */
  maxWaitMs?: number;
}

/** Runs one research at a time on the phone. */
export class PhoneRunner {
  private current?: PhoneRun;
  private last?: PhoneRun;
  /** @param d - The phone driver and the reader's hooks. */
  constructor(private readonly d: PhoneRunnerDeps) {}

  /** @returns The run in progress, else the last one. */
  status(): PhoneRun | undefined {
    return this.current ?? this.last;
  }

  /**
   * Runs one research. Throws when one is already running.
   *
   * @param id - A prompt id; undefined takes the next simple one.
   * @returns The finished run (also in {@link status} while it runs).
   */
  start(id?: number): Promise<PhoneRun> {
    if (this.current) throw new Error("A research is already running on the phone.");
    const run: PhoneRun = { state: "running", steps: [] };
    this.current = run;
    return this.run(run, id).finally(() => {
      this.last = run;
      this.current = undefined;
    });
  }

  private async run(run: PhoneRun, wanted?: number): Promise<PhoneRun> {
    const d = this.d;
    const now = d.now ?? Date.now;
    const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const step = (s: PhoneStep, note?: string) => void run.steps.push({ step: s, at: now(), ...(note ? { note } : {}) });
    const stop = (reason: string): PhoneRun => Object.assign(run, { state: "stopped" as const, reason });
    try {
      const p = await d.pick(wanted);
      if (!p) return stop("No simple research is waiting.");
      if (p.deep) return stop("Deep Research is not sent through the phone.");
      run.id = p.id;
      step("pick", `KesherAI#${p.id}`);
      await d.driver.launch(GEMINI_PACKAGE);
      await sleep(3000);
      let nodes = await d.driver.screen();
      step("open");
      const blocked = blockedReason(nodes);
      if (blocked) return stop(blocked);
      const box = nodes.find((n) => n.editable);
      if (!box) return stop("The Gemini app shows a screen KesherAI does not know (no message box). Check the phone.");
      await d.driver.tap(box.x, box.y);
      await d.driver.type(p.prompt);
      step("paste");
      await sleep(500);
      nodes = await d.driver.screen();
      const send = nodes.find((n) => SEND.test(n.desc.trim()) || SEND.test(n.text.trim()));
      if (!send) return stop("The send button is not on the screen. Check the phone.");
      await d.driver.tap(send.x, send.y);
      step("send");
      const began = now();
      const limit = began + (d.maxWaitMs ?? 10 * 60_000);
      let seenWriting = false;
      for (;;) {
        await sleep(5000);
        nodes = await d.driver.screen();
        const b = blockedReason(nodes);
        if (b) return stop(b);
        const writing = stillWritingOnPhone(nodes);
        seenWriting ||= writing;
        // Done when the stop button went away; if it never showed, give it 30 seconds.
        if (!writing && (seenWriting || now() - began >= 30_000)) break;
        if (now() > limit) return stop("Gemini did not finish in time. Look at the phone.");
      }
      step("wait");
      // Read the answer while scrolling down; lines seen before are dropped.
      const lines: string[] = [];
      for (let i = 0; i < 30; i++) {
        const before = lines.length;
        for (const l of answerLines(await d.driver.screen(), p.prompt)) if (!lines.includes(l)) lines.push(l);
        if (i > 0 && lines.length === before) break;
        await d.driver.scrollDown();
        await sleep(600);
      }
      step("copy", `${lines.length} lines`);
      const text = lines.join("\n\n");
      if (text.length < 200) return stop("The answer read from the phone is too short to save. Look at the phone.");
      const file = await d.save(p.id, text);
      step("save", file);
      if (file) run.file = file;
      run.state = "done";
      return run;
    } catch (e) {
      return stop((e as Error).message);
    }
  }
}

/**
 * The adb driver: the phone plugged in by USB.
 *
 * @returns The driver.
 */
export function adbDriver(): PhoneDriver {
  const sh = async (...args: string[]) => adb(adbPath((await androidTools()).sdk), ["shell", ...args], 30_000);
  return {
    async launch(pkg) {
      const r = await sh("monkey", "-p", pkg, "-c", "android.intent.category.LAUNCHER", "1");
      if (r.code !== 0) throw new Error("Could not open the Gemini app. Is a phone plugged in with USB debugging on?");
    },
    async screen() {
      const r = await sh("uiautomator", "dump", "/dev/tty");
      return parseScreen(r.out);
    },
    async tap(x, y) {
      await sh("input", "tap", String(x), String(y));
    },
    async type(text) {
      // `input text` writes one chunk at a time: %s is a space; a quote is escaped for the phone's shell.
      for (const line of text.split("\n")) {
        for (const chunk of line.match(/.{1,200}/g) ?? []) {
          await sh("input", "text", `'${chunk.replace(/ /g, "%s").replace(/'/g, "'\\''")}'`);
        }
        await sh("input", "keyevent", "KEYCODE_ENTER");
      }
    },
    async scrollDown() {
      await sh("input", "swipe", "540", "1600", "540", "600", "300");
    },
  };
}
