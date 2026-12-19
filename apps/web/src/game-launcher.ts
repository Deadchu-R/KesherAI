/**
 * The mobile player shell's logic without React or a screen (GE-22; c-05 §5.5, c-12 §D, c-33): the touch joystick's
 * state machine, the FPS counter for the badge, the heap gauge toward the 512 MB iOS limit, and the first-touch audio
 * unmute. GameLauncher.tsx draws it; this file is tested on its own.
 */

/** A joystick's movement radius before a tap or long press is ruled out (c-33: touch slop 28 px). */
export const JOYSTICK_SLOP_PX = 28;
/** The iOS Safari per-tab memory limit (Jetsam) the gauge shows a warning near (c-12 §D). */
export const IOS_HEAP_LIMIT_MB = 512;
/** The gauge is "warn" from here (fraction of the limit) and "danger" from here. */
export const HEAP_WARN = 0.8;
export const HEAP_DANGER = 0.9;

/** A virtual joystick's state, as a game sees it. */
export interface JoystickState {
  /** Whether a finger is down on it. */
  active: boolean;
  /** Movement from the centre, -1..1 per axis (y: up is +1). */
  x: number;
  y: number;
}

/**
 * The touch joystick's state machine (c-33: slop, axis dominance and cancellation): a press inside the base starts it,
 * movement past the slop radius moves the stick (clamped to the base radius), and release or cancellation resets it.
 *
 * @param base - The base's centre and radius in pixels.
 * @returns A controller with `down`, `move`, `up`, `state` and `reset`.
 */
export function createJoystick(base: { cx: number; cy: number; radius: number }) {
  let state: JoystickState = { active: false, x: 0, y: 0 };
  return {
    /** A finger went down at (px, py). */
    down(px: number, py: number): void {
      state = { active: true, x: 0, y: 0 };
      this.move(px, py);
    },
    /** A finger moved to (px, py); only past the slop radius does the stick move. */
    move(px: number, py: number): void {
      if (!state.active) return;
      const dx = px - base.cx;
      const dy = py - base.cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= JOYSTICK_SLOP_PX) {
        state = { ...state, x: 0, y: 0 };
        return;
      }
      const scale = Math.min(1, base.radius) / Math.max(dist, 1e-6);
      const nx = dx * scale;
      const ny = -dy * scale;
      // +0 (not -0) so a game sees 0 for a straight axis.
      state = { active: true, x: nx === 0 ? 0 : nx, y: ny === 0 ? 0 : ny };
    },
    /** The finger lifted (or the system cancelled the touch). */
    up(): void {
      state = { active: false, x: 0, y: 0 };
    },
    /** The current stick values. */
    state(): JoystickState {
      return state;
    },
    /** Back to idle without a touch (for tests and cleanup). */
    reset(): void {
      this.up();
    },
  };
}

/**
 * The FPS counter of the badge: it counts frames per second, sampled once a second.
 *
 * @param now - A clock in milliseconds (default `performance.now`).
 * @returns A counter with `frame`, `fps` and `reset`.
 */
export function createFpsMeter(now: () => number = () => Date.now()) {
  let last = now();
  let frames = 0;
  let fps = 0;
  return {
    /** One drawn frame at time `t` (ms). */
    frame(t = now()): number {
      frames += 1;
      const dt = t - last;
      if (dt >= 1000) {
        fps = Math.round((frames * 1000) / dt);
        last = t;
        frames = 0;
      }
      return fps;
    },
    /** The last measured FPS (0 before the first full second). */
    fps(): number {
      return fps;
    },
    /** Back to zero frames. */
    reset(): void {
      last = now();
      frames = 0;
      fps = 0;
    },
  };
}

/** What the badge shows for the JS heap: used MB, the iOS limit, a state, and the words in both languages. */
export interface HeapGauge {
  /** Used heap in MB (0 when the browser does not report it, e.g. Firefox). */
  mb: number;
  /** The limit in MB (512 on iOS-like Safari). */
  limitMb: number;
  /** 0..1 of the limit. */
  fraction: number;
  state: "ok" | "warn" | "danger" | "unknown";
  text: { he: string; en: string };
}

/**
 * The heap gauge toward the iOS 512 MB limit (c-12 §D: a WASM32 build hits the OS watchdog faster on 64-bit heaps).
 *
 * @param usedBytes - `performance.memory.usedJSHeapSize`, or undefined when the browser does not report it.
 * @param limitMb - The device's limit (default {@link IOS_HEAP_LIMIT_MB}).
 * @returns The gauge for the badge.
 */
export function heapGauge(usedBytes: number | undefined, limitMb: number = IOS_HEAP_LIMIT_MB): HeapGauge {
  if (typeof usedBytes !== "number" || !Number.isFinite(usedBytes) || usedBytes <= 0) {
    return { mb: 0, limitMb, fraction: 0, state: "unknown", text: { he: "זיכרון: לא זמין", en: "Memory: not reported" } };
  }
  const mb = usedBytes / (1024 * 1024);
  const fraction = mb / limitMb;
  const state = fraction >= HEAP_DANGER ? "danger" : fraction >= HEAP_WARN ? "warn" : "ok";
  return {
    mb: Math.round(mb),
    limitMb,
    fraction,
    state,
    text: { he: `זיכרון ${Math.round(mb)}/${limitMb} MB`, en: `Memory ${Math.round(mb)}/${limitMb} MB` },
  };
}

/**
 * Whether this device should show the touch joystick and the memory gauge: a 390 px-wide touch screen (a phone),
 * or a coarse pointer. The desktop keeps the keyboard and the gamepad path (gamepad.ts).
 *
 * @param env - Width, `ontouchstart` presence and a coarse-pointer flag.
 * @returns True for the mobile shell.
 */
export function isMobilePlayer(env: { width: number; hasTouch: boolean; coarsePointer?: boolean }): boolean {
  return env.hasTouch || env.coarsePointer === true || (env.width > 0 && env.width <= 480);
}

/**
 * The first-touch audio unmute (c-05 §5.5: iOS Safari and Android Chrome keep an AudioContext suspended until a user
 * gesture): on the first touch it resumes a suspended context and calls the unlock hook once.
 *
 * @param ctx - The audio context (or anything with `state` and `resume`), or undefined.
 * @param onUnlock - Called once when the first touch resumes audio.
 * @returns An object with `touch()` (call on first pointerdown) and `unlocked()`.
 */
export function createAudioUnmute(
  ctx: { state: string; resume(): Promise<void> } | undefined,
  onUnlock?: () => void,
): { touch(): void; unlocked(): boolean } {
  let unlocked = false;
  return {
    /** The first user touch: resume a suspended context, then call the hook. */
    touch(): void {
      if (unlocked) return;
      unlocked = true;
      const p = ctx && ctx.state === "suspended" ? ctx.resume() : Promise.resolve();
      void p.then(() => onUnlock?.(), () => onUnlock?.());
    },
    /** Whether the first touch already happened. */
    unlocked(): boolean {
      return unlocked;
    },
  };
}