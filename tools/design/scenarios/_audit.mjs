import { readFileSync } from "node:fs";
const f = JSON.parse(readFileSync(new URL("./device-target.json", import.meta.url), "utf8"));
console.log("group:", f.group, "| boards:", f.boards.length);
for (const b of f.boards) {
  const t = b.title ?? "";
  const te = b.titleEn ?? "";
  const flags = [];
  if (!t) flags.push("NO-HE");
  if (!te) flags.push("NO-EN");
  if (t.length > 160) flags.push("HE>160=" + t.length);
  if (te.length > 160) flags.push("EN>160=" + te.length);
  const vps = b.viewports ?? [];
  if (!vps.includes("phone")) flags.push("NO-PHONE");
  if (!(b.route || "").startsWith("#/c/")) flags.push("NOT-INCHAT=" + b.route);
  if (b.replaces) flags.push("replaces=" + b.replaces);
  console.log((flags.length ? "!! " : "ok ") + b.id + " | he=" + t.length + " en=" + te.length + " | vp=" + vps.join(",") + " | " + b.route + (flags.length ? " | " + flags.join(" ") : ""));
}
