/* exported readPage, clickRef, typeRef */
/* eslint-disable @typescript-eslint/no-unused-vars -- used by background.js and the app's browser pane */
// KesherAI page helpers: run inside a page to read it and act on it. Used by the browser extension
// (background.js) and by the browser pane in the KesherAI app, so both read and act the same way.
// Never types into password, code or card fields, and never reads their values.

// Runs inside the page: its text, and numbered elements the agent can use.
function readPage(opts) {
  // Password, one-time-code and payment-card fields: never typed into, their values never read. The same rules as
  // packages/core/src/secret-fields.ts (secret-fields.test.ts checks both agree); kept inside each helper because the
  // extension runs each one on its own.
  const kesherSecretField = (el) => {
    const tag = el.tagName.toLowerCase();
    const at = (n) => el.getAttribute(n);
    const editable = at("contenteditable") !== null && /^(?:|true|plaintext-only)$/i.test(at("contenteditable"));
    if (!["input", "textarea", "select"].includes(tag) && !editable && (at("role") || "").toLowerCase() !== "textbox") return "";
    const type = (at("type") || "").toLowerCase();
    if (tag === "input" && ["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", "range", "color"].includes(type)) return "";
    if (type === "password") return "password";
    const auto = (at("autocomplete") || "").toLowerCase();
    if (/(?:^|\s)(?:current-password|new-password)(?:\s|$)/.test(auto)) return "password";
    if (/(?:^|\s)one-time-code(?:\s|$)/.test(auto)) return "otp";
    if (/(?:^|\s)cc-(?:number|csc|exp|exp-month|exp-year)(?:\s|$)/.test(auto)) return "card";
    const labels = el.labels ? [...el.labels].map((l) => l.textContent || "").join(" ") : "";
    const words = [at("name"), at("id"), at("aria-label"), at("placeholder"), at("data-testid"), labels].filter(Boolean).join(" ");
    if (/card.?(?:num|no\b|number)|credit.?card|(?:^|[^a-z])cc.?(?:num|number)|cvv|cvc|cvn|\bcsc\b|card.?(?:code|verification|security)|card.?exp|exp(?:iry|iration)?.?(?:date|month|year)|\bmm\s*\/\s*yy|מספר.?(?:ה)?כרטיס|כרטיס.?אשראי|תוקף.?(?:ה)?כרטיס|קוד.?(?:ה)?אבטחה|ספרות.?(?:ה)?אבטחה/i.test(words)) return "card";
    if (/passw|passwd|(?:^|[^a-z])pwd(?:[^a-z]|$)|pass.?code|pass.?phrase|סיסמ/i.test(words)) return "password";
    if (/one.?time.?(?:code|pass)|(?:^|[^a-z])otp(?:[^a-z]|$)|verification.?code|2fa|mfa.?code|קוד.?(?:חד.?פעמי|אימות)/i.test(words)) return "otp";
    return "";
  };
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none"; };
  const els = [...document.querySelectorAll('a[href], button, input, textarea, select, [role="button"], [role="link"], [role="checkbox"], [role="tab"], [contenteditable="true"]')].filter(visible).slice(0, 300);
  let n = 0;
  const lines = [];
  for (const el of els) {
    n++;
    el.setAttribute("data-kesher-ref", String(n));
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute("type") || "";
    const secret = kesherSecretField(el);
    // A secret field is named by its kind only: no value, no placeholder that could echo it.
    const label = secret ? `${secret === "card" ? "card number or code" : secret === "otp" ? "one-time code" : "password"} (hidden)` : (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("placeholder") || el.getAttribute("title") || el.getAttribute("name") || "").replace(/\s+/g, " ").trim().slice(0, 80);
    const kind = tag === "a" ? "link" : tag === "input" ? `field${type ? ` (${type})` : ""}` : tag === "textarea" ? "text box" : tag === "select" ? "list" : el.getAttribute("role") || tag;
    lines.push(`${n}: ${kind} "${label}"${tag === "a" ? ` → ${el.href.slice(0, 120)}` : ""}`);
  }
  const selection = String(window.getSelection?.() || "").trim().slice(0, 20000);
  // `{ text: false }`: the controls only (a caller that reads the text its own way skips the whole page's layout text).
  const text = opts && opts.text === false ? "" : (document.body?.innerText || "").replace(/\n{3,}/g, "\n\n").slice(0, 20000);
  return { url: location.href, title: document.title, text, elements: lines, ...(selection ? { selection } : {}) };
}

function clickRef(ref) {
  const el = document.querySelector(`[data-kesher-ref="${ref}"]`);
  if (!el) return { error: "That element is gone; read the page again." };
  el.scrollIntoView({ block: "center" });
  el.click();
  return true;
}

function typeRef(ref, text, submit) {
  // Password, one-time-code and payment-card fields: never typed into, their values never read. The same rules as
  // packages/core/src/secret-fields.ts (secret-fields.test.ts checks both agree); kept inside each helper because the
  // extension runs each one on its own.
  const kesherSecretField = (el) => {
    const tag = el.tagName.toLowerCase();
    const at = (n) => el.getAttribute(n);
    const editable = at("contenteditable") !== null && /^(?:|true|plaintext-only)$/i.test(at("contenteditable"));
    if (!["input", "textarea", "select"].includes(tag) && !editable && (at("role") || "").toLowerCase() !== "textbox") return "";
    const type = (at("type") || "").toLowerCase();
    if (tag === "input" && ["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", "range", "color"].includes(type)) return "";
    if (type === "password") return "password";
    const auto = (at("autocomplete") || "").toLowerCase();
    if (/(?:^|\s)(?:current-password|new-password)(?:\s|$)/.test(auto)) return "password";
    if (/(?:^|\s)one-time-code(?:\s|$)/.test(auto)) return "otp";
    if (/(?:^|\s)cc-(?:number|csc|exp|exp-month|exp-year)(?:\s|$)/.test(auto)) return "card";
    const labels = el.labels ? [...el.labels].map((l) => l.textContent || "").join(" ") : "";
    const words = [at("name"), at("id"), at("aria-label"), at("placeholder"), at("data-testid"), labels].filter(Boolean).join(" ");
    if (/card.?(?:num|no\b|number)|credit.?card|(?:^|[^a-z])cc.?(?:num|number)|cvv|cvc|cvn|\bcsc\b|card.?(?:code|verification|security)|card.?exp|exp(?:iry|iration)?.?(?:date|month|year)|\bmm\s*\/\s*yy|מספר.?(?:ה)?כרטיס|כרטיס.?אשראי|תוקף.?(?:ה)?כרטיס|קוד.?(?:ה)?אבטחה|ספרות.?(?:ה)?אבטחה/i.test(words)) return "card";
    if (/passw|passwd|(?:^|[^a-z])pwd(?:[^a-z]|$)|pass.?code|pass.?phrase|סיסמ/i.test(words)) return "password";
    if (/one.?time.?(?:code|pass)|(?:^|[^a-z])otp(?:[^a-z]|$)|verification.?code|2fa|mfa.?code|קוד.?(?:חד.?פעמי|אימות)/i.test(words)) return "otp";
    return "";
  };
  const el = document.querySelector(`[data-kesher-ref="${ref}"]`);
  if (!el) return { error: "That element is gone; read the page again." };
  const secret = kesherSecretField(el);
  if (secret) return { error: `Refused: this is ${secret === "card" ? "a payment-card field (card number, CVV/CVC or expiry)" : secret === "otp" ? "a one-time code field" : "a password field"}. KesherAI never types into, fills or changes password, code or card fields; ask the user to do it themselves.` };
  el.focus();
  if (el.isContentEditable) {
    document.execCommand("selectAll", false);
    document.execCommand("insertText", false, text);
  } else {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (submit) {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    if (el.form) { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); }
  }
  return true;
}
