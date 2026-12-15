/**
 * Screen designs that Gemini sends to KesherAI through the hub's submit-only connector (docs/GEMINI_MCP.md, "Designs").
 *
 * The flow is the research one (research-submit.ts): a Gemini chat calls `kesher_submit_design` on the hub's Gemini
 * address; the hub checks the arguments here ({@link parseDesignSubmission}, which also sanitizes every page with
 * {@link sanitizeDesignHtml}), packs them ({@link packDesign}), seals the parts to the PC and queues them. The PC puts
 * them together ({@link unpackGeminiSubmission}), checks and sanitizes them again, saves them under its data folder
 * (design-proposals/) and renders each page to pictures in a locked-down browser page (JavaScript off, network blocked).
 *
 * Everything in a design is untrusted: the HTML is only ever shown as a picture or inside a sandboxed frame with a
 * Content-Security-Policy that loads nothing ({@link lockedPage}). Pure and runtime-neutral (the hub and the PC share it).
 */
import { parsePackedCode, type CodeSubmission } from "./code-agents.js";
import { packJson, parseResearchSubmission, RESEARCH_LIMITS, unpackJson, type ResearchSubmission } from "./research-submit.js";

/** Size limits of one design submission (the tool's schema says the same numbers). */
export const DESIGN_LIMITS = {
  /** The design's title (a design board's title is at most 160 characters too). */
  titleChars: 160,
  /** Which screen or feature it is for. */
  screenChars: 120,
  /** The designer's notes. */
  notesChars: 4000,
  /** All HTML of one submission (the page and its variants), in UTF-8 bytes. */
  htmlBytes: 300 * 1024,
  /** Extra variants in one call (each variant may also be its own call). */
  variants: 2,
  /** A variant's label. */
  labelChars: 60,
  /** The largest request body the hub reads on the Gemini address for a design, in characters. */
  bodyChars: 400 * 1024,
} as const;

/** One extra variant of a design. */
export interface DesignVariant {
  label: string;
  html: string;
  notes?: string;
}

/** One design submission, checked and sanitized (the tool's argument names). */
export interface DesignSubmission {
  title: string;
  screen: string;
  kind: "new" | "change";
  html: string;
  notes: string;
  variants?: DesignVariant[];
  /** The design task it answers (`kesher_next_design`'s id; design-agents.ts): the hub closes its lease, the PC links the proposal. */
  taskId?: string;
  /** The agent letter that did it (only for the hub's lease check; the PC ignores it). */
  agent?: string;
}

/** The MCP tool's input schema (JSON Schema), with the limits above. */
export const DESIGN_INPUT_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: `A short title for the design (up to ${DESIGN_LIMITS.titleChars} characters), e.g. "Research tab: designs list, variant A".`, maxLength: DESIGN_LIMITS.titleChars },
    screen: { type: "string", description: `The KesherAI screen or feature it is for (up to ${DESIGN_LIMITS.screenChars} characters).`, maxLength: DESIGN_LIMITS.screenChars },
    kind: { type: "string", enum: ["new", "change"], description: "new: a screen that does not exist yet; change: a new look for an existing screen." },
    html: {
      type: "string",
      description: `One self-contained HTML page (up to ${DESIGN_LIMITS.htmlBytes / 1024} KB with the variants): inline <style> only, no scripts, no external URLs (fonts, images and links from the web are removed; inline data:image is fine). It must work at 1280 px and at 390 px wide.`,
    },
    notes: { type: "string", description: `What the design does and why (up to ${DESIGN_LIMITS.notesChars} characters).`, maxLength: DESIGN_LIMITS.notesChars },
    task_id: { type: "string", description: "The design task's id from kesher_next_design (also in the title \"KesherAI-D#<id> …\"). Send it with every variant so KesherAI closes the task.", maxLength: 64 },
    agent: { type: "string", description: "The agent's letter, A to H, when the task came from kesher_next_design.", enum: ["A", "B", "C", "D", "E", "F", "G", "H"] },
    variants: {
      type: "array",
      description: `Optional: up to ${DESIGN_LIMITS.variants} more variants of the same screen, each {label, html, notes?}. Calling the tool once per variant works too.`,
      maxItems: DESIGN_LIMITS.variants,
      items: {
        type: "object",
        properties: { label: { type: "string", maxLength: DESIGN_LIMITS.labelChars }, html: { type: "string" }, notes: { type: "string", maxLength: DESIGN_LIMITS.notesChars } },
        required: ["label", "html"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "screen", "kind", "html", "notes"],
  additionalProperties: false,
} as const;

// ---- the sanitizer ----

/** Elements removed with everything inside them: they run code, embed other documents or hide raw markup. */
const DROP_WITH_BODY = new Set(["script", "iframe", "frame", "frameset", "object", "embed", "applet", "noscript", "noembed", "noframes", "template", "portal", "fencedframe", "xmp", "plaintext"]);
/** Elements removed on their own (their content, if any, stays): they load, redirect or re-base the page. */
const DROP_TAG = new Set(["link", "meta", "base", "param", "source", "track"]);
/** Attributes that hold an address (only `#…` and inline `data:image/…` stay). */
const URL_ATTRS = new Set(["src", "href", "xlink:href", "action", "formaction", "poster", "background", "data", "codebase", "cite", "longdesc", "manifest", "lowsrc", "dynsrc", "ping", "srcset", "imagesrcset"]);
/** Attributes that never stay. */
const DROP_ATTRS = new Set(["srcdoc", "http-equiv", "is", "nonce", "integrity"]);
/** A safe inline address. */
const SAFE_URL = /^(?:#[\w.:-]*|data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,])/i;
/** A value that runs code when used as an address. */
const SCRIPT_URL = /^(?:javascript|vbscript|livescript|data\s*:\s*(?:text\/html|application\/(?:x?html|xml|javascript)))/i;

/** What the sanitizer removed, for the tool's answer (so the designer knows what to change). */
export interface SanitizeReport {
  scripts: number;
  embeds: number;
  handlers: number;
  remote: number;
  tags: number;
}

/** Decodes numeric and the common named entities, only to check a value (the original stays in the output). */
function decodeEntities(v: string): string {
  return v
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&colon;/gi, ":").replace(/&tab;/gi, "\t").replace(/&newline;/gi, "\n").replace(/&lpar;/gi, "(").replace(/&rpar;/gi, ")")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000- ]/g, "");
}

/**
 * Makes CSS load nothing: `@import` rules are removed, `url(…)` keeps only inline `data:image/…`, `image-set(…)`,
 * `expression(…)`, `behavior` and `-moz-binding` are removed. Escaped letters (`u\72l(`) are decoded first so they
 * cannot hide a `url(`.
 *
 * @param css - A style sheet or a style attribute.
 * @param report - Counts what was removed.
 * @returns The CSS, safe to show in a page that loads nothing.
 */
export function sanitizeCss(css: string, report?: SanitizeReport): string {
  const count = () => { if (report) report.remote++; };
  let out = css.replace(/\\([0-9a-f]{1,6})\s?/gi, (m, h: string) => {
    const c = parseInt(h, 16);
    // Only letters, digits and the characters of a function call are decoded; other escapes (arrows, icons) stay.
    return (c >= 0x30 && c <= 0x39) || (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x28 || c === 0x29 || c === 0x3a || c === 0x2d ? String.fromCharCode(c) : m;
  });
  // A backslash before a letter that is not a hex digit only escapes that letter ("\\u" is "u").
  out = out.replace(/\\(?=[g-z(:-])/gi, "");
  out = out.replace(/@import[^;]*;?/gi, () => (count(), ""));
  out = out.replace(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (m, a?: string, b?: string, c?: string) => {
    const v = (a ?? b ?? c ?? "").trim();
    if (/^data:image\/(?:png|jpe?g|gif|webp|avif|svg\+xml)[;,]/i.test(v)) return m;
    count();
    return "none";
  });
  out = out.replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, () => (count(), "none"));
  out = out.replace(/expression\s*\(|behavior\s*:|-moz-binding\s*:/gi, () => (count(), ""));
  return out;
}

/** One attribute as written in a tag. */
interface Attr { name: string; value?: string }

/** Reads a tag's attributes from `s` at `i` (just after the tag name) up to its `>`; returns them and the index after `>`. */
function readAttrs(s: string, i: number): { attrs: Attr[]; end: number; selfClose: boolean } {
  const attrs: Attr[] = [];
  let selfClose = false;
  while (i < s.length) {
    while (i < s.length && /[\s/]/.test(s[i]!)) {
      if (s[i] === "/" && s[i + 1] === ">") selfClose = true;
      i++;
    }
    if (i >= s.length) break;
    if (s[i] === ">") return { attrs, end: i + 1, selfClose };
    const start = i;
    while (i < s.length && !/[\s/>=]/.test(s[i]!)) i++;
    const name = s.slice(start, i).toLowerCase();
    while (i < s.length && /\s/.test(s[i]!)) i++;
    let value: string | undefined;
    if (s[i] === "=") {
      i++;
      while (i < s.length && /\s/.test(s[i]!)) i++;
      const q = s[i];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, i + 1);
        value = s.slice(i + 1, close < 0 ? s.length : close);
        i = close < 0 ? s.length : close + 1;
      } else {
        const vs = i;
        while (i < s.length && !/[\s>]/.test(s[i]!)) i++;
        value = s.slice(vs, i);
      }
    }
    if (name) attrs.push({ name, ...(value !== undefined ? { value } : {}) });
    else i++;
  }
  return { attrs, end: s.length, selfClose };
}

/** The attributes that may stay on a tag, rewritten with double quotes. */
function cleanAttrs(attrs: Attr[], report: SanitizeReport): string {
  let out = "";
  for (const a of attrs) {
    if (!/^[a-z_][a-z0-9_:.-]*$/.test(a.name) || DROP_ATTRS.has(a.name)) {
      report.tags++;
      continue;
    }
    if (a.name.startsWith("on")) {
      report.handlers++;
      continue;
    }
    let value = a.value;
    if (value !== undefined) {
      const plain = decodeEntities(value);
      if (URL_ATTRS.has(a.name) && !SAFE_URL.test(plain)) {
        if (SCRIPT_URL.test(plain)) report.scripts++;
        else report.remote++;
        continue;
      }
      // Any piece of a list value counts (SVG <animate values="0;javascript:…"> sets an address from its second piece).
      if (plain.split(/[;,]/).some((piece) => SCRIPT_URL.test(piece))) {
        report.scripts++;
        continue;
      }
      if (a.name === "style") value = sanitizeCss(decodeEntities(value), report);
    }
    out += value === undefined ? ` ${a.name}` : ` ${a.name}="${value.replace(/&(?![#\w]+;)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`;
  }
  return out;
}

/**
 * Sanitizes one design page so it can only draw: scripts, frames, objects and embeds are removed with their content;
 * `link`, `meta` and `base` tags, every `on…` attribute, `srcdoc`, and every address that is not `#…` or an inline
 * `data:image/…` are removed; CSS goes through {@link sanitizeCss}; comments are removed. A tokenizer (not a regex over
 * the whole page) reads the tags, so quotes and broken markup cannot smuggle a tag through.
 *
 * It is one layer of three: the PC also renders with JavaScript off and the network blocked, and the interface shows
 * the page only as a picture or in a sandboxed frame with {@link lockedPage}'s policy.
 *
 * @param html - The page, untrusted.
 * @returns The sanitized page and what was removed.
 */
export function sanitizeDesignHtml(html: string): { html: string; removed: SanitizeReport } {
  const report: SanitizeReport = { scripts: 0, embeds: 0, handlers: 0, remote: 0, tags: 0 };
  const s = html;
  let out = "";
  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf("<", i);
    if (lt < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, lt);
    i = lt;
    if (s.startsWith("<!--", i)) {
      const end = s.indexOf("-->", i + 4);
      i = end < 0 ? s.length : end + 3;
      continue;
    }
    if (/^<!doctype/i.test(s.slice(i, i + 9))) {
      const end = s.indexOf(">", i);
      out += "<!DOCTYPE html>";
      i = end < 0 ? s.length : end + 1;
      continue;
    }
    if (s[i + 1] === "!" || s[i + 1] === "?") {
      // CDATA, processing instructions, other declarations: dropped.
      const end = s.indexOf(">", i);
      i = end < 0 ? s.length : end + 1;
      report.tags++;
      continue;
    }
    const closing = s[i + 1] === "/";
    const m = /^[a-zA-Z][\w:.-]*/.exec(s.slice(i + (closing ? 2 : 1), i + (closing ? 2 : 1) + 64));
    if (!m) {
      out += "&lt;";
      i++;
      continue;
    }
    const name = m[0].toLowerCase();
    const { attrs, end, selfClose } = readAttrs(s, i + (closing ? 2 : 1) + m[0].length);
    i = end;
    if (DROP_WITH_BODY.has(name)) {
      if (!closing) {
        if (name === "script") report.scripts++;
        else report.embeds++;
        if (!selfClose && name !== "embed") {
          // Skip to the matching close tag (any case), or to the end.
          const close = new RegExp(`</${name}[\\s/>]`, "i").exec(s.slice(i));
          if (close) {
            const gt = s.indexOf(">", i + close.index);
            i = gt < 0 ? s.length : gt + 1;
          } else i = s.length;
        }
      }
      continue;
    }
    if (DROP_TAG.has(name)) {
      if (!closing) report.tags++;
      continue;
    }
    if (closing) {
      out += `</${name}>`;
      continue;
    }
    out += `<${name}${cleanAttrs(attrs, report)}${selfClose ? " /" : ""}>`;
    if (name === "style") {
      const close = /<\/style[\s/>]/i.exec(s.slice(i));
      const cssEnd = close ? i + close.index : s.length;
      // No "<" at all in the style text (CSS needs none; "\3c " is the same character in a string): inside <svg> or
      // <math> a <style> is parsed as markup, so "<img onerror=…>" there would have become a live tag (mXSS).
      out += sanitizeCss(s.slice(i, cssEnd), report).replace(/</g, "\\3c ");
      i = cssEnd;
    }
  }
  return { html: out, removed: report };
}

/** The Content-Security-Policy every shown design page gets: nothing loads, nothing runs. */
export const DESIGN_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

/**
 * Wraps a (sanitized) design page so it loads and runs nothing: a charset, the viewport and {@link DESIGN_CSP} go first
 * in its head. Used by the PC's renderer and by the interface's sandboxed preview.
 *
 * @param html - A sanitized page or fragment.
 * @returns A whole page.
 */
export function lockedPage(html: string): string {
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${DESIGN_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1">`;
  // Our head always comes first, before anything of the page: a "<head>" the page has inside <title> or <textarea>
  // is text to the browser, and the policy put after it did not apply (security scan 30.11). The page's own
  // <html>/<head>/<body> tags that follow are merged or ignored by the parser; its styles still apply.
  const body = html.replace(/^\s*<!doctype[^>]*>/i, "");
  const dir = /<html[\s>]/i.test(body) ? "" : ' dir="rtl" lang="he"';
  return `<!DOCTYPE html><html${dir}><head>${head}</head>${body}`;
}

// ---- checking a submission ----

/** Control characters other than tab and new line. */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;
const line = (v: string): string => v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
const bytes = (v: string): number => new TextEncoder().encode(v).length;

/** Words for what the sanitizer removed (empty when nothing). */
export function removedWords(r: SanitizeReport): string {
  const parts = [
    r.scripts && `${r.scripts} script${r.scripts === 1 ? "" : "s"}`,
    r.embeds && `${r.embeds} frame/object${r.embeds === 1 ? "" : "s"}`,
    r.handlers && `${r.handlers} event handler${r.handlers === 1 ? "" : "s"}`,
    r.remote && `${r.remote} external address${r.remote === 1 ? "" : "es"}`,
    r.tags && `${r.tags} other tag${r.tags === 1 ? "" : "s"}/attribute${r.tags === 1 ? "" : "s"}`,
  ].filter(Boolean);
  return parts.join(", ");
}

/**
 * Checks a design submission's arguments (every field, type and limit; nothing cut silently) and sanitizes every page.
 *
 * @param x - The tool's arguments (untrusted).
 * @returns The checked submission with sanitized pages and what the sanitizer removed, or an error in words.
 */
export function parseDesignSubmission(x: unknown): { ok: true; value: DesignSubmission; removed: SanitizeReport } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!x || typeof x !== "object" || Array.isArray(x)) return bad("The arguments must be an object.");
  const a = x as Record<string, unknown>;
  const known = new Set(["title", "screen", "kind", "html", "notes", "variants", "task_id", "taskId", "agent"]);
  const extra = Object.keys(a).find((k) => !known.has(k));
  if (extra) return bad(`Unknown field "${extra.slice(0, 40)}".`);
  if (typeof a.title !== "string" || !line(a.title)) return bad("title is needed (a short text).");
  if (a.title.length > DESIGN_LIMITS.titleChars) return bad(`title is longer than ${DESIGN_LIMITS.titleChars} characters.`);
  if (typeof a.screen !== "string" || !line(a.screen)) return bad("screen is needed (which KesherAI screen or feature).");
  if (a.screen.length > DESIGN_LIMITS.screenChars) return bad(`screen is longer than ${DESIGN_LIMITS.screenChars} characters.`);
  if (a.kind !== "new" && a.kind !== "change") return bad('kind must be "new" or "change".');
  if (typeof a.notes !== "string") return bad("notes is needed (it may be short).");
  if (a.notes.length > DESIGN_LIMITS.notesChars) return bad(`notes is longer than ${DESIGN_LIMITS.notesChars} characters.`);
  if (typeof a.html !== "string" || !a.html.trim()) return bad("html is needed (one self-contained page).");
  let total = bytes(a.html);
  const variantsIn = a.variants === undefined ? [] : a.variants;
  if (!Array.isArray(variantsIn)) return bad("variants must be a list of {label, html, notes?}.");
  if (variantsIn.length > DESIGN_LIMITS.variants) return bad(`At most ${DESIGN_LIMITS.variants} variants in one call; call again for more.`);
  const rawTask = a.task_id ?? a.taskId;
  if (rawTask !== undefined && (typeof rawTask !== "string" || !/^[\w-]{1,64}$/.test(rawTask.trim()))) return bad("task_id must be the id kesher_next_design gave (letters, digits, - and _).");
  if (a.agent !== undefined && (typeof a.agent !== "string" || !/^[A-Ha-h]$/.test(a.agent.trim()))) return bad("agent must be one letter from A to H.");
  const removed: SanitizeReport = { scripts: 0, embeds: 0, handlers: 0, remote: 0, tags: 0 };
  const add = (r: SanitizeReport) => { for (const k of Object.keys(removed) as Array<keyof SanitizeReport>) removed[k] += r[k]; };
  const variants: DesignVariant[] = [];
  for (const [i, v] of variantsIn.entries()) {
    const o = (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
    const odd = Object.keys(o).find((k) => k !== "label" && k !== "html" && k !== "notes");
    if (odd) return bad(`variants[${i}] has an unknown field "${odd.slice(0, 40)}".`);
    const label = typeof o.label === "string" ? line(o.label) : "";
    if (!label || label.length > DESIGN_LIMITS.labelChars) return bad(`variants[${i}].label is needed (up to ${DESIGN_LIMITS.labelChars} characters).`);
    if (typeof o.html !== "string" || !o.html.trim()) return bad(`variants[${i}].html is needed.`);
    if (o.notes !== undefined && (typeof o.notes !== "string" || o.notes.length > DESIGN_LIMITS.notesChars)) return bad(`variants[${i}].notes must be a text of up to ${DESIGN_LIMITS.notesChars} characters.`);
    total += bytes(o.html);
    const clean = sanitizeDesignHtml(o.html);
    add(clean.removed);
    const notes = typeof o.notes === "string" ? o.notes.replace(CONTROL, " ").trim() : "";
    variants.push({ label, html: clean.html, ...(notes ? { notes } : {}) });
  }
  if (total > DESIGN_LIMITS.htmlBytes) return bad(`The HTML is ${Math.ceil(total / 1024)} KB; at most ${DESIGN_LIMITS.htmlBytes / 1024} KB in one call (send variants in separate calls, use fewer inline images).`);
  const main = sanitizeDesignHtml(a.html);
  add(main.removed);
  if (!main.html.replace(/<[^>]*>/g, "").trim() && !/<(svg|img|div|main|section)\b/i.test(main.html)) return bad("html has nothing to show after removing scripts and external content.");
  return {
    ok: true,
    removed,
    value: { title: line(a.title), screen: line(a.screen), kind: a.kind, html: main.html, notes: a.notes.replace(CONTROL, " ").trim(), ...(variants.length ? { variants } : {}), ...(typeof rawTask === "string" ? { taskId: rawTask.trim() } : {}), ...(typeof a.agent === "string" ? { agent: a.agent.trim().toUpperCase() } : {}) },
  };
}

/**
 * The key a design is deduplicated by: SHA-256 of "design", its title (lower case) and its page.
 *
 * @param d - The checked submission.
 * @returns 64 hex characters.
 */
export async function designKey(d: Pick<DesignSubmission, "title" | "html">): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`design\n${d.title.toLowerCase()}\n${d.html}`)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Packs a checked design for sealing, marked as a design so the PC tells it from a research result.
 *
 * @param d - The checked submission.
 * @returns The parts, or undefined when it would take more than the envelope limit allows.
 */
export async function packDesign(d: DesignSubmission): Promise<string[] | undefined> {
  return packJson({ kind: "design", design: d });
}

/** What a Gemini connector submission turned out to be, put together on the PC. */
export type GeminiSubmission = { kind: "research"; value: ResearchSubmission } | { kind: "design"; value: DesignSubmission } | { kind: "code"; value: CodeSubmission };

/**
 * Puts packed parts together and checks them again: a design (marked by {@link packDesign}) goes through
 * {@link parseDesignSubmission} (sanitized again), code (marked by `packCode`) through its own check, anything else through
 * the research parser.
 *
 * @param parts - The parts in order.
 * @returns The submission, or undefined when broken, too big or not valid.
 */
export async function unpackGeminiSubmission(parts: readonly string[]): Promise<GeminiSubmission | undefined> {
  const x = await unpackJson(parts, Math.max(RESEARCH_LIMITS.bodyChars, DESIGN_LIMITS.bodyChars) * 4);
  if (!x || typeof x !== "object" || Array.isArray(x)) return undefined;
  const o = x as Record<string, unknown>;
  if (o.kind === "design") {
    const r = parseDesignSubmission(o.design);
    return r.ok ? { kind: "design", value: r.value } : undefined;
  }
  if (o.kind === "code") {
    const c = parsePackedCode(o.code);
    return c ? { kind: "code", value: c } : undefined;
  }
  const r = parseResearchSubmission(x);
  return r.ok ? { kind: "research", value: r.value } : undefined;
}

// ---- the design prompt (Research tab › Design prompt) ----

/**
 * KesherAI's default look for standalone design previews. The values are the
 * resolved OKLCH roles from apps/web/src/styles.css, checked by design-submit.test.ts.
 */
export const DESIGN_TOKENS: Readonly<Record<string, string>> = {
  "--bg": "oklch(0.183 0.002 286)",
  "--panel": "oklch(0.20989 0.0039 286.06)",
  "--panel-2": "oklch(0.24053 0.00566 285.97)",
  "--raised": "oklch(0.28254 0.00726 285.93)",
  "--border": "oklch(1 0 0 / 0.07)",
  "--border-strong": "oklch(1 0 0 / 0.12)",
  "--text": "oklch(0.94639 0.00133 286.37)",
  "--text-2": "oklch(0.82804 0.0069 286.25)",
  "--muted": "oklch(0.66909 0.01168 286.08)",
  "--accent": "oklch(0.74421 0.13296 277.46)",
  "--accent-ink": "oklch(0.183 0.002 286)",
  "--accent-soft": "oklch(0.74421 0.13296 277.46 / 0.13)",
  "--good": "oklch(0.79345 0.1162 162.2)",
  "--warn": "oklch(0.81658 0.11411 70.5)",
  "--bad": "oklch(0.74255 0.1246 20.48)",
};

/** What the design prompt asks for. */
export interface DesignPromptInput {
  /** The screen or feature. */
  screen: string;
  /** A new screen or a change to an existing one. */
  kind: "new" | "change";
  /** What it must do (optional). */
  goal?: string;
  /** For a change: a text description of the screen as it is now (what is on it, top to bottom). */
  current?: string;
}

/**
 * The prompt to paste into Gemini for a screen design: KesherAI's design rules (the dark theme tokens, radii, spacing,
 * font, RTL Hebrew first, 390 px phone and desktop, the cards, pills and buttons as they look, no orange glow), two
 * variants, the page rules the connector enforces, and the closing line that sends each variant with
 * `kesher_submit_design`.
 *
 * @param p - The screen, new or change, the goal and (for a change) the current screen's description.
 * @returns The prompt text.
 */
export function designPrompt(p: DesignPromptInput): string {
  const screen = line(p.screen).slice(0, DESIGN_LIMITS.screenChars);
  const tokens = Object.entries(DESIGN_TOKENS).map(([k, v]) => `  ${k}: ${v};`).join("\n");
  const goal = p.goal ? line(p.goal).slice(0, 1500) : "";
  const current = p.current ? p.current.replace(CONTROL, " ").trim().slice(0, 4000) : "";
  return [
    `KesherAI design: ${screen}`,
    "",
    p.kind === "change"
      ? `Design a new look for an existing KesherAI screen: "${screen}". KesherAI is an open-source, local-first AI desktop app (Electron + React) with a phone app that controls the PC.`
      : `Design a new KesherAI screen: "${screen}". KesherAI is an open-source, local-first AI desktop app (Electron + React) with a phone app that controls the PC.`,
    ...(goal ? ["", `What it must do: ${goal}`] : []),
    ...(current ? ["", "The screen as it is now (top to bottom):", current] : []),
    "",
    "Design rules (follow them exactly; it must look like the rest of KesherAI):",
    "- Dark theme only. Use these CSS variables in :root and only these colours:",
    tokens,
    "- Font: Heebo, Rubik, system-ui, sans-serif; 15px base, line-height 1.5; monospace text in \"IBM Plex Mono\", ui-monospace.",
    "- Radii: cards 16px, buttons and inputs 10px, pills 999px. Spacing on a 4px grid (8, 12, 16, 18, 24); cards have 18px padding.",
    "- Hebrew first: <html dir=\"rtl\" lang=\"he\">, Hebrew text everywhere (English only for product names and code). Layout mirrors for RTL.",
    "- Cards: background var(--panel), 1px solid var(--border), radius 16px, no heavy shadows. Page background var(--bg).",
    "- Buttons: 36px high (40px on touch), padding 0 14px, background var(--panel-2), 1px solid var(--border-strong), 14px/500. The main action: background var(--accent), colour var(--accent-ink), no border, 600.",
    "- Pills/chips (statuses, tags): inline-flex, padding 3px 10px, radius 999px, 1px solid var(--border-strong), background var(--panel-2), 12.5px; good = var(--good), warning = var(--warn), error = var(--bad).",
    "- Inputs: background var(--panel-2), 1px solid var(--border-strong), radius 10px; focus border var(--accent).",
    "- Calm and dense like a pro tool: no gradients behind content, no orange glow, no neon, no big hero images, no decorative blobs. Line icons or plain emoji only.",
    "- It must work at 1280px wide (desktop, with room for KesherAI's 264px sidebar on the right) and at 390px wide (phone): use a media query, no horizontal scrolling, touch targets at least 40px on the phone.",
    "- Fill it with realistic Hebrew sample data (no lorem ipsum).",
    "",
    "Page rules (KesherAI removes anything else):",
    "- One self-contained HTML page per variant: all CSS inline in a <style> tag. No JavaScript, no <script>, no event handlers, no iframes.",
    "- No external URLs at all: no web fonts, no CDN, no remote images. Images only as inline data:image (keep them small) or inline SVG.",
    `- At most ${DESIGN_LIMITS.htmlBytes / 1024} KB per call.`,
    "",
    "Make 2 variants that differ in layout (not only colours): A and B. For each, explain in notes what it does and why, in 3-6 short lines.",
    "",
    `When done, call kesher_submit_design for each variant (title "${screen} — variant A" / "— variant B", screen "${screen}", kind "${p.kind}", html, notes).`,
  ].join("\n");
}
