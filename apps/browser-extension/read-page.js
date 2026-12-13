// "Ask about this page" and "Save to course": the page's main text, as Markdown, without menus, ads and footers, and
// its pictures shrunk to at most 1568 px on their long side (the cap Claude applies on its side anyway).
//
// How others do it (r-20261203-33): Firefox Reader View and most "chat with page" extensions run Mozilla's
// Readability (find the block with the most paragraph text, drop link-heavy and "sidebar/comment/ad" parts), then
// Turndown (HTML to Markdown) so the model sees headings, lists, links and code instead of flat innerText. KesherAI
// does the same with this small built-in version (no library: the extension stays dependency-free and nothing is
// downloaded). The model gets structure and a third to a half less noise; a page with no clear article falls back to
// the whole page's text, as before.
//
// `kesherReadPage` and `kesherShrinkImages` run INSIDE the page (chrome.scripting.executeScript `func`), so each must
// stay self-contained: no outside variables or helpers, everything defined inside it. They only read the page; they
// never change it. panel.js calls `kesherReadPage` for the text, then `kesherShrinkImages` with the picture URLs.

/**
 * Reads the page in front as an article.
 *
 * @param {number} [max] - Most characters of text and of the selection (default 20000).
 * @returns {{ title: string, url: string, text: string, selection: string, article: boolean, images: string[] }} The
 *   title, the address, the main text as Markdown (`article` true) or the whole page's text (`article` false), any
 *   selected text, and the URLs of the pictures to send along (shrunk by `kesherShrinkImages`).
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- used by panel.js (a classic script loaded before it)
function kesherReadPage(max) {
  const LIMIT = typeof max === "number" && max > 0 ? max : 20000;
  const SKIP = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "SVG", "CANVAS", "IFRAME", "OBJECT", "EMBED", "NAV", "ASIDE", "FOOTER", "FORM", "BUTTON", "INPUT", "SELECT", "TEXTAREA", "DIALOG", "VIDEO", "AUDIO"]);
  const BAD = /(^|[\s_-])(ad|ads|advert|banner|breadcrumbs?|comments?|cookie|consent|footer|footnotes?|header|masthead|menu|modal|nav|newsletter|outbrain|popup|promo|related|share|sharing|sidebar|social|sponsor(ed)?|subscribe|taboola|tags|toolbar|widget)([\s_-]|$)/i;
  const GOOD = /(^|[\s_-])(article|body|content|entry|main|page|post|story|text|blog)([\s_-]|$)/i;
  const tagOf = (el) => String(el.tagName || "").toUpperCase();
  const labelOf = (el) => `${typeof el.className === "string" ? el.className : ""} ${el.id || ""} ${el.getAttribute("role") || ""}`;
  const hidden = (el) => el.hidden || el.getAttribute("aria-hidden") === "true" || /display:\s*none|visibility:\s*hidden/i.test(el.getAttribute("style") || "");
  const words = (el) => (el.textContent || "").replace(/\s+/g, " ").trim();
  const linkDensity = (el) => {
    const all = words(el).length || 1;
    let inLinks = 0;
    for (const a of el.querySelectorAll("a")) inLinks += words(a).length;
    return inLinks / all;
  };

  // 1. The candidate: a semantic article/main with enough text, else the block that gathers the most paragraph text.
  let root = null;
  for (const sel of ["article", "main", "[role=main]", "[itemprop=articleBody]"]) {
    const found = [...document.querySelectorAll(sel)].filter((el) => !hidden(el)).sort((a, b) => words(b).length - words(a).length)[0];
    if (found && words(found).length > 500) {
      root = found;
      break;
    }
  }
  if (!root) {
    const scores = new Map();
    const add = (el, s) => el && el !== document.documentElement && scores.set(el, (scores.get(el) || 0) + s);
    for (const p of document.querySelectorAll("p, pre, td, blockquote, li")) {
      const t = words(p);
      if (t.length < 25) continue;
      const s = 1 + (t.match(/[,،]/g) || []).length + Math.min(Math.floor(t.length / 100), 3);
      add(p.parentElement, s);
      add(p.parentElement && p.parentElement.parentElement, s / 2);
    }
    let best = 0;
    for (const [el, s] of scores) {
      const label = labelOf(el);
      const score = (s + (GOOD.test(label) ? 25 : 0) - (BAD.test(label) ? 25 : 0)) * (1 - linkDensity(el));
      if (score > best) {
        best = score;
        root = el;
      }
    }
    if (root && words(root).length < 250) root = null;
  }

  // 2. Markdown from the candidate, leaving out hidden parts, page furniture and link lists.
  const abs = (href) => {
    try {
      const u = new URL(href, location.href);
      return /^https?:$/.test(u.protocol) ? u.href : "";
    } catch {
      return "";
    }
  };
  const inline = (s) => s.replace(/\s+/g, " ");
  // "<b>warm </b>spot" → "**warm** spot": the marks go around the words, the spaces stay outside.
  const wrap = (s, mark) => (s.trim() ? `${/^\s/.test(s) ? " " : ""}${mark}${s.trim()}${mark}${/\s$/.test(s) ? " " : ""}` : s);
  const md = (node, ctx) => {
    if (node.nodeType === 3) return ctx.pre ? node.nodeValue : inline(node.nodeValue);
    if (node.nodeType !== 1) return "";
    const el = node;
    const tag = tagOf(el);
    if (SKIP.has(tag) || hidden(el)) return "";
    if (el !== root && /^(DIV|SECTION|UL|OL|TABLE|HEADER)$/.test(tag) && BAD.test(labelOf(el)) && linkDensity(el) > 0.3) return "";
    const kids = (c = ctx) => [...el.childNodes].map((n) => md(n, c)).join("");
    switch (tag) {
      case "H1": case "H2": case "H3": case "H4": case "H5": case "H6": {
        const t = kids().trim();
        return t ? `\n\n${"#".repeat(Number(tag[1]))} ${t}\n\n` : "";
      }
      case "P": case "DIV": case "SECTION": case "ARTICLE": case "MAIN": case "HEADER": case "FIGURE": case "FIGCAPTION": case "DL": case "DD": case "DT":
        return `\n\n${kids()}\n\n`;
      case "BR": return ctx.pre ? "\n" : "  \n";
      case "HR": return "\n\n---\n\n";
      case "STRONG": case "B": return wrap(kids(), "**");
      case "EM": case "I": return wrap(kids(), "_");
      case "CODE": return ctx.pre ? kids() : `\`${kids().trim()}\``;
      case "PRE": return `\n\n\`\`\`\n${kids({ ...ctx, pre: true }).replace(/\n+$/, "")}\n\`\`\`\n\n`;
      case "BLOCKQUOTE": return `\n\n${kids().trim().split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;
      case "A": {
        const t = kids().trim();
        const href = abs(el.getAttribute("href") || "");
        return t && href ? `[${t}](${href})` : t;
      }
      case "IMG": {
        const alt = (el.getAttribute("alt") || "").trim();
        return alt ? `[image: ${inline(alt)}]` : "";
      }
      case "UL": case "OL": {
        const depth = ctx.depth || 0;
        let n = 0;
        const items = [...el.children].filter((li) => tagOf(li) === "LI" && !hidden(li)).map((li) => {
          const body = [...li.childNodes].map((c) => md(c, { ...ctx, depth: depth + 1 })).join("").trim().replace(/\n{2,}/g, "\n");
          return body ? `${"  ".repeat(depth)}${tag === "OL" ? `${++n}.` : "-"} ${body}` : "";
        }).filter(Boolean);
        return items.length ? `\n\n${items.join("\n")}\n\n` : "";
      }
      case "TABLE": {
        const rows = [...el.querySelectorAll("tr")].map((tr) => [...tr.children].map((c) => inline(md(c, ctx)).trim().replace(/\|/g, "\\|")));
        if (!rows.length) return "";
        const cols = Math.max(...rows.map((r) => r.length));
        const line = (r) => `| ${Array.from({ length: cols }, (_, i) => r[i] || "").join(" | ")} |`;
        return `\n\n${[line(rows[0]), line(Array(cols).fill("---")), ...rows.slice(1).map(line)].join("\n")}\n\n`;
      }
      default:
        return kids();
    }
  };

  const selection = String(window.getSelection ? window.getSelection() : "").slice(0, LIMIT);
  // The pictures to send with the text, from the same block the text came from: their URLs, in document order. A
  // picture already loaded is checked here (an icon is dropped); one still waiting for lazy loading has no size yet,
  // so kesherShrinkImages checks it when it shrinks. At most 10 are offered; at most 6 survive the shrinking.
  const seen = new Set();
  const images = [];
  for (const el of (root || document.body || document).querySelectorAll("img")) {
    if (images.length >= 10) break;
    const src = el.currentSrc || el.src;
    if (!src || seen.has(src)) continue;
    if (el.complete && el.naturalWidth && Math.max(el.naturalWidth, el.naturalHeight) < 240) continue;
    seen.add(src);
    images.push(src);
  }
  const base = { title: document.title, url: location.href, selection, images };
  if (root) {
    // Spaces left around block breaks are tidied outside code blocks only (odd parts of the split are code).
    const text = md(root, {})
      .split(/(\n```\n[\s\S]*?\n```\n)/)
      .map((part, i) => (i % 2 ? part : part.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+(?=[^-\d\s|>])/g, "\n").replace(/\n{3,}/g, "\n\n")))
      .join("")
      .replace(/\n{3,}(?=```\n)|(?<=\n```)\n{3,}/g, "\n\n")
      .trim();
    if (text.length >= 200) return { ...base, text: text.slice(0, LIMIT), article: true };
  }
  return { ...base, text: ((document.body && document.body.innerText) || "").replace(/\n{3,}/g, "\n\n").slice(0, LIMIT), article: false };
}
