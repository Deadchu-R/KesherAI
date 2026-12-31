import "./excalidraw-assets";
import { StrictMode, Suspense, lazy, startTransition } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { App } from "./App";
import { isGuest } from "./guest-key";
import { firstLocale, getLocale, loadStrings, savedLocale, setLocale, onLocaleSwitch, type Locale } from "./i18n";
import { startDesktopView } from "./desktop-view";
import { afterFirstScreen, holdStartReads } from "./start-gate";
// The default font (redesign 2026-11): Heebo. Rubik and the others load only when picked in Appearance.
import "@fontsource/heebo/400.css";
import "@fontsource/heebo/500.css";
import "@fontsource/heebo/600.css";
import "@fontsource/heebo/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "./styles.css";
import "./a11y.css";
import { installSlideMenus } from "./slideMenus";
import { loadAppearance } from "./appearance";
import { startPlacement } from "./placement";
import { startTabKeys, startTabSwipes } from "./ui/tabKeys";
import { startPhoneNotify } from "./phoneNotify";
import { startAppLock } from "./appLock";
import { refocusAfterDialogs } from "./ui/refocus";
import { startKeyboardInset } from "./ui/keyboard-inset";
import { recoverFromStale, watchVersion } from "./stale-shell";
import { PageBoundary, SlowLoading } from "./PageBoundary";
import { confirmServerLink } from "./server-link-card";
import { installPageHold } from "./page-hold";

// The guest page is its own chunk: only a guest's browser loads it.
const GuestApp = lazy(() => import("./GuestApp").then((m) => ({ default: m.GuestApp })));

// The desktop app frees a window left hidden only when the page says it holds nothing (page-hold.ts).
if ((window as unknown as { kesherDesktop?: unknown }).kesherDesktop) installPageHold(window);
// Ask before the page's other reads. Welcome shares the request through api-cache.ts.
const onboarding = isGuest() ? undefined : api<{ keptLocale?: Locale }>("/api/onboarding").catch(() => undefined);
const saved = savedLocale();
// Only the language in use is downloaded (i18n.ts): asked first, the first screen waits for it.
const strings = (async () => {
  if (saved || !onboarding) {
    setLocale(getLocale());
  } else {
    const settings = await onboarding;
    const locale = firstLocale(savedLocale(), navigator.languages ?? [navigator.language], settings?.keptLocale);
    // If the server was unavailable, check again next time before saving the startup locale.
    setLocale(locale, settings !== undefined);
  }
  await loadStrings(getLocale());
})();
refocusAfterDialogs();
// Pages refresh themselves every few seconds; in a hidden tab (or the phone app in the background)
// those refreshes wait until it shows again, which saves battery and the computer's work.
// Short timers (one second, like a recording's clock) keep running.
{
  const every = window.setInterval.bind(window);
  window.setInterval = ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
    typeof fn === "function" && (ms ?? 0) >= 1500 ? every(() => !document.hidden && (fn as (...a: unknown[]) => void)(...args), ms) : every(fn, ms, ...args)) as typeof window.setInterval;
}
// The look the user picked (Settings → Appearance, or "make it light" in a chat).
loadAppearance();
startPlacement();
startKeyboardInset();
startTabKeys();
startTabSwipes();

// After an update the server has the new version's files while this page is still the old one:
// a part that loads later is gone. Clear the kept copies and load the page again once (not in a loop)
// instead of showing an error (stale-shell.ts).
// eslint-disable-next-line no-restricted-syntax -- the page's entry, never loaded by tests
window.addEventListener("vite:preloadError", () => {
  // Not prevented: the failed import then throws its own readable error into the page's boundary
  // (prevented, it resolved to nothing and the page showed "Cannot read properties of undefined").
  void recoverFromStale();
});
// Back on the page (or the network) and the computer runs another version: the same.
watchVersion(typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : undefined);

// A phone with a mouse lays the page out as the computer does (desktop-view.ts).
startDesktopView();
// The computer writes its notifications in the interface's language (core ui-lang.ts).
if (!isGuest()) {
  const tell = (lang: string) => void api("/api/ui-lang", { method: "POST", body: { lang } }).catch(() => undefined);
  onLocaleSwitch(tell);
  void afterFirstScreen().then(() => tell(getLocale()));
}
// The start screen is drawn before the rest of the reads go out (start-gate.ts).
if (!isGuest() && /^(#\/?)?$/.test(location.hash)) holdStartReads();
// On the phone: the PC's history is copied here by deltas, to read it when the PC is off (history-cache.ts).
// Its own chunk, after the first screen (the first-paint budget is 400 KB gzip).
void afterFirstScreen().then(() => import("./history-cache")).then((m) => m.startHistorySync()).catch(() => undefined);
void strings.then(() => {
  // The boot guard (public/boot-guard.js) shows a Reload note if this line is never reached.
  (window as { __kesherBooted?: boolean }).__kesherBooted = true;
  // As a transition, React builds the first screen in small slices and lets the browser breathe between them,
  // instead of one long task.
  const root = createRoot(document.getElementById("root")!);
  startTransition(() => {
    root.render(
      <StrictMode>
        {/* A guest of a shared project (an invite link, or one who joined) sees only the guest page. */}
        <PageBoundary page="app">{isGuest() ? <Suspense fallback={<SlowLoading />}><GuestApp /></Suspense> : <App />}</PageBoundary>
      </StrictMode>,
    );
  });
});

// Installable on phones: register the service worker (not during development,
// where it would fight Vite's hot reload).
if ("serviceWorker" in navigator && import.meta.env.PROD) {
  addEventListener("load", () => void navigator.serviceWorker.register("./sw.js").catch(() => undefined));
  // What the start screen does not load is fetched a little after it, so the service worker has it offline too.
  if (!isGuest()) void navigator.serviceWorker.ready.then(afterFirstScreen).then(() => new Promise((done) => setTimeout(done, 4000))).then(() => import("./offline-parts")).then((m) => m.keepOfflineParts()).catch(() => undefined);
}

// Inside the Android app: things shared from other apps, and the home-screen widget.
if ((window as unknown as { Capacitor?: { Plugins?: { KesherShare?: unknown } } }).Capacitor?.Plugins?.KesherShare) void import("./phone-share").then((m) => m.startPhoneShare());
// The Android app's own notifications: open the page a tapped notification asked for.
startPhoneNotify();
startAppLock();
// Press a menu button, slide to an item, let go to choose it.
installSlideMenus();

// Inside the Android app: scanning another computer's QR code while connected
// (kesherai://connect?server=…) switches to that computer.
type DeepLinkApp = { addListener(event: "appUrlOpen", cb: (e: { url: string }) => void): unknown };
const androidApp = (window as unknown as { Capacitor?: { Plugins?: { App?: DeepLinkApp } } }).Capacitor?.Plugins?.App;
// Any app on the phone can open such a link, so it is only followed after the person confirms the host on a card
// (server-link-card.ts), and only for https or a private-network address (packages/shared server-link.ts).
androidApp?.addListener("appUrlOpen", ({ url }) => {
  // kesherai://open?path=#/… ("Open on phone" from the Wear OS app): show that page of this app, nothing else.
  try {
    const u = new URL(url);
    const page = u.host === "open" ? u.searchParams.get("path") : null;
    if (page && /^#\/[\w\-./?=&%:]{0,200}$/.test(page)) {
      location.hash = page.slice(1);
      return;
    }
  } catch {
    // not a link of the open kind: fall through to the connect check
  }
  confirmServerLink(url, (server) => {
    try {
      localStorage.setItem("kesherai-server", server);
    } catch {
      // the saved link is only a convenience
    }
    location.href = server;
  });
});
