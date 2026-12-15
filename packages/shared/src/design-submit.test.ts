import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DESIGN_LIMITS, DESIGN_TOKENS, designPrompt, lockedPage, packDesign, parseDesignSubmission, sanitizeCss, sanitizeDesignHtml, unpackGeminiSubmission } from "./design-submit.js";
import { packResearch } from "./research-submit.js";

const design = (over: Record<string, unknown> = {}) => ({ title: "Research tab — variant A", screen: "Research tab", kind: "new", html: "<!doctype html><html dir=rtl><head><style>body{background:#121213}</style></head><body><main class=card>שלום</main></body></html>", notes: "Cards in a column.", ...over });

test("sanitizer: scripts, frames and objects go with their content", () => {
  const { html, removed } = sanitizeDesignHtml(`<p>a</p><script>alert(1)</script><SCRIPT src=x></SCRIPT ><iframe src="https://e.com"></iframe><object data=x>in</object><embed src=y><noscript><img src=x></noscript><template><b>t</b></template><p>b</p>`);
  assert.equal(html, "<p>a</p><p>b</p>");
  assert.equal(removed.scripts, 2);
  assert.ok(removed.embeds >= 4);
  // An unclosed script swallows the rest (nothing after it can run either).
  assert.equal(sanitizeDesignHtml("<p>x</p><script>never closed <p>y</p>").html, "<p>x</p>");
  // Broken nesting cannot rebuild a script tag.
  assert.doesNotMatch(sanitizeDesignHtml("<scr<script>ipt>alert(1)</scr</script>ipt>").html, /<script/i);
  assert.doesNotMatch(sanitizeDesignHtml("<svg><script>alert(1)</script><circle r=4 /></svg>").html, /script/i);
});

test("sanitizer: every on* attribute and javascript: address is removed, quotes cannot smuggle a tag", () => {
  const { html, removed } = sanitizeDesignHtml(`<img src="data:image/png;base64,AAAA" onerror="alert(1)" ONLOAD=x/onclick=y><div onmouseover = 'z' title="a > b">t</div><a href="javascript:alert(1)">x</a><a href="&#106;avascript:alert(1)">y</a><svg><animate attributeName=href to="javascript:alert(1)"/></svg><button formaction="https://e.com">b</button>`);
  assert.doesNotMatch(html, /\son\w+=/i);
  assert.doesNotMatch(html, /javascript/i);
  assert.doesNotMatch(html, /formaction/i);
  assert.match(html, /<img src="data:image\/png;base64,AAAA">/);
  assert.match(html, /<div title="a > b">t<\/div>/);
  assert.ok(removed.handlers >= 3 && removed.scripts >= 3);
  // The value stays inside one attribute even with quotes in it.
  assert.equal(sanitizeDesignHtml(`<p title='x" onclick="alert(1)'>t</p>`).html, `<p title="x&quot; onclick=&quot;alert(1)">t</p>`);
});

test("sanitizer: remote addresses, links, meta refresh, base and CSS loads are removed; inline data images and # stay", () => {
  const { html, removed } = sanitizeDesignHtml(`<link rel=stylesheet href="https://cdn.example/x.css"><meta http-equiv=refresh content="0;url=https://e.com"><base href="https://e.com/"><img src="https://e.com/a.png" srcset="https://e.com/b.png 2x"><img src="//e.com/c.png"><a href="#top">top</a><a href="https://e.com">out</a><video poster="http://e.com/p.jpg"></video><div style="background:url(https://e.com/bg.png);color:red">s</div><style>@import url("https://fonts.example/f.css");@font-face{src:url(https://e.com/f.woff2)}.a{background-image:image-set("https://e.com/x.png" 1x)}.b{background:u\\72l(https://e.com/y.png)}.c{background:url(data:image/png;base64,AAAA)}.i::before{content:"\\e900"}</style>`);
  assert.doesNotMatch(html, /https?:|\/\/e\.com|<link|<meta|<base/i);
  assert.match(html, /<a href="#top">/);
  assert.match(html, /url\(data:image\/png;base64,AAAA\)/);
  assert.match(html, /content:"\\e900"/, "icon escapes are kept");
  assert.match(html, /color:red/);
  assert.ok(removed.remote >= 9);
  assert.equal(sanitizeCss("a{background:url('x.png')}"), "a{background:none}");
});

test("sanitizer: comments go, text and RTL Hebrew stay, stray < is escaped", () => {
  const { html } = sanitizeDesignHtml(`<!-- <script>x</script> --><p dir="rtl">שלום 1 < 2</p><![CDATA[x]]>`);
  assert.equal(html, `<p dir="rtl">שלום 1 &lt; 2</p>`);
});

test("sanitizer (scan 30.11): a <style> in svg/math cannot become live markup, list values cannot carry javascript:", () => {
  // In foreign content a <style> is parsed as markup: no "<" may stay in its text.
  const svg = sanitizeDesignHtml(`<svg><style><img src=x onerror=alert(1)></style></svg><math><mtext><table><mglyph><style><img src=x onerror=alert(2)></style>`).html;
  assert.doesNotMatch(svg, /<img/i);
  assert.match(svg, /\\3c img/);
  // CSS strings keep their meaning ("\\3c " is "<").
  assert.match(sanitizeDesignHtml(`<style>.a::before{content:"<"}</style>`).html, /content:"\\3c "/);
  // SVG animation lists: the second piece sets the address.
  const anim = sanitizeDesignHtml(`<svg><a><animate attributeName=href values="#a;javascript:alert(1)"/><set attributeName=href to=" javascript:alert(1)"/><text>x</text></a></svg>`);
  assert.doesNotMatch(anim.html, /javascript/i);
  assert.ok(anim.removed.scripts >= 2);
});

test("lockedPage (scan 30.11): the policy comes before anything of the page, even a <head> written inside <title>", () => {
  const out = lockedPage(sanitizeDesignHtml("<!doctype html><title><head></title><p>x</p>").html);
  assert.ok(out.startsWith("<!DOCTYPE html><html"));
  assert.ok(out.indexOf("Content-Security-Policy") < out.indexOf("<title>"));
  assert.equal(out.match(/<!DOCTYPE/gi)?.length, 1);
  // A page's own <html dir> is kept (the parser merges it); a fragment gets Hebrew right-to-left.
  assert.match(lockedPage("<html dir=ltr><body>x</body></html>"), /^<!DOCTYPE html><html><head>.*<\/head><html dir=ltr>/);
  assert.match(lockedPage("<p>x</p>"), /^<!DOCTYPE html><html dir="rtl" lang="he"><head>/);
});

test("lockedPage: the CSP that loads nothing goes first in the head", () => {
  for (const page of ["<p>x</p>", "<html><body>x</body></html>", "<html><head><title>t</title></head><body>x</body></html>"]) {
    const out = lockedPage(page);
    assert.match(out, /http-equiv="Content-Security-Policy" content="default-src 'none';/);
    assert.ok(out.indexOf("Content-Security-Policy") < (out.indexOf("<title>") < 0 ? Infinity : out.indexOf("<title>")));
  }
});

test("parse: fields and limits are checked, pages sanitized, nothing cut silently", () => {
  const ok = parseDesignSubmission(design({ html: "<main onclick=x>a</main><script>y</script>", variants: [{ label: "B", html: "<div>b<iframe></iframe></div>" }] }));
  assert.ok(ok.ok);
  assert.equal(ok.value.html, "<main>a</main>");
  assert.equal(ok.value.variants?.[0]?.html, "<div>b</div>");
  assert.equal(ok.removed.scripts, 1);
  assert.equal(ok.removed.handlers, 1);
  const bad = (over: Record<string, unknown>) => {
    const r = parseDesignSubmission(design(over));
    assert.ok(!r.ok, JSON.stringify(over).slice(0, 80));
    return r.error;
  };
  assert.match(bad({ kind: "other" }), /kind/);
  assert.match(bad({ extra: 1 }), /Unknown field/);
  assert.match(bad({ title: "x".repeat(DESIGN_LIMITS.titleChars + 1) }), /title/);
  assert.match(bad({ html: "x".repeat(DESIGN_LIMITS.htmlBytes + 1) }), /KB/);
  assert.match(bad({ variants: [{ label: "B", html: "a" }, { label: "C", html: "a" }, { label: "D", html: "a" }] }), /At most/);
  assert.match(bad({ html: "<script>only</script>" }), /nothing to show/);
  assert.match(bad({ notes: undefined }), /notes/);
});

test("pack: a design and a research result share the parts and are told apart on the PC (checked again)", async () => {
  const d = parseDesignSubmission(design());
  assert.ok(d.ok);
  const parts = await packDesign(d.value);
  assert.ok(parts);
  const back = await unpackGeminiSubmission(parts);
  assert.equal(back?.kind, "design");
  assert.deepEqual(back?.value, d.value);
  const r = await packResearch({ title: "T", report_markdown: "R", sources: [], tasks: [] });
  assert.equal((await unpackGeminiSubmission(r!))?.kind, "research");
  assert.equal(await unpackGeminiSubmission(["!!"]), undefined);
});

test("design prompt: KesherAI's rules, RTL, both widths, two variants, ends with kesher_submit_design", () => {
  const p = designPrompt({ screen: "Research tab", kind: "change", goal: "Show designs", current: "A list of prompts" });
  for (const want of ["--bg: oklch(", "--accent: oklch(", "dir=\"rtl\"", "390px", "1280px", "no orange glow", "2 variants", "A list of prompts", "16px", "999px"]) assert.ok(p.includes(want), want);
  assert.match(p.trim().split("\n").pop()!, /^When done, call kesher_submit_design for each variant/);
  assert.doesNotMatch(designPrompt({ screen: "X", kind: "new" }), /as it is now/);
});

test("design tokens: the prompt's colours are still apps/web/src/styles.css's :root tokens", () => {
  const css = readFileSync(join(import.meta.dirname, "../../../apps/web/src/styles.css"), "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
  const declarations = new Map(Array.from(root.matchAll(/(--[\w-]+):\s*([^;]+);/g), ([, name, value]) => [name!, value!]));
  const resolve = (name: string, chain: string[] = []): string => {
    assert.ok(!chain.includes(name), `Circular colour alias: ${[...chain, name].join(" → ")}`);
    const value = declarations.get(name);
    assert.ok(value, `${name} is missing in styles.css`);
    return value.replace(/var\((--[\w-]+)\)/g, (_, reference: string) => resolve(reference, [...chain, name]));
  };
  for (const [name, value] of Object.entries(DESIGN_TOKENS)) {
    const resolved = resolve(name).replace(/^oklch\(from oklch\(([^)]+)\) l c h \/ ([\d.]+)\)$/, "oklch($1 / $2)");
    assert.equal(resolved, value, `${name} changed in styles.css: update DESIGN_TOKENS`);
  }
});

test("a design may name its task and agent (kesher_next_design); both are checked", () => {
  const base = { title: "KesherAI-D#t7 Chat", screen: "Chat", kind: "change", html: "<main>שלום</main>", notes: "n" };
  const ok = parseDesignSubmission({ ...base, task_id: " t7 ", agent: "b" });
  assert.ok(ok.ok && ok.value.taskId === "t7" && ok.value.agent === "B");
  assert.ok(parseDesignSubmission({ ...base, taskId: "t7" }).ok, "the packed form is accepted again on the PC");
  assert.equal(parseDesignSubmission({ ...base, task_id: "a b!" }).ok, false);
  assert.equal(parseDesignSubmission({ ...base, agent: "Z" }).ok, false);
});
