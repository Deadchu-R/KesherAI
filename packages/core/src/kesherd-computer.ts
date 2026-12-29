/**
 * The computer for kesherd (RUST_SPLIT.md, MC1.4 and MC3.5): the screen, mouse, keyboard, UI Automation and take-over
 * watch behind kesherd's traits (`control/app_host.rs`), served over the host channel `POST /v1/computer`. Only once the
 * settings give the machine group to kesherd. Kesherd keeps its own gate; this side refuses again, just before anything
 * happens, while computer control is off, stopped, paused or taken over, and never types into the windows that
 * `computer.ts` never types into.
 */
import { appKind, windowRefusal, type ComputerControl } from "./computer.js";
import { KesherdHostChannel, type KesherdWire } from "./kesherd-host.js";

/**
 * @param kesherd - The `kesherd` settings.
 * @returns Whether the machine group is kesherd's.
 */
export const machineHandedOver = (kesherd: { enabled?: boolean | undefined; owners?: Record<string, string> | undefined }): boolean =>
  kesherd.enabled === true && kesherd.owners?.machine === "kesherd";

/** What the adapters need of the app. */
export interface KesherdComputerOptions {
  wire: KesherdWire;
  computer: ComputerControl;
  /** Read at every call: turning the switch off takes the computer back at once. */
  handedOver: () => boolean;
  retryMaxMs?: number | undefined;
}

/** UI Automation ops that only read; the others change something. A name in neither list is refused. */
const UIA_READS = new Set(["windows", "tree", "at", "wait", "cursor"]);
const UIA_INPUTS = new Set(["act", "setValue", "focus", "move", "holdKey", "mouse", "clipboardGet", "clipboardSet"]);
/** Keys that only move around (`computer.rs`): everything else counts as typing. */
const MOVING_KEYS = /^(up|down|left|right|tab|esc|escape|pageup|pagedown|home|end)$/i;

type Args = Record<string, unknown>;

const num = (a: Args, key: string): number => {
  const v = a[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${key} must be a number.`);
  return v;
};
const text = (a: Args, key: string): string => {
  const v = a[key];
  if (typeof v !== "string") throw new Error(`${key} must be text.`);
  return v;
};
const between = (v: number, low: number, high: number): number => Math.min(high, Math.max(low, v));

/** The app's side of the computer adapters. */
export class KesherdComputer {
  private readonly channel: KesherdHostChannel;

  /** @param o - Where kesherd is, and the app's computer control. */
  constructor(private readonly o: KesherdComputerOptions) {
    this.channel = new KesherdHostChannel(o.wire, {
      path: "/v1/computer",
      run: (name, args, signal) => this.run(name, args, signal),
      kept: new Set(),
      noAck: new Set(["uia.kill", "cancel"]),
      retryMaxMs: o.retryMaxMs,
    });
  }

  /** Starts taking kesherd's calls. */
  start(): void {
    this.channel.start();
  }

  /** Ends the channel. */
  close(): Promise<void> {
    return this.channel.close();
  }

  /**
   * One call of `control/app_host.rs`, `CALLS`.
   *
   * @param name - The call.
   * @param a - Its arguments.
   * @param signal - Set when kesherd gave the call up.
   * @returns The call's answer.
   * @throws With the reason when it is refused or cannot be done.
   */
  async run(name: string, a: Args, signal: AbortSignal): Promise<unknown> {
    const c = this.o.computer;
    if (!this.o.handedOver()) throw new Error("The computer is not handed over to kesherd.");
    const { backend: be, uia } = c.hostParts();
    switch (name) {
      case "screen.can":
        return { zoom: !!be.zoom, drag: !!be.drag, activate: !!be.activate, cursor: !!be.cursor, uia: !!uia };
      case "uia.kill":
        return uia?.kill(text(a, "reason"));
      case "person.active":
        return c.hostPersonActive();
      case "person.resume":
        return c.humanResume();
      case "screen.screenshot": {
        await this.may(false, signal);
        const s = await be.screenshot(between(num(a, "maxWidth"), 100, 4096));
        return { png: s.png.toString("base64"), scale: s.scale, width: s.width, height: s.height, left: s.left ?? 0, top: s.top ?? 0 };
      }
      case "screen.zoom": {
        const [x, y, w, h, max] = [num(a, "x"), num(a, "y"), between(num(a, "w"), 8, 16_384), between(num(a, "h"), 8, 16_384), between(num(a, "maxWidth"), 100, 4096)];
        await this.may(false, signal);
        if (!be.zoom) throw new Error("Zoom is not supported on this computer.");
        const z = await be.zoom(x, y, w, h, max);
        return { png: z.png.toString("base64"), width: z.width, height: z.height };
      }
      case "screen.foreground":
        await this.may(false, signal);
        return be.foreground();
      case "screen.foregroundRect":
        await this.may(false, signal);
        return (await be.foregroundRect?.())?.rect ?? null;
      case "screen.cursor": {
        await this.may(false, signal);
        const at = await be.cursor?.();
        return at ? { x: at[0], y: at[1] } : null;
      }
      case "screen.activate": {
        const app = text(a, "app");
        if (!/^[A-Za-z0-9 ._-]{1,60}$/.test(app) || appKind(app) === "view-only") throw new Error("This app cannot be brought to the front.");
        return this.input(`opened ${app}`, undefined, signal, async () => {
          if (!be.activate) throw new Error("Bringing apps to the front is not supported on this computer.");
          return be.activate(app);
        });
      }
      case "screen.move": {
        const [x, y] = [num(a, "x"), num(a, "y")];
        return this.input("moved the pointer", undefined, signal, () => be.move(x, y));
      }
      case "screen.click": {
        const [x, y] = [num(a, "x"), num(a, "y")];
        return this.input("clicked", false, signal, () => be.click(x, y, a.right === true ? "right" : "left", a.double === true));
      }
      case "screen.drag": {
        const [x, y, toX, toY] = [num(a, "x"), num(a, "y"), num(a, "toX"), num(a, "toY")];
        return this.input("dragged", true, signal, async () => {
          if (!be.drag) throw new Error("Dragging is not supported on this computer.");
          await be.drag(x, y, toX, toY);
        });
      }
      case "screen.type": {
        const typed = text(a, "text");
        return this.input(`typed ${typed.length} characters`, true, signal, () => be.type(typed));
      }
      case "screen.key": {
        const combo = text(a, "combo");
        return this.input(`pressed ${combo.slice(0, 60)}`, !MOVING_KEYS.test(combo), signal, () => be.key(combo));
      }
      case "screen.scroll": {
        const [x, y, amount] = [num(a, "x"), num(a, "y"), between(num(a, "amount"), -100, 100)];
        return this.input("scrolled", false, signal, () => be.scroll(x, y, amount));
      }
      case "uia.call":
        return this.uiaCall(a, signal);
      default:
        throw new Error(`This KesherAI cannot do ${name}.`);
    }
  }

  private async uiaCall(a: Args, signal: AbortSignal): Promise<unknown> {
    const uia = this.o.computer.hostParts().uia;
    const op = text(a, "op");
    if (!uia || (!UIA_READS.has(op) && !UIA_INPUTS.has(op))) throw new Error("This UI Automation call cannot be made here.");
    const args = a.args;
    if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("args must be an object.");
    const call = () => uia.call(op, args as Args, { timeoutMs: between(num(a, "timeoutMs"), 1, 120_000), signal });
    if (UIA_READS.has(op)) {
      await this.may(false, signal);
      return call();
    }
    // A held key and the mouse go to the window in front; the other ops name their window, which kesherd judged.
    const typing = op === "holdKey" ? true : op === "mouse" ? false : undefined;
    return this.input(`UI Automation ${op}`, typing, signal, call);
  }

  /** The switch, Stop, Pause and take-over, then whether kesherd still waits. Nothing is awaited after it. */
  private async may(input: boolean, signal: AbortSignal): Promise<void> {
    const refused = await this.o.computer.hostRefusal(input);
    if (refused) throw new Error(refused);
    if (signal.aborted || !this.o.handedOver()) throw new Error("The call was given up; nothing was done.");
  }

  /** One input. `typing` undefined: no window in front is judged. */
  private async input<T>(action: string, typing: boolean | undefined, signal: AbortSignal, act: () => Promise<T>): Promise<T> {
    const c = this.o.computer;
    let app = "";
    if (typing !== undefined) {
      const fg = await c.hostParts().backend.foreground();
      app = fg.app;
      const refused = windowRefusal(fg, typing);
      if (refused) throw new Error(refused);
    }
    await this.may(true, signal);
    c.hostActed(action, app);
    let ok = false;
    try {
      const result = await act();
      ok = result !== false;
      return result;
    } finally {
      c.hostActed(action, app, ok);
    }
  }
}

/**
 * @param o - As {@link KesherdComputer}.
 * @returns The started adapters, or undefined while the machine group is the app's: then kesherd is never asked.
 */
export function startKesherdComputer(o: KesherdComputerOptions): KesherdComputer | undefined {
  if (!o.handedOver()) return undefined;
  const computer = new KesherdComputer(o);
  computer.start();
  return computer;
}
