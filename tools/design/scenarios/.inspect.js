import { readFileSync } from "node:fs";
const j = JSON.parse(readFileSync(new URL("./control-approval.json", import.meta.url), "utf8"));
for (const id of ["ControlApprovalAllowedEdited", "ControlApprovalAllowedEditedNew", "ControlApprovalTyping", "ControlApprovalEditOpen"]) {
  const b = j.boards.find((x) => x.id === id);
  console.log("===", id);
  console.log("title:", b.title);
  console.log("titleEn:", b.titleEn);
  console.log("route:", b.route, "height:", JSON.stringify(b.height), "steps:", JSON.stringify(b.steps));
  console.log("mocks:", (b.mocks || []).map((m) => m.url).join(" | "));
  const conv = (b.mocks || []).find((m) => m.url.includes("/api/conversations/") && !m.url.includes("helpers") && !m.url.includes("events"));
  if (conv) {
    console.log("events:", JSON.stringify(conv.json.events.map((e) => ({ type: e.type, decision: e.decision, edited: e.edited, control: e.control ? { verb: e.control.verb, target: e.control.target } : undefined }))));
  }
}
