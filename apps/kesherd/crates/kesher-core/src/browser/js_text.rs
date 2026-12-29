//! The JavaScript the browser tools run in a page, as `cdp.ts` and `takeover.ts` write it.

/// Chooses options of a `<select>`.
pub(crate) const CHOOSE: &str = r#"function (wanted) {
          const want = wanted.map((w) => String(w).trim().toLowerCase());
          let any = false;
          for (const o of this.options) {
            const hit = want.includes(o.value.toLowerCase()) || want.includes(o.label.trim().toLowerCase());
            if (this.multiple) o.selected = hit; else if (hit && !any) { o.selected = true; any = true; }
          }
          this.dispatchEvent(new Event("input", { bubbles: true }));
          this.dispatchEvent(new Event("change", { bubbles: true }));
          return [...this.selectedOptions].map((o) => o.label);
        }"#;
/// Describes one element.
pub(crate) const DESCRIBE: &str = r#"function (names, secretField) {
        let el = this.nodeType === 1 ? this : this.parentElement;
        if (!el) return null;
        const secret = /pass|token|secret|csrf|auth|session|key|otp|card|cvv|cvc/i;
        const pw = secretField || (el.tagName === "INPUT" && /password/i.test(el.type || ""));
        const attributes = {};
        for (const a of el.attributes) attributes[a.name] = (secret.test(a.name) || (pw && a.name === "value")) ? "(hidden)" : a.value.slice(0, 300);
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const styles = {};
        for (const n of names) { const v = cs.getPropertyValue(n); if (v && v !== "none" && v !== "normal" && v !== "auto" && v !== "0px") styles[n] = v; }
        const clipsX = cs.overflowX !== "visible" || cs.textOverflow === "ellipsis";
        const clipsY = cs.overflowY !== "visible";
        const cut = (clipsX && el.scrollWidth > el.clientWidth + 1) || (clipsY && el.scrollHeight > el.clientHeight + 1 && cs.overflowY !== "auto" && cs.overflowY !== "scroll");
        let html = el.outerHTML;
        if (pw) html = html.replace(/\svalue="[^"]*"/gi, ' value="(hidden)"');
        html = html.replace(/(\s(?:[\w-]*(?:pass|token|secret|csrf|auth|session|key|otp|card|cvv|cvc)[\w-]*)=")[^"]*"/gi, '$1(hidden)"');
        return { tag: el.tagName.toLowerCase(), attributes, box: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }, styles, text: pw ? "" : (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 300), html: html.slice(0, 1500), cut };
      }"#;
/// Focuses a field and selects what is in it.
pub(crate) const SELECT_ALL: &str = r#"function () { this.focus(); if (typeof this.select === 'function') this.select(); else if (this.isContentEditable) { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }"#;
/// The element with the keyboard focus.
pub(crate) const FOCUSED_ELEMENT: &str = r#"(() => { let e = document.activeElement; for (let i = 0; e && i < 20; i++) { let n = null; try { n = (e.shadowRoot && e.shadowRoot.activeElement) || (e.contentDocument && e.contentDocument.activeElement); } catch { n = null; } if (!n || n === e) break; e = n; } return e; })()"#;
/// Whether a button or link with a name is still shown: the text before the name (`controlProbe`).
pub(crate) const PROBE: &str = r#"((want) => {
  if (document.readyState !== "complete") return null;
  const norm = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
  const w = norm(want);
  const roots = [document];
  for (let i = 0; i < roots.length && i < 200; i++) {
    for (const e of roots[i].querySelectorAll("*")) {
      if (e.shadowRoot) roots.push(e.shadowRoot);
      if (!e.matches("button,a,input[type=submit],input[type=button],input[type=image],[role=button],[role=link],[role=menuitem]")) continue;
      if (!e.getClientRects().length) continue;
      if ([e.getAttribute("aria-label"), e.innerText, e.tagName === "INPUT" ? e.value : "", e.title, e.getAttribute("alt")].some((t) => norm(t).includes(w))) return true;
    }
  }
  return false;
})("#;
