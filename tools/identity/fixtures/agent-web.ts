/** Golden cases for agent/web_parse.rs (K122), from made-up result pages. */
import { htmlToText, pageText, parseSearchResults } from "../../../packages/agent/src/system-tools.js";
import { looksBlocked, parseBing, parseBrave, parseDuckLite, parseEcosia, parseMojeek, parseStartpage, parseTavily, parseYahoo, relevantHits } from "../../../packages/agent/src/web-search.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const html = [
  "<p>a &amp;lt; b &#x27;q&#8217; &#0; &#x110000; &nbsp;x</p><br/><BR >y<li class=z>one</li><link rel=x>",
  "<script>var a='<p>';</script><Style>x{}</STYLE><header>h</header>body<nav><a>n</a></nav>\n\n \n\n\ttext\t \t here\n  \n",
  "<div>שלום <b>עולם</b></div><h2>T</h2><tr><td>a</td></tr> <> < a",
  "<svg><path/></svg><footer>unclosed <section>s</section>",
  // Openings that are never closed, between closed ones, and tags with no last ">".
  "<SCRIPT>a<style>b</style>c<nav>d<nav>e</NAV>f<script>g</script>h<li x <p>i</p> < j <li",
  "a <br/ <b>k</b> <<<< l <li <<< m",
];
for (const h of html) add("text", h, htmlToText(h));
const long = "<p>" + "word ".repeat(120) + "</p>";
for (const [body, type, cap] of [
  [`<nav>n</nav><main id=1><aside>side</aside>${long}<form>f</form></main><p>after</p>`, "text/HTML", 9000],
  [`<article>short</article><p>rest of it</p><button>b</button>`, "text/html; charset=utf-8", 9000],
  [long, "text/html", 50],
  ["<p>plain</p>", "text/plain", 5],
  [`<main>never closed<article><form>kept<select>s</select>${long}</article><main`, "text/html", 9000],
] as const) add("page", [body, type, cap], pageText(body, type, cap));

const redirect = "//duckduckgo.com/l/?uddg=" + encodeURIComponent("https://example.org/a page?x=1&y=ש") + "&amp;rut=1";
const bing = "https://www.bing.com/ck/a?!&&p=1&u=a1" + Buffer.from("https://example.net/bing?q=ש").toString("base64url") + "&ntb=1";
const yahoo = "https://r.search.yahoo.com/_ylt=x/RV=2/RE=1/RO=10/RU=" + encodeURIComponent("https://example.com/y") + "/RK=2/RS=z";
const pages: Record<string, [(h: string) => unknown, string]> = {
  ddg: [parseSearchResults, `<div><a rel="nofollow" class="result__a" href="${redirect}">First <b>one</b></a>\n<a class="result__snippet" href="x">Snippet &amp; more</a></div><a rel=x class="result__a" id=2 href="//example.com/2">Two</a><div class="result__snippet">s2</div><a x class="result__a" href="https://example.com/3">3</a>`],
  lite: [parseDuckLite, `<table><tr><td><a rel="nofollow" href="${redirect}" class='result-link'>Lite <b>title</b></a></td></tr><tr><td class='result-snippet'>Lite snippet</td></tr><tr><td><A class="result-link" HREF="https://example.com/2">Two</A></td></tr><tr><td><a class="result-link" href="/local">no</a></td></tr></table>`],
  mojeek: [parseMojeek, `<ul><li class="r1"><a class="ob" href="https://no.example.com">x</a><a class="title" href="https://example.com/m">Mojeek T</a><p class="i">other</p><p class="s">Mojeek snippet</p></li><li><a class="subtitle" href="https://example.com/n">no</a></li><li><a class="a title b" href="https://example.com/o">O</a></li></ul>`],
  bing: [parseBing, `<ol><li class="b_algo"><div><a href="#">icon</a></div><h2> <a href="${bing}">Bing T</a></h2><p>before</p><div class="b_caption"><p>Bing caption</p></div></li><li class="x b_algo y"><h2><a href="https://example.com/b2">B2</a></h2><p>no caption</p></li></ol><p>outside</p>`],
  yahoo: [parseYahoo, `<div class="compTitle options-toggle"> <a href="${yahoo}"><h3>Yahoo <span>T</span></h3></a></div><div class="compText aAbs"><p class="x">Yahoo snippet</p></div><div class="compTitle"><a href="https://example.com/y2">no heading</a></div>`],
  startpage: [parseStartpage, `<a class="w result-link" href="https://example.com/s"><h2>Start T</h2></a><p class="description x">Start snippet</p><a class="result-linkx" href="https://example.com/no">n</a>`],
  ecosia: [parseEcosia, `<a class="result__link" href="https://example.com/e"><h2>Eco</h2></a><div class="web-result__description">Eco snippet</div><a data-test-id="result-link" href="https://example.com/e2">E2</a><p data-test-id="result-snippet">S2</p>`],
  tavily: [parseTavily, JSON.stringify({ results: [{ title: "T", url: "https://example.com/t", content: "c <b>" }, { title: "no", url: "ftp://x" }, { url: "http://a.b" }] })],
  brave: [parseBrave, JSON.stringify({ web: { results: [{ title: "<strong>B</strong>", url: "https://example.com/br", description: "d &amp; e" }] } })],
};
for (const [name, [parse, page]] of Object.entries(pages)) add(name, page, parse(page));
add("tavily", "not json", parseTavily("not json"));
for (const page of ["<div>G-RECAPTCHA</div>", "are you a human", "results"]) add("blocked", page, looksBlocked(page));
const hit = (title: string, url: string, snippet = "") => ({ title, url, snippet });
for (const [query, hits] of [
  ["unity plugins guide site:x.com OR site:y.com", [hit("Unity plugin", "https://a.com"), hit("cats", "https://b.com"), hit("dogs", "https://c.com/guide")]],
  ["מתכון לעוגה", [hit("עוגה טובה", "https://a.com"), hit("x", "https://b.com/%D7%9E%D7%AA%D7%9B%D7%95%D7%9F"), hit("y", "https://c.com/%zz")]],
  ["the of a", [hit("z", "https://z.com")]],
  ["alpha beta gamma delta epsilon zeta eta", [hit("alpha", "https://a.com"), hit("alphabet beta gam", "https://b.com")]],
] as const) add("relevant", [query, hits], relevantHits(query, [...hits]));
writeGolden("agent-web", cases);
