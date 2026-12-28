/** Golden cases for gemini_small.rs (MD6.3): gemini-research.ts and gemini-agent-chats.ts. Made-up data only. */
import { agentDesigns, agentReports } from "../../../packages/core/src/gemini-agent-chats.js";
import { geminiResearchOrder, tryGeminiModels, type ListedModel } from "../../../packages/core/src/gemini-research.js";
import { clearModelGone, isMarkedGone, markModelGone } from "../../../packages/core/src/model-gone.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const m = (providerModelId: string, category = "chat"): ListedModel => ({ id: `gem:${providerModelId}`, providerModelId, category });
const names = ["gemini-flash-latest", "gemini-2.0-flash", "gemini-2.5-flash", "gemini-10-flash", "gemini-flash-lite-latest", "gemini-2.5-flash-lite", "gemma-3-4b-it", "gemma-3-27b-it", "gemma-2-70b", "gemma-3n-e4b-it", "gemini-2.5-pro", "gemini-2.5-flash-image", "gemini-2.5-flash-preview-tts", "gemini-exp-1206", "text-embedding-004", "gemini-live-2.5", "Gemini-Flash-LATEST"];
const lists: ListedModel[][] = [
  [],
  names.map((n) => m(n)),
  [...names].reverse().map((n) => m(n)),
  [m("gemini-2.5-pro"), m("gemini-2.0-flash")],
  [m("gemma-3-4b"), m("gemma-3-27B-it"), m("gemma-3-12b-it")],
  [m("gemini-flash-latest", "image"), { id: "x", providerModelId: "gemini-3-flash" }, m("gemini-2.5-pro")],
  [m("gemini-flash-lite-latest"), m("gemini-flash-latest")],
];
for (const models of lists) {
  for (const gone of [[], ["gem:gemini-flash-latest", "gem:gemini-10-flash"]]) {
    clearModelGone();
    for (const id of gone) markModelGone(id);
    add("order", { models, gone }, geminiResearchOrder(models).map((x) => x.id));
  }
}
const errors = ["503 busy", "HTTP 500", "code 5030", "the model is OVERLOADED", "UNAVAILABLE", "404 model not found", "This model is no longer available", "429 quota", "bad request", ""];
const order = [m("a"), m("b"), m("c")];
for (const first of errors) {
  for (const rest of [[null], ["503", "504"], ["502", null], ["503", "400 no"]]) {
    for (const aborted of [false, true]) {
      clearModelGone();
      const plan = [first, ...rest];
      let i = 0;
      const tried: string[] = [];
      const out = await tryGeminiModels(order, async (x) => {
        tried.push(x.id);
        const e = plan[i++];
        if (e === null || e === undefined) return `answer of ${x.id}`;
        throw new Error(e);
      }, () => aborted).then((ok) => ({ ok }), (e: Error) => ({ error: e.message }));
      add("try", { models: order, plan, aborted }, { ...out, tried, gone: order.filter((x) => isMarkedGone(x.id)).map((x) => x.id) });
    }
  }
}
add("try", { models: [], plan: [], aborted: false }, { ...(await tryGeminiModels([], async () => "x").then((ok) => ({ ok }), (e: Error) => ({ error: e.message }))), tried: [], gone: [] });

const texts = [
  "",
  "nothing here\nat all",
  "KesherAI#12 A topic\nKESHER-RESEARCH-ID: 12\nThe report line.\nMore.",
  "I opened the link for KesherAI#12\n\nKesherAI#12 A topic\nKESHER-RESEARCH-ID: 12\nA long report that wins over the note.",
  "**KesherAI#3 Bold title**\nbody three\n## KesherAI#4 Heading title\nbody four",
  "`KESHER-RESEARCH-ID: 5`\nonly the id line\n**KESHER-RESEARCH-ID:6**\nnext",
  "KESHER-RESEARCH-ID: 7\nfirst\nkesherai#7 late title\nsecond",
  "KesherAI#8 One\nreport\nSchedule this task: do it again\nKesherAI#9 not part\nOpen this link: x\ntrailing",
  "KesherAI#10 In the sidebar\nKesherAI#10 real\r\ntext\r\n",
  "KesherAI#1234567 too long\nKesherAI#12abc\nKesherAI#\nKESHER-RESEARCH-ID: 1234567\nKESHER-RESEARCH-ID: 12x",
  "kesherai#2 lower\nנתונים בעברית 😀\nKesherAI#1 second id first\ny\nKesherAI#2 again, much longer text than the first one had\nwith a second line",
  "__KesherAI#11 underlined__\n x\n   KesherAI#11: spaced   \n y",
];
const labels = ["kesherai#10 in the sidebar", "kesherai-d#side in the sidebar"];
for (const text of texts) add("reports", { text, labels }, agentReports(text, new Set(labels)));

const page = "<!doctype html>\n<html><body>hi</body></html>";
const fence = (body: string, lang = "html") => `\`\`\`${lang}\n${body}\n\`\`\``;
const designs = [
  "",
  `KesherAI-D#home Home screen\nKESHER-DESIGN-ID: home\nSome notes.\nMore notes.\n${fence(page)}\nafter\n${fence("<div>two</div>", "")}`,
  `KesherAI-D#a One\n${fence("plain text, no markup")}\n${fence("<p>x</p>", "xml")}`,
  `KesherAI-D#a One\n${fence("<div>1</div>")}\nKesherAI-D#b Two\n${fence("<div>2</div>", "HTML")}\nKesherAI-D#a One again\n${fence("<div>1</div>")}\n${fence("<div>3</div>")}`,
  `**KESHER-DESIGN-ID: x_1**\nnotes\n<!DOCTYPE html>\n<html>\n<body>bare</body>\n</html>\ntail note\n<html><body>one line</body></html>`,
  `KesherAI-D#c Cut\n\`\`\`html\n<div>never closed</div>`,
  `KesherAI-D#d No page\njust notes\nOpen this link: y\n${fence("<div>lost</div>")}`,
  `${fence("<div>before any design</div>")}\nKesherAI-D#side In the sidebar\nKesherAI-D#e E\n\`\`\`js\n<div>no</div>\n\`\`\`\n${fence("<svg></svg>")}`,
  `KESHER-DESIGN-ID: f\n${fence("<div>f</div>")}\nKesherAI-D#f The title comes late\n${fence("<div>g</div>")}`,
  `KesherAI-D#n ${"x".repeat(10)}\n${"n".repeat(5000)}\n${fence("<main>m</main>")}`,
];
for (const text of designs) add("designs", { text, labels }, agentDesigns(text, new Set(labels)));
writeGolden("gemini-small", cases);
