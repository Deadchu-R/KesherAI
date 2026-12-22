import assert from "node:assert/strict";
import { test } from "node:test";
import {
  OFFICE_FIDELITY_FEATURES,
  type OfficeDocumentBridge,
  type OfficeDocumentFormat,
  type OfficeFidelityManifest,
  type OfficeFidelityWarning,
} from "./index.js";

interface FixtureDocument {
  readonly text: string;
}

interface FixturePatch {
  readonly replacement: string;
}

// A contract fixture using text bytes in place of an Office package.
function fixtureBridge<Format extends OfficeDocumentFormat>(
  format: Format,
  warnings: readonly OfficeFidelityWarning<Format>[],
): OfficeDocumentBridge<Format, FixtureDocument, FixturePatch> {
  const fidelity: OfficeFidelityManifest<Format> = { format, warnings };
  return {
    format,
    async open(file) {
      return { document: { text: new TextDecoder().decode(file.bytes) }, fidelity };
    },
    async patch(snapshot, patch) {
      return { document: { text: patch.replacement }, fidelity: snapshot.fidelity };
    },
    async save(snapshot) {
      return { file: { format, bytes: new TextEncoder().encode(snapshot.document.text) }, fidelity: snapshot.fidelity };
    },
  };
}

function testLifecycle<Format extends OfficeDocumentFormat>(
  format: Format,
  warning: OfficeFidelityWarning<Format>,
): void {
  test(`${format}: open, patch and save expose fidelity warnings`, async () => {
    const bridge = fixtureBridge(format, [warning]);
    const bytes = new TextEncoder().encode("before");
    const opened = await bridge.open({ format, bytes });
    assert.deepEqual(opened, { document: { text: "before" }, fidelity: { format, warnings: [warning] } });

    const patched = await bridge.patch(opened, { replacement: "after" });
    assert.equal(opened.document.text, "before");
    assert.deepEqual(patched, { document: { text: "after" }, fidelity: { format, warnings: [warning] } });

    const saved = await bridge.save(patched);
    assert.equal(saved.file.format, format);
    assert.equal(new TextDecoder().decode(saved.file.bytes), "after");
    assert.deepEqual(saved.fidelity, { format, warnings: [warning] });
    assert.equal(new TextDecoder().decode(bytes), "before");
  });
}

testLifecycle("xlsx", {
  feature: "pivot-tables",
  impact: "not-editable",
  message: `${OFFICE_FIDELITY_FEATURES.xlsx["pivot-tables"]} cannot be edited here.`,
  location: "Summary",
});

testLifecycle("docx", {
  feature: "tracked-changes",
  impact: "dropped-on-save",
  message: `${OFFICE_FIDELITY_FEATURES.docx["tracked-changes"]} will be dropped on save.`,
});

test("the bridge types reject file and feature mismatches", () => {
  type XlsxBridge = OfficeDocumentBridge<"xlsx", FixtureDocument, FixturePatch>;
  type OpenFormat = Parameters<XlsxBridge["open"]>[0]["format"];
  type WarningFeature = OfficeFidelityWarning<"xlsx">["feature"];
  const rejectsDocx: "docx" extends OpenFormat ? false : true = true;
  const rejectsTrackedChanges: "tracked-changes" extends WarningFeature ? false : true = true;
  assert.ok(rejectsDocx && rejectsTrackedChanges);
});
