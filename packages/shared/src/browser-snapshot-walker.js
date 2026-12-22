// @ts-nocheck
/**
 * CSP-safe, zero-dependency DOM + ARIA walker for WKWebView / Android WebView.
 * Returns a KesherPageSnapshot-shaped object. Designed to be injected via
 * evaluateJavaScript / evaluateJavascript as a self-contained IIFE that
 * assigns `collectKesherSnapshot` onto the global scope of the execution
 * context (window in a browser, sandbox in Node/vm).
 */
(function defineKesherWalker(global) {
  const uidMap = new WeakMap();
  let nextUid = 1;

  function assignUid(node) {
    let id = uidMap.get(node);
    if (!id) {
      id = "e" + String(nextUid++);
      uidMap.set(node, id);
    }
    return id;
  }

  function isVisibleStyle(el) {
    const style = getComputedStyle(el);
    if (style.display === "none") return false;
    if (style.visibility === "hidden") return false;
    if (Number(style.opacity) === 0) return false;
    return true;
  }

  function hasArea(rect) {
    return rect.width > 0 && rect.height > 0;
  }

  function isOccluded(el, rect) {
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const top = document.elementFromPoint(cx, cy);
    if (!top) return true;
    if (top === el || el.contains(top)) return false;
    let cur = top;
    while (cur && cur !== document.documentElement) {
      if (cur === el) return false;
      cur = cur.parentElement;
    }
    return true;
  }

  function textOf(el) {
    const direct = [];
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        const t = (node.textContent || "").trim();
        if (t) direct.push(t);
      }
    }
    return direct.join(" ").slice(0, 200);
  }

  function accessibleName(el) {
    if (el.hasAttribute("aria-label")) return (el.getAttribute("aria-label") || "").trim();
    if (el.hasAttribute("aria-labelledby")) {
      const ids = (el.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
      const parts = ids
        .map((id) => {
          const ref = document.getElementById(id);
          return ref ? (ref.textContent || "").trim() : "";
        })
        .filter(Boolean);
      if (parts.length) return parts.join(" ").slice(0, 200);
    }
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const id = el.id;
      if (id) {
        const label = document.querySelector('label[for="' + CSS.escape(id) + '"]');
        if (label) return (label.textContent || "").trim().slice(0, 200);
      }
      if (el.hasAttribute("placeholder")) return (el.getAttribute("placeholder") || "").trim();
    }
    if (tag === "img" && el.hasAttribute("alt")) return (el.getAttribute("alt") || "").trim();
    if (el.hasAttribute("title")) return (el.getAttribute("title") || "").trim();
    return textOf(el).slice(0, 200);
  }

  function roleOf(el) {
    if (el.hasAttribute("role")) return (el.getAttribute("role") || "").toLowerCase();
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "input") {
      const type = (el.getAttribute("type") || "text").toLowerCase();
      if (type === "checkbox") return "checkbox";
      if (type === "radio") return "radio";
      if (type === "submit" || type === "button" || type === "reset") return "button";
      return "textbox";
    }
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    if (tag === "img") return "img";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (tag === "nav") return "navigation";
    if (tag === "main") return "main";
    if (tag === "header") return "banner";
    if (tag === "footer") return "contentinfo";
    return tag || "unknown";
  }

  function interactiveOrSemantic(el) {
    const tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (["a", "button", "input", "textarea", "select", "details", "summary"].includes(tag)) return true;
    if (el.hasAttribute("role")) return true;
    if (el.hasAttribute("tabindex")) return true;
    if (el.hasAttribute("onclick") || el.hasAttribute("onmousedown") || el.hasAttribute("onmouseup")) return true;
    if (/^(nav|main|header|footer|section|article|aside|h[1-6]|form|fieldset|legend|table)$/i.test(tag)) return true;
    return false;
  }

  /**
   * Recursively traverse an open shadow root and collect snapshot nodes for
   * its children. Exposed separately so native hosts can call it directly
   * when they already hold a ShadowRoot reference.
   */
  function traverseShadowDOM(shadowRoot, viewport) {
    const out = [];
    if (!shadowRoot || typeof shadowRoot.children === "undefined") return out;
    for (const child of shadowRoot.children) {
      const node = walkNode(child, viewport);
      if (node) out.push(node);
    }
    return out;
  }

  function walkNode(node, viewport) {
    if (!(node instanceof HTMLElement)) return null;
    if (!isVisibleStyle(node)) return null;
    const rect = node.getBoundingClientRect();
    if (!hasArea(rect)) return null;

    const bbox = [Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height)];
    const visible =
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < viewport.height &&
      rect.left < viewport.width &&
      !isOccluded(node, rect);

    const children = [];
    if (node.shadowRoot) {
      const shadowChildren = traverseShadowDOM(node.shadowRoot, viewport);
      for (const c of shadowChildren) children.push(c);
    }
    for (const child of node.children) {
      const c = walkNode(child, viewport);
      if (c) children.push(c);
    }

    if (!interactiveOrSemantic(node) && children.length === 0) return null;

    const role = roleOf(node);
    const name = accessibleName(node);
    const out = {
      uid: assignUid(node),
      role,
      name,
      visible,
      bbox,
      children,
    };

    const tag = node.tagName ? node.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const val = node.value;
      if (val != null && val !== "") out.value = String(val).slice(0, 200);
    }
    if (node.hasAttribute("aria-checked")) out.checked = node.getAttribute("aria-checked") === "true";
    else if (tag === "input" && (node.type === "checkbox" || node.type === "radio")) {
      out.checked = Boolean(node.checked);
    }
    if (node.hasAttribute("aria-expanded")) out.expanded = node.getAttribute("aria-expanded") === "true";
    if (node.hasAttribute("aria-disabled")) out.disabled = node.getAttribute("aria-disabled") === "true";
    else if ("disabled" in node) out.disabled = Boolean(node.disabled);

    return out;
  }

  function collectKesherSnapshot() {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const roots = [];
    if (document.body) {
      const tree = walkNode(document.body, viewport);
      if (tree) roots.push(tree);
    }
    return {
      meta: {
        url: location.href,
        viewport,
        scroll: {
          x: window.scrollX,
          y: window.scrollY,
          height: document.documentElement ? document.documentElement.scrollHeight : 0,
        },
      },
      tree: roots,
    };
  }

  global.collectKesherSnapshot = collectKesherSnapshot;
  global.traverseShadowDOM = traverseShadowDOM;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);