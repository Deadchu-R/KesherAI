import { getLocale } from "./i18n";

/** Starts a visible-page rAF sampler and returns its cleanup function. */
export function startFrameTimeHud(): () => void {
  const hud = document.createElement("output");
  hud.setAttribute("aria-live", "off");
  hud.dir = "ltr";
  Object.assign(hud.style, {
    position: "fixed", top: "env(safe-area-inset-top, 0px)", right: "0", zIndex: "2147483647",
    pointerEvents: "none", background: "#171717", color: "#fff", padding: "4px 8px",
    font: "12px monospace",
  });
  hud.textContent = getLocale() === "he" ? "rAF · מודד זמני פריימים…" : "rAF · Measuring frame times…";
  document.body.append(hud);

  let frame = 0;
  let previous: number | undefined;
  const durations: number[] = [];
  const tick = (time: number) => {
    if (previous !== undefined) durations.push(time - previous);
    previous = time;
    if (durations.length === 120) {
      durations.sort((a, b) => a - b);
      const percentile = (p: number) => durations[Math.ceil(p * durations.length) - 1]!;
      const p50 = percentile(0.5);
      const p95 = percentile(0.95);
      const p99 = percentile(0.99);
      hud.textContent = `rAF p50 ${p50.toFixed(1)} · p95 ${p95.toFixed(1)} · p99 ${p99.toFixed(1)} ms`;
      console.info("[frame-time] rAF percentiles (ms)", { p50, p95, p99, frames: durations.length });
      durations.length = 0;
    }
    frame = requestAnimationFrame(tick);
  };
  const updateVisibility = () => {
    cancelAnimationFrame(frame);
    previous = undefined;
    durations.length = 0;
    if (!document.hidden) frame = requestAnimationFrame(tick);
  };
  document.addEventListener("visibilitychange", updateVisibility);
  updateVisibility();
  return () => {
    document.removeEventListener("visibilitychange", updateVisibility);
    cancelAnimationFrame(frame);
    hud.remove();
  };
}
