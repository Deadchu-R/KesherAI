/** Golden cases for agent/system_tools.rs (K117): the tools' specs and the addresses a fetch reads. */
import { checkToolsTool, downloadFileTool, installToolTool, siteName, webFetchTool } from "../../../packages/agent/src/system-tools.js";
import { privateHostName } from "../../../packages/agent/src/public-url.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
cases.push({ fn: "specs", in: null, out: [checkToolsTool, installToolTool, webFetchTool, downloadFileTool].map((t) => t.spec) });
const urls = [
  "https://Example.com", "http://example.com:80/a b?q=1#frag", "https://example.com:443/x", "https://example.com:8443/שלום",
  "http://127.1/", "http://2130706433/", "http://0x7f.0.0.1/", "http://0177.0.0.1/", "http://8.8.8.8/", "http://[::1]:5/", "http://[::FFFF:127.0.0.1]/",
  "http://[2001:DB8:0:0::1]/", "http://localhost./", "http://router/", "http://a.internal/x", "http://192.168.1.1/", "https://example.com./p",
];
for (const u of urls) {
  const url = new URL(u);
  url.hash = "";
  cases.push({ fn: "url", in: u, out: { href: url.href, private: privateHostName(url) } });
}
const base = "https://example.com/a/b/c?d=1";
for (const to of ["e", "/e", "../e", "./", "..", "../../../../e", "?x=2", "//other.org/p", "http://127.0.0.1/", "g;h", "#top"]) {
  const url = new URL(to, base);
  url.hash = "";
  cases.push({ fn: "join", in: to, out: url.href });
}
for (const s of ["https://www.X.com/a", " docs.y.io ", "http://z.org"]) cases.push({ fn: "site", in: s, out: siteName(s) });
writeGolden("agent-system", cases);
