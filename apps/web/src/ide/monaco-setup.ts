import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

/** Monaco's helpers run in web workers from KesherAI itself (every editor imports this once). */
(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id, label) {
    if (label === "json") return new JsonWorker();
    if (label === "css" || label === "scss" || label === "less") return new CssWorker();
    if (label === "html" || label === "handlebars" || label === "razor") return new HtmlWorker();
    if (label === "typescript" || label === "javascript") return new TsWorker();
    return new EditorWorker();
  },
};

/** Ghost diff rendering styles for Monaco editor. */
const style = document.createElement("style");
style.textContent = `
.kesher-ghost-delete {
  background-color: rgba(248, 81, 73, 0.15);
}
.kesher-ghost-delete-inline {
  text-decoration: line-through;
  color: #f85149;
}
.kesher-ghost-gutter-delete {
  background-color: #f85149;
  width: 3px !important;
}
.kesher-ghost-insert-zone {
  background-color: rgba(46, 160, 67, 0.1);
  padding: 4px 8px;
  border-left: 3px solid #2ea043;
  font-family: "IBM Plex Mono", ui-monospace, monospace;
  font-size: 13px;
  line-height: 1.5;
}
.kesher-ghost-line {
  white-space: pre;
}
.kesher-ghost-plus {
  color: #2ea043;
  font-weight: bold;
  margin-right: 4px;
}
.kesher-ghost-badge {
  margin-top: 6px;
  padding: 2px 8px;
  background-color: rgba(255, 255, 255, 0.1);
  border-radius: 4px;
  font-size: 11px;
  color: #8b949e;
  display: inline-block;
}
`;
document.head.appendChild(style);
