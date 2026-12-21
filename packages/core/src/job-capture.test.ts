import { test } from "node:test";
import assert from "node:assert/strict";
import { JobCaptures, jobSiteOf } from "./job-capture.js";

test("jobSiteOf accepts the four job sites and their subdomains only", () => {
  assert.equal(jobSiteOf("https://www.drushim.co.il/job/1/"), "drushim.co.il");
  assert.equal(jobSiteOf("https://www.linkedin.com/jobs/view/1"), "linkedin.com");
  assert.equal(jobSiteOf("https://acme.hibob.com/jobs"), "hibob.com");
  assert.equal(jobSiteOf("https://evil-linkedin.com/x"), undefined);
  assert.equal(jobSiteOf("file:///linkedin.com"), undefined);
});

test("JobCaptures keeps one capture per address and refuses other sites", () => {
  const c = new JobCaptures();
  assert.ok("error" in c.add({ url: "https://example.com/", text: "x" }));
  assert.ok("error" in c.add({ url: "https://www.alljobs.co.il/1", text: " " }));
  c.add({ url: "https://www.alljobs.co.il/1", title: "a", text: "one" });
  c.add({ url: "https://www.alljobs.co.il/1", title: "a", text: "two" });
  assert.equal(c.list().length, 1);
  assert.equal(c.list()[0]?.text, "two");
});
