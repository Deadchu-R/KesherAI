import { serverFromDeepLink, serverLinkText } from "@kesher/shared";
import { getLocale } from "./i18n";

/**
 * A `kesherai://connect?server=…` link opened by another app is never followed by itself: this shows a card with the
 * host and switches the app to that computer only when the person taps "Connect". Plain DOM (it can appear before or
 * outside the React tree); text only through `textContent`; the host wraps inside the box (390 px phone and desktop).
 * The same card exists in the Android launcher (apps/android/www/index.html), where the QR scan is the person's own tap.
 *
 * @param link - The deep link as the app received it.
 * @param go - Switches to the checked server; called only after the tap.
 * @returns True when a card was shown, false when the link was refused or is not a server link.
 */
export function confirmServerLink(link: string, go: (server: string) => void): boolean {
  const r = serverFromDeepLink(link);
  if (!r.ok) return false;
  const he = getLocale() === "he";
  document.getElementById("kesher-server-link")?.remove();
  const veil = document.createElement("div");
  veil.id = "kesher-server-link";
  veil.setAttribute("role", "alertdialog");
  veil.setAttribute("aria-modal", "true");
  veil.dir = he ? "rtl" : "ltr";
  veil.style.cssText = "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box;background:rgba(0,0,0,.6)";
  const box = document.createElement("div");
  box.style.cssText = "box-sizing:border-box;width:100%;max-width:420px;max-height:100%;overflow:auto;padding:20px;border-radius:14px;background:var(--panel,#1b1b1f);color:var(--text,#fff);font:15px/1.5 system-ui,sans-serif;overflow-wrap:anywhere";
  const title = document.createElement("h2");
  title.textContent = serverLinkText("title", he);
  title.style.cssText = "margin:0 0 8px;font-size:18px";
  const body = document.createElement("p");
  body.textContent = serverLinkText("body", he, r.host);
  body.style.cssText = "margin:0 0 16px";
  const row = document.createElement("div");
  row.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end";
  const button = (label: string, onTap: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.style.cssText = "min-height:44px;padding:0 16px;border-radius:10px;border:1px solid currentColor;background:transparent;color:inherit;font:inherit";
    b.onclick = onTap;
    return b;
  };
  const cancel = button(serverLinkText("cancel", he), () => veil.remove());
  const connect = button(serverLinkText("connect", he), () => {
    veil.remove();
    go(r.server);
  });
  row.append(cancel, connect);
  box.append(title, body, row);
  veil.append(box);
  document.body.append(veil);
  // The safe choice has the focus: an accidental Enter does not switch computers.
  cancel.focus();
  return true;
}
