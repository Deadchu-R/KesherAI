import assert from "node:assert/strict";
import { register } from "node:module";
import { test } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

(globalThis as { React?: unknown }).React = React;
const globals = globalThis as Record<string, unknown>;
globals.location ??= { hash: "#/", href: "http://localhost/", search: "", pathname: "/" };
globals.localStorage ??= { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
globals.sessionStorage ??= globals.localStorage;
globals.window ??= globalThis;
globals.document ??= { documentElement: {} };
register(`data:text/javascript,${encodeURIComponent('export async function load(u, c, next) { return u.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(u, c); }')}`);

const { FileArtifactRow } = await import("./FilesPanel.js");
const { setLocale } = await import("./i18n.js");

for (const locale of ["en", "he"] as const) {
  test(`generated files can be previewed and downloaded (${locale})`, () => {
    setLocale(locale);
    const draw = (expanded: boolean) => renderToStaticMarkup(React.createElement(FileArtifactRow, {
      convId: "chat one", file: { path: "output/report #1.txt", size: 99, modifiedAt: "" },
      expanded, onToggle: () => undefined, refresh: 0,
    }));
    const closed = draw(false);
    assert.match(closed, /aria-expanded="false"/);
    assert.match(closed, locale === "he" ? /תצוגה מקדימה output/ : /Preview output/);
    assert.match(closed, /\/api\/conversations\/chat%20one\/files\/download\?path=output%2Freport%20%231\.txt/);
    assert.doesNotMatch(closed, /attach-body/);

    const open = draw(true);
    assert.match(open, /aria-expanded="true"/);
    assert.match(open, /class="attach-body"/);
    assert.match(open, locale === "he" ? /טוען/ : /Loading/);
    assert.match(open, /download=""/);
  });
}
