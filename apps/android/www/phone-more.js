/* global window, localStorage, location */
// The More tab (design board PhoneRedesignMore): the computers, this phone's settings, and the way to every screen the
// old bottom bar and top bar led to.
import { el, hmRow, computers, probe } from "./phone-pc.js";

/** The row "name ... value" as one big button. @returns The button and a setter for its value. */
function link(name, value, onclick) {
  const v = el("span", { class: "hm-muted", dir: "auto" }, value);
  const b = el("button", { type: "button", class: "hm-link" }, el("span", { class: "hm-grow hm-title" }, name), v);
  b.addEventListener("click", () => void onclick(v));
  return b;
}

/**
 * Draws the More tab.
 *
 * @param root - The tab's element.
 * @param d - `T` (Hebrew, English), `he`, `parts` (what is on), `open(screen)` for the app's own screens,
 *   `checkUpdate()` (the line to show) and `version()`.
 */
export function renderMore(root, d) {
  const { T } = d;
  const go = (href) => () => { location.href = href; };
  const pcs = el("div", { class: "hm-card" });
  const list = computers();
  list.forEach((c, i) => {
    const pill = el("span", { class: "pill" }, "…");
    const b = el("button", { type: "button", class: "hm-plain" }, el("b", { class: "hm-grow", dir: "auto" }, c.name || T("מחשב", "Computer")), pill);
    b.addEventListener("click", go(`index.html?use=${i}`));
    pcs.append(b);
    void probe(c, d).then((base) => {
      pill.textContent = base ? T("● מחובר", "● Connected") : T("○ כבוי", "○ Off");
      pill.classList.toggle("good", !!base);
    });
  });
  const pair = el("button", { type: "button" }, T("+ צימוד מחשב (קוד QR)", "+ Pair a computer (QR code)"));
  pair.addEventListener("click", go("index.html?switch=1"));
  pcs.append(pair);

  const notifications = link(T("התראות", "Notifications"), "›", go("index.html?switch=1&show=notify"));
  void window.Capacitor?.Plugins?.KesherNotify?.status?.().then((s) => {
    notifications.lastChild.textContent = s?.permission && s?.live ? T("פועל", "On") : T("כבוי", "Off");
  }, () => undefined);

  const LLM = window.Capacitor?.Plugins?.KesherLlm;
  let lock;
  if (LLM?.lockState) {
    let on = false;
    const paint = async () => {
      const st = await LLM.lockState().catch(() => ({ on: false, available: false }));
      on = !!st.on;
      lock.disabled = !st.available;
      lock.setAttribute("aria-pressed", String(on));
      lock.lastChild.textContent = !st.available ? T("צריך נעילת מסך", "Needs a screen lock") : on ? T("פועל", "On") : T("כבוי", "Off");
    };
    lock = link(T("נעילת האפליקציה", "App lock"), "", async () => {
      // Turning it on or off needs the lock itself first, so someone else holding the phone cannot turn it off.
      try { await LLM.unlock(); await LLM.setLock({ on: !on }); } catch { /* cancelled */ }
      await paint();
    });
    void paint();
  }

  const updates = link(T("עדכונים", "Updates"), d.version(), async (v) => {
    v.textContent = T("בודק…", "Checking…");
    v.textContent = await d.checkUpdate().catch((e) => T("הבדיקה נכשלה: ", "The check failed: ") + (e?.message || e));
  });

  root.replaceChildren(
    el("h2", { class: "hm-h" }, T("מחשבים", "Computers")),
    pcs,
    el("h2", { class: "hm-h" }, T("הטלפון הזה", "This phone")),
    ...hmRow(
      link(T("לוח המחשב", "PC board"), "›", go("hub-board.html")),
      notifications,
      link(T("שעון", "Watch"), "›", go(`index.html?open=${encodeURIComponent("#/settings/watch")}`)),
      lock,
      d.parts.study && link(T("לימודים", "Study"), "›", () => d.open("study")),
      d.parts.health && link(T("בריאות הטלפון", "Phone health"), "›", () => d.open("health")),
      link(T("שפה", "Language"), d.he ? "עברית" : "English", () => { localStorage.setItem("lang", d.he ? "en" : "he"); location.reload(); }),
      updates,
      link(T("יומן הטלפון", "Phone log"), "›", () => d.open("log")),
    ),
    el("h2", { class: "hm-h" }, T("עוד", "Everything else")),
    link(T("הגדרות", "Settings"), "›", () => d.open("settings")),
    link(T("כל הכלים", "All tools"), "›", () => d.open("tools")),
    link(T("ענן", "Cloud"), "›", go("cloud.html")),
    // drawer.js loads after this screen's script: looked up when pressed.
    link(T("תפריט צד", "Side menu"), "›", () => window.kesherDrawer?.open()),
  );
}
