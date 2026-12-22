import type { Terminal } from "@xterm/xterm";

/** The part of `@xterm/addon-webgl` this file uses. */
interface WebglAddonLike {
  onContextLoss(cb: () => void): { dispose(): void };
  dispose(): void;
}
type WebglModule = { WebglAddon: new () => WebglAddonLike };

/** The addon's package name, kept in a variable so the build does not need it until it is installed. */
const WEBGL_PACKAGE = "@xterm/addon-webgl";

/** Whether this browser can draw with WebGL2 (the addon needs it). */
export function canUseWebgl(): boolean {
  try {
    return !!document.createElement("canvas").getContext("webgl2");
  } catch {
    return false;
  }
}

/**
 * Draws an xterm terminal with the GPU (`@xterm/addon-webgl`), as VS Code's terminal does: much faster on big outputs
 * (an agent's build log) than the DOM renderer. If the addon is not installed, WebGL2 is missing or the GPU context
 * is lost, the terminal stays on (or goes back to) xterm's own DOM renderer, so it always works.
 *
 * @param term - An opened terminal (call after `term.open`).
 * @returns "webgl" when the GPU renderer is on, else "dom".
 */
export async function loadWebglRenderer(term: Terminal): Promise<"webgl" | "dom"> {
  if (!canUseWebgl()) return "dom";
  try {
    const mod = (await import(/* @vite-ignore */ WEBGL_PACKAGE)) as WebglModule;
    const addon = new mod.WebglAddon();
    addon.onContextLoss(() => addon.dispose());
    term.loadAddon(addon as unknown as Parameters<Terminal["loadAddon"]>[0]);
    return "webgl";
  } catch {
    return "dom";
  }
}
