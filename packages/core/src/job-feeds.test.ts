import assert from "node:assert/strict";
import { test } from "node:test";
import { htmlToText, parseBoardJobs, parseRssJobs, parseTelegramJobs, splitTitle } from "./job-feeds.js";

test("splitTitle takes company and location out of a title", () => {
  assert.deepEqual(splitTitle("Backend Developer at Wix - Tel Aviv"), { title: "Backend Developer", company: "Wix", location: "Tel Aviv" });
});

test("htmlToText decodes entities and CDATA", () => {
  assert.equal(htmlToText("<![CDATA[<p>A &amp; B</p>]]>"), "A & B");
});

test("parseRssJobs reads items and custom company/location fields", () => {
  const xml = `<rss><channel><item><title>QA Engineer</title><link>https://x.test/1</link><company>Acme</company><location>Haifa</location>
    <pubDate>Mon, 21 Dec 2026 08:00:00 GMT</pubDate><description><![CDATA[<p>Hi</p>]]></description></item></channel></rss>`;
  const jobs = parseRssJobs(xml, "secrettlv");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.company, "Acme");
  assert.equal(jobs[0]!.location, "Haifa");
  assert.equal(jobs[0]!.description, "Hi");
  assert.ok(jobs[0]!.postedAt.startsWith("2026-12-21"));
});

test("parseTelegramJobs reads a message with a link", () => {
  const html = `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text js-message_text">DevOps at Monday<br/><a href="https://jobs.test/9">apply</a></div><time datetime="2026-12-20T10:00:00+00:00"></time></div>`;
  const jobs = parseTelegramJobs(html, "goozali-telegram");
  assert.equal(jobs[0]!.url, "https://jobs.test/9");
  assert.equal(jobs[0]!.company, "Monday");
});

test("parseBoardJobs reads __NEXT_DATA__ jobs", () => {
  const data = { props: { pageProps: { initialState: { jobs: { found: [{ title: "Data Scientist", url: "/jobs/5", organization: { name: "Foo" }, locations: ["Tel Aviv"] }] } } } } };
  const html = `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(data)}</script>`;
  const jobs = parseBoardJobs(html, "vc-x", "VC", "https://jobs.vc.test/jobs");
  assert.equal(jobs[0]!.url, "https://jobs.vc.test/jobs/5");
  assert.equal(jobs[0]!.company, "Foo");
  assert.equal(jobs[0]!.location, "Tel Aviv");
});
