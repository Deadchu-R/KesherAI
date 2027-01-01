/**
 * NUI1 trial: the agent status window drawn by a native CPUI program instead of an Electron window. Off unless
 * `KESHER_CPUI_OVERLAY` holds the program's path (trials/cpui-agent-overlay). This side only speaks its line protocol;
 * what to show, how big and where stay in agent-overlay.ts.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { AgentOverlayView, OverlayMode } from "@kesher/shared";

/** A rectangle in physical screen pixels. */
export interface PixelRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The native program's path when the switch is on, else undefined (the Electron window, the default). */
export function nativeOverlayPath(env: Record<string, string | undefined> = process.env): string | undefined {
  return env.KESHER_CPUI_OVERLAY?.trim() || undefined;
}

/**
 * One frame as a protocol line (without the newline). Tabs and newlines in texts become spaces.
 *
 * @param view - The view model (visible).
 * @param mode - "dot" or the card.
 * @param rect - Where to draw, in physical pixels.
 * @param near - The mouse is near: the window takes clicks.
 */
export function frameLine(view: AgentOverlayView, mode: OverlayMode, rect: PixelRect, near: boolean): string {
  const text = (s: string): string => s.replace(/[\t\r\n]+/g, " ");
  const px = (n: number): string => String(Math.round(n));
  const rows = view.rows.flatMap((r) => [r.kind, r.id, r.title, r.executor, r.elapsed].map(text));
  return ["frame", mode === "dot" ? "dot" : "full", px(rect.x), px(rect.y), px(rect.width), px(rect.height), near ? "1" : "0", text(view.headHe), String(view.more), String(view.rows.length), ...rows].join("\t");
}

/** The running program. */
export interface NativeOverlay {
  /** Draws a frame, starting the program when it is not running. */
  show(line: string): void;
  /** Ends the program (the window goes with it). */
  stop(): void;
}

/**
 * Runs the native window. A press comes back as the same parts the old page's `kesher-ao://` links carry
 * (`["stop", kind, encodedId]`, `["pause"]`, `["min"]`, `["max"]`).
 *
 * @param path - The program.
 * @param onPress - A button was pressed.
 * @param onFail - The program failed to start or ended by itself (called once per failure).
 * @param args - Arguments for the program (tests only).
 */
export function nativeOverlay(path: string, onPress: (parts: string[]) => void, onFail: () => void, args: string[] = []): NativeOverlay {
  let child: ChildProcessWithoutNullStreams | undefined;
  const lost = (c: ChildProcessWithoutNullStreams): void => {
    if (child !== c) return; // stopped on purpose, or already reported
    child = undefined;
    c.kill();
    onFail();
  };
  const start = (): ChildProcessWithoutNullStreams => {
    const c = spawn(path, args, { windowsHide: false });
    let pending = "";
    c.stdout.setEncoding("utf8");
    c.stdout.on("data", (chunk: string) => {
      const lines = (pending + chunk).split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) {
        const press = pressParts(line.replace(/\r$/, ""));
        if (press && child === c) onPress(press);
      }
    });
    c.stderr.resume();
    c.stdin.on("error", () => lost(c));
    c.on("error", () => lost(c));
    c.on("exit", () => lost(c));
    return c;
  };
  return {
    show(line) {
      try {
        child ??= start();
        child.stdin.write(`${line}\n`);
      } catch {
        child = undefined;
        onFail();
      }
    },
    stop() {
      const c = child;
      child = undefined;
      if (!c) return;
      c.stdin.end();
      // A program that does not end by itself must not leave its window on the screen.
      const kill = setTimeout(() => c.kill(), 2000);
      kill.unref();
      c.once("exit", () => clearTimeout(kill));
    },
  };
}

/** The parts of a press line; undefined for anything else the program prints. */
export function pressParts(line: string): string[] | undefined {
  const [verb, kind, ...id] = line.split("\t");
  if (verb === "pause" || verb === "min" || verb === "max") return [verb];
  if (verb === "stop" && kind && id.length === 1 && id[0]) return [verb, kind, encodeURIComponent(id[0])];
  return undefined;
}
