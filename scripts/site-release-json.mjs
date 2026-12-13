// Writes the landing page's release.json (roeetal.com/KesherAI): the newest version and its installer files, in the shape
// the page caches. Used by .github/workflows/docs.yml so the page is right even when GitHub's API refuses a visitor.
// Usage: node scripts/site-release-json.mjs <releases.json> <android-latest.json>
import { readFileSync } from "node:fs";

const read = (f) => { try { return JSON.parse(readFileSync(f, "utf8")); } catch { return null; } };
const list = read(process.argv[2]);
const android = read(process.argv[3]);
const rels = (Array.isArray(list) ? list : [])
  .filter((r) => !r.draft && !r.prerelease && /^v\d/.test(r.tag_name))
  .sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
const WANT = { win: /^KesherAI-Setup-.*\.exe$/i, mac: /\.dmg$/i, linux: /\.AppImage$/i, deb: /\.deb$/i };
const out = { ver: rels[0]?.tag_name ?? null, files: {}, android: null };
for (const [os, re] of Object.entries(WANT)) {
  for (const r of rels) {
    const a = (r.assets || []).find((x) => re.test(x.name) && x.state !== "starter");
    if (a) { out.files[os] = { url: a.browser_download_url, size: a.size, tag: r.tag_name }; break; }
  }
}
const apk = (android?.assets || []).find((x) => x.name === "KesherAI-android.apk");
if (apk) out.android = { url: apk.browser_download_url, size: apk.size, date: (apk.updated_at || android.published_at || "").slice(0, 10) };
if (!out.ver && !out.android) process.exit(1);
process.stdout.write(JSON.stringify(out) + "\n");
