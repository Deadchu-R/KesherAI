import fs from "node:fs";
const j = JSON.parse(fs.readFileSync("tools/design/scenarios/desktop-redesign-settings.json", "utf8"));
const count = (s, re) => (s.match(re) || []).length;
for (const b of j.boards) {
  const body = b.mocks[0].body;
  console.log(
    b.id,
    "| sw:", count(body, /class="sw/g),
    "| sr:", count(body, /class="sr/g),
    "| stripe:", count(body, /stripe/g),
    "| kbdr:", count(body, /kbdr/g),
    "| cats:", count(body, /class="cats/g),
    "| chip:", count(body, /class="chip/g),
    "| panel:", body.includes("panel"),
    "| chatc:", body.includes("chatc"),
    "| len:", body.length,
  );
}
