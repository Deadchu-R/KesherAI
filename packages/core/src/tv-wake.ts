import { connect } from "node:net";
import { sendWakePacket } from "./wake-on-lan.js";

/** What a TV model needs from the wake sequence. */
export interface TvProfile {
  id: string;
  /** Android TV Remote service port. */
  remotePort: number;
  /** Wait after the magic packet before the first probe. */
  probeDelayMs: number;
  /** Total time the quiet (screenless) wake is given before it counts as failed. */
  quietWakeTimeoutMs: number;
  /** Key sent when the remote port is up but the panel stayed dark. */
  powerKey: string;
}

/** TCL Google TV: WoL wakes the network stack only; a second KEYCODE_POWER lights the panel. */
export const TCL_PROFILE: TvProfile = {
  id: "tcl",
  remotePort: 6466,
  probeDelayMs: 5_000,
  quietWakeTimeoutMs: 35_000,
  powerKey: "KEYCODE_POWER",
};

/** The outside world, injectable so the state machine can be tested without a TV. */
export interface TvWakeDeps {
  sendWol(): Promise<void>;
  probePort(port: number): Promise<boolean>;
  sendKey(key: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** How the wake ended. */
export type TvWakeResult = "awake-by-wol" | "awake-by-key" | "timeout";

/**
 * Two-step wake: send WoL, probe the remote port after the delay, and when the port
 * answers (Screenless Service off, so the panel is still in standby) send KEYCODE_POWER
 * before the quiet-wake timeout runs out.
 */
export async function tvWake(deps: TvWakeDeps, profile: TvProfile = TCL_PROFILE, screenless = false): Promise<TvWakeResult> {
  const start = deps.now();
  await deps.sendWol();
  await deps.sleep(profile.probeDelayMs);
  while (deps.now() - start < profile.quietWakeTimeoutMs) {
    if (await deps.probePort(profile.remotePort)) {
      if (screenless) return "awake-by-wol";
      await deps.sendKey(profile.powerKey);
      return "awake-by-key";
    }
    await deps.sleep(1_000);
  }
  return "timeout";
}

/** Real dependencies for a TV at a LAN address. */
export function tvWakeDeps(host: string, wol: { mac: string; source: string; broadcast: string }): TvWakeDeps {
  return {
    sendWol: () => sendWakePacket(wol.mac, wol.source, wol.broadcast),
    probePort: (port) => new Promise((resolve) => {
      const socket = connect({ host, port, timeout: 1_500 });
      socket.once("connect", () => { socket.destroy(); resolve(true); });
      socket.once("timeout", () => { socket.destroy(); resolve(false); });
      socket.once("error", () => resolve(false));
    }),
    // The remote protocol (TLS + pairing) is supplied by the caller's session; none is open here.
    sendKey: () => Promise.reject(new Error("No remote session: pair the TV first")),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
}
