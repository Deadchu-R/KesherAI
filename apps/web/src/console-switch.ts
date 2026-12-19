/** Console mode on and off, and the game watch while it is on (split from pages/ConsoleMode.tsx so that page loads only when opened). */
import { api, isRemote } from "./api";
import { consoleOn, setConsoleOn } from "./console-mode";

/** Turns console mode on (and opens its home) or off (back to the usual look). */
export function switchConsole(on: boolean): void {
  setConsoleOn(on);
  location.hash = on ? "#/console" : "#/";
}

let watching = false;

/**
 * While console mode is on, on the PC only: when KesherAI loses the focus (the player went back to the game) it asks
 * the server once, a few seconds later, which game is in front, and again every two minutes while it stays away, so
 * the game helper knows the game. Only the window's name is read; nothing runs while KesherAI is in front.
 */
export function watchGameWhileAway(): void {
  if (watching || isRemote()) return;
  watching = true;
  let timer: number | undefined;
  const look = () => {
    timer = undefined;
    if (!consoleOn() || document.hasFocus()) return;
    void api("/api/game-helper/seen", { method: "POST" }).catch(() => undefined);
    timer = window.setTimeout(look, 120_000);
  };
  window.addEventListener("blur", () => {
    if (consoleOn() && timer === undefined) timer = window.setTimeout(look, 3000);
  });
  window.addEventListener("focus", () => {
    window.clearTimeout(timer);
    timer = undefined;
  });
}
