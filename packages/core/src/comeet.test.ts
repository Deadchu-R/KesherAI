import assert from "node:assert/strict";
import test from "node:test";
import { extractComeetCredentials, fetchComeetPositions } from "./comeet.js";

const uid = "AB.123";
const widgetToken = ["public", "fixture"].join("-");
const pageUrl = "https://example.com/careers";
const widget = `<script>window.comeetInit = function () {
  COMEET.init({ "company-name": "Example", 'company-uid': '${uid}', token: "${widgetToken}" });
};</script>`;

test("extracts the public settings from inline Comeet initialization", () => {
  assert.deepEqual(extractComeetCredentials(widget), { uid, token: widgetToken });
});

test("extracts settings from attributes on one widget tag", () => {
  const html = `<script src="widget.js?a=>b" data-token='${widgetToken}' data-company-uid=${uid}></script>`;
  assert.deepEqual(extractComeetCredentials(html), { uid, token: widgetToken });
});

test("ignores commented widgets and settings from unrelated tags", () => {
  const html = `<!-- ${widget} -->
    <script>otherWidget.init({ "company-uid": "${uid}", token: "${widgetToken}" });</script>
    <div data-company-uid="${uid}"></div>
    <div data-token="${widgetToken}"></div>`;
  assert.equal(extractComeetCredentials(html), undefined);
});

test("discovers the company, requests Comeet's positions endpoint and normalizes the response", async () => {
  let calls = 0;
  const positions = await fetchComeetPositions(pageUrl, async (url) => {
    calls++;
    if (calls === 1) {
      assert.equal(url.href, pageUrl);
      return { url, res: new Response(widget) };
    }
    assert.equal(url.origin, "https://www.comeet.co");
    assert.equal(url.pathname, `/careers-api/2.0/company/${uid}/positions`);
    assert.equal(url.searchParams.get("token"), widgetToken);
    return { url, res: Response.json([
      {
        uid: "position-1",
        name: "Software Engineer",
        department: "Engineering",
        location: { city: "Tel Aviv", country: "Israel" },
        employment_type: "Full-time",
        url_comeet_hosted_page: "https://www.comeet.com/jobs/example/position-1",
      },
      { uid: "incomplete" },
      null,
    ]) };
  });
  assert.equal(calls, 2);
  assert.deepEqual(positions, [{
    id: "position-1",
    title: "Software Engineer",
    department: "Engineering",
    location: "Tel Aviv, Israel",
    employmentType: "Full-time",
    url: "https://www.comeet.com/jobs/example/position-1",
  }]);
});

test("returns no positions for an empty feed and rejects invalid responses", async () => {
  const withFeed = (feed: () => Response) => fetchComeetPositions(pageUrl, async (url) => ({
    url,
    res: url.href === pageUrl ? new Response(widget) : feed(),
  }));
  assert.deepEqual(await withFeed(() => Response.json([])), []);
  await assert.rejects(withFeed(() => Response.json({})), /invalid positions list/);
  await assert.rejects(withFeed(() => new Response(null, { status: 503 })), /Comeet Careers API returned HTTP 503/);
  await assert.rejects(fetchComeetPositions(pageUrl, async (url) => {
    assert.equal(url.href, pageUrl);
    return { url, res: new Response("<p>Careers</p>") };
  }), /Comeet settings were not found/);
});
