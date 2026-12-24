/* global window, document, localStorage, location, setTimeout, setInterval, clearInterval, URL */
// The Home tab (design boards PhoneRedesignHome and PhoneRedesignOffline): the computer with what can be done on it,
// what waits for an answer there, and what works on the phone. While the computer is off, what still works here.
import { el, computers, probe } from "./phone-pc.js";

/** When each computer last answered this phone (token → ms). */
const SEEN = "kesherai-pc-seen";
const readJson = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key) || "") || fallback; } catch { return fallback; } };

/** The computer Home is about: the one used last (the same one `index.html?open=` opens), or the saved link. */
function mainComputer() {
  const list = computers();
  if (list.length) {
    const c = [...list].sort((a, b) => String(b.lastUsed || "").localeCompare(String(a.lastUsed || "")))[0];
    return { ...c, index: list.indexOf(list.find((x) => x.token === c.token)) };
  }
  try {
    const u = new URL(localStorage.getItem("kesherai-server") || "");
    return { token: u.searchParams.get("token") || "", links: [u.origin], name: u.hostname, index: -1 };
  } catch {
    return null;
  }
}

/** Study cards due now, over every course on the phone. */
const dueCards = () => (readJson("kesherai-study", {}).courses ?? []).reduce((n, course) => n + (course.cards ?? []).filter((k) => !k.due || Date.parse(k.due) <= Date.now()).length, 0);

let turn = 0;
let timer;

/**
 * Draws Home and, while it is on screen, asks the computer again every 15 seconds.
 *
 * @param root - The element for Home's body.
 * @param d - `T` (Hebrew, English), `he`, `getJson`, `postJson`, `parts` (what is on), `open(screen)`,
 *   `nano()` (whether the phone's built-in model is ready) and `pill(text, kind)` (the pill in the top bar).
 */
export function renderHome(root, d) {
  const { T } = d;
  const mine = ++turn;
  clearInterval(timer);
  const current = () => mine === turn;
  const go = (href) => () => { location.href = href; };
  const button = (label, onclick, cls = "") => {
    const b = el("button", { type: "button", ...(cls ? { class: cls } : {}) }, label);
    b.addEventListener("click", () => void onclick(b));
    return b;
  };
  const when = new Intl.RelativeTimeFormat(d.he ? "he" : "en", { numeric: "auto", style: "short" });
  const ago = (ms) => {
    const min = Math.round((ms - Date.now()) / 60000);
    return Math.abs(min) < 60 ? when.format(min, "minute") : Math.abs(min) < 1440 ? when.format(Math.round(min / 60), "hour") : when.format(Math.round(min / 1440), "day");
  };
  const heading = (text) => el("h2", { class: "hm-h" }, text);
  const c = mainComputer();

  /** What works on this phone with no computer. */
  function offline() {
    const rows = [heading(c ? T("עובד עכשיו בלי המחשב", "Works now without the computer") : T("בטלפון עצמו", "On this phone"))];
    const ready = el("span", { class: "pill good" }, "✓ Gemini Nano");
    ready.hidden = true;
    void d.nano().then((yes) => { ready.hidden = !yes; }, () => undefined);
    rows.push(el("div", { class: "hm-card" },
      el("div", { class: "hm-row" }, el("b", { class: "hm-grow hm-title" }, T("צ׳אט בטלפון", "Chat on the phone")), ready),
      button(T("פתח צ׳אט", "Open chat"), go("local.html?chat=1"), c ? "primary" : "")));
    const add = (name, note, screen) => {
      const b = button("", () => d.open(screen), "hm-link");
      b.append(el("span", { class: "hm-grow hm-title" }, name), el("span", { class: "hm-muted" }, note));
      rows.push(b);
    };
    const due = dueCards();
    if (d.parts.study) add(T("לימודים", "Study"), due ? T(`${due} כרטיסיות לחזרה`, `${due} cards to review`) : "›", "study");
    if (d.parts.voice) add(T("קול ותרגום", "Voice and translate"), T("במכשיר", "on device"), "voice");
    return rows;
  }

  if (!c) {
    d.pill(T("○ בטלפון", "○ On the phone"), "");
    root.replaceChildren(
      el("div", { class: "hm-card idle" },
        el("b", { class: "hm-title" }, T("עוד לא צומד מחשב", "No computer paired yet")),
        el("p", { class: "hm-muted" }, T("מודלים גדולים, קוד וסריקות צריכים את המחשב.", "Big models, code and scans need the computer.")),
        button(T("צימוד מחשב", "Pair a computer"), go("index.html?switch=1"), "primary")),
      ...offline(),
    );
    return;
  }

  const name = () => el("b", { class: "hm-title", dir: "auto" }, c.name || T("מחשב", "Computer"));
  const openPc = (hash) => go(`index.html?open=${encodeURIComponent(hash)}`);
  let shown = "";

  async function wake(note) {
    const plugin = window.Capacitor?.Plugins?.WakeOnLan;
    if (!plugin) return;
    note.textContent = T("שולח בקשת הערה ומחכה למחשב (עד דקה)…", "Sent a wake-up and waiting for the computer (up to a minute)…");
    for (let i = 0; i < 20 && current() && !root.closest("[hidden]"); i++) {
      if (i % 3 === 0) await plugin.wake({ mac: c.wake, broadcast: c.bcast || undefined }).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 3000));
      if (await probe(c, d)) return refresh();
    }
    note.textContent = T("המחשב לא התעורר.", "The computer did not wake.");
  }

  function drawOffline() {
    d.pill(T("○ אין גישה למחשב", "○ Computer unreachable"), "warn");
    const seen = Math.max(readJson(SEEN, {})[c.token] || 0, Date.parse(c.lastUsed) || 0);
    const last = seen ? new Date(seen).toLocaleString(d.he ? "he-IL" : "en-GB", { dateStyle: "short", timeStyle: "short" }) : "";
    const note = el("p", { class: "hm-muted", "aria-live": "polite" },
      last ? T(`נראה לאחרונה: ${last}. הצ׳אט בטלפון עובד גם בלעדיו.`, `Last seen ${last}. Chat on the phone works without it.`) : T("הצ׳אט בטלפון עובד גם בלעדיו.", "Chat on the phone works without it."));
    const why = globalThis.KesherWhy && button(T("למה לא?", "Why not?"), () => globalThis.KesherWhy.explain(c, { auto: false, onRetry: refresh, ...(c.wake ? { onWake: () => wake(note) } : {}) }));
    const up = c.wake && button(T("הער את המחשב", "Wake the computer"), () => wake(note));
    root.replaceChildren(
      el("div", { class: "hm-card idle" }, name(), note,
        button(T("נסה שוב", "Try again"), () => { checking(); return refresh(); }, "primary"),
        (up || why) && el("div", { class: up && why ? "hm-two" : "hm-row" }, up, why)),
      ...offline(),
    );
  }

  function approvalCard(a, base) {
    const error = el("p", { class: "hm-muted", role: "status" });
    const answer = (decision) => async (b) => {
      const both = b.parentElement.querySelectorAll("button");
      both.forEach((x) => (x.disabled = true));
      const r = await d.postJson(`${base}/api/inbox/answer`, { Authorization: `Bearer ${c.token}` }, { kind: a.kind, conversationId: a.conversationId, requestId: a.requestId, decision }).catch((e) => ({ status: 0, data: { error: e?.message || String(e) } }));
      if (r.status >= 200 && r.status < 300) { shown = ""; return refresh(); }
      error.textContent = r.data?.error || T("המחשב לא ענה.", "The computer did not answer.");
      both.forEach((x) => (x.disabled = false));
    };
    return el("div", { class: "hm-card warn" },
      el("b", { class: "hm-title", dir: "auto" }, `${T("אישור", "Approve")}: ${a.purpose || a.reason || a.tool}`),
      el("span", { class: "hm-muted" }, el("bdi", {}, a.title || T("צ׳אט", "Chat")), ` · ${ago(Date.parse(a.at) || Date.now())}`),
      a.preview && el("pre", { class: "hm-pre", dir: "ltr" }, a.preview),
      el("div", { class: "hm-two" }, button(T("אשר", "Allow"), answer("allow"), "primary"), button(T("דחה", "Deny"), answer("deny"))),
      error);
  }

  function drawOnline(base, status, approvals, questions) {
    const route = globalThis.kesherPath?.linkRoute?.(base);
    const via = route === "tailscale" ? "Tailscale" : route === "relay" ? T("דרך האינטרנט", "over the internet") : T("ברשת הביתית", "home network");
    d.pill(`● ${T("מחובר", "Connected")} · ${via}`, "good");
    const card = status?.cards?.[0];
    const stats = status
      ? [card && T(`כרטיס מסך ${Math.round(card.util)}%`, `GPU ${Math.round(card.util)}%`), card?.temp && `${Math.round(card.temp)}°`, status.model ? T("מודל אחד טעון", "1 model loaded") : T("אין מודל טעון", "no model loaded")].filter(Boolean).join(" · ")
      : "";
    const waiting = approvals.length + questions.length;
    root.replaceChildren(
      el("div", { class: "hm-card good" }, name(), stats && el("span", { class: "hm-muted" }, stats),
        button(T("פתח את KesherAI של המחשב", "Open KesherAI on the computer"), go(c.index >= 0 ? `index.html?use=${c.index}` : "index.html"), "primary"),
        el("div", { class: "hm-two" }, button(T("שליטה מרחוק", "Remote control"), openPc("#/remote")), button(T("בריאות המחשב", "PC health"), openPc("#/health")))),
      ...(waiting ? [heading(T(`מחכה לך · ${waiting}`, `Waiting for you · ${waiting}`))] : []),
      ...approvals.map((a) => approvalCard(a, base)),
      ...questions.map((q) => {
        const b = button("", openPc(q.link), "hm-link");
        b.append(el("span", { class: "hm-grow" }, el("b", { class: "hm-title", dir: "auto" }, `${T("שאלה", "Question")}: ${q.title || T("צ׳אט", "Chat")}`), document.createElement("br"), el("span", { class: "hm-muted" }, q.since ? ago(q.since) : "")));
        return b;
      }),
      heading(T("בטלפון עצמו", "On this phone")),
      el("div", { class: "hm-three" },
        d.parts.voice && button(`🎙 ${T("שיחה קולית", "Voice")}`, go("local.html?new=1&live=1")),
        d.parts.voice && button(`文 ${T("תרגום", "Translate")}`, () => d.open("translate")),
        button(`✎ ${T("רעיון", "Idea")}`, openPc("#/ideas"))),
    );
  }

  function checking() {
    shown = "";
    d.pill("…", "");
    root.replaceChildren(el("div", { class: "hm-card idle" }, name(), el("p", { class: "hm-muted", role: "status" }, T("בודק את המחשב…", "Checking the computer…"))), ...offline());
  }

  async function refresh() {
    const base = await probe(c, d);
    if (!current()) return;
    if (!base) {
      if (shown !== "off") { shown = "off"; drawOffline(); }
      return;
    }
    localStorage.setItem(SEEN, JSON.stringify({ ...readJson(SEEN, {}), [c.token]: Date.now() }));
    const headers = { Authorization: `Bearer ${c.token}` };
    const get = (path) => d.getJson(`${base}${path}`, headers).catch(() => null);
    const [status, approvals, waits] = await Promise.all([get("/api/pc-status"), get("/api/approvals"), get("/api/inbox/waits")]);
    if (!current()) return;
    const asks = Array.isArray(approvals) ? approvals : [];
    const questions = (Array.isArray(waits) ? waits : []).filter((w) => w?.what === "question" && /^#\/c\/[\w-]{8,64}$/.test(w.link || ""));
    // Redrawn only when something a person sees changed, so a press is not lost under a redraw.
    const card = status?.cards?.[0];
    const next = JSON.stringify([base, Math.round((card?.util ?? 0) / 5), card?.temp, !!status?.model, asks.map((a) => a.requestId), questions.map((q) => q.link)]);
    if (next !== shown) { shown = next; drawOnline(base, status, asks, questions); }
  }

  // Drawn again (the Home tab, or once the model list loaded): what is there stays until the computer answers.
  if (!root.firstChild) checking();
  void refresh();
  timer = setInterval(() => {
    if (!current()) return;
    if (!root.closest("[hidden]") && document.visibilityState !== "hidden") void refresh();
  }, 15000);
}
