import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as monaco from "monaco-editor";
import { getDebounceDelay } from "./ghost-diff-helpers";

describe("ghost-diff-helpers", () => {
 it("returns 250 ms delay at a delimiter", () => {
 const mockModel = {
 getLineContent: (_line: number) => "const x = 1;",
 } as unknown as monaco.editor.ITextModel;
 const pos = new monaco.Position(1, 12);
 assert.equal(getDebounceDelay(mockModel, pos), 250);
 });

 it("returns 400 ms delay in the middle of an identifier", () => {
 const mockModel = {
 getLineContent: (_line: number) => "const variableName",
 } as unknown as monaco.editor.ITextModel;
 const pos = new monaco.Position(1, 8);
 assert.equal(getDebounceDelay(mockModel, pos), 400);
 });

 it("returns 250 ms delay at end of line (newline)", () => {
 const mockModel = {
 getLineContent: (_line: number) => "return true",
 } as unknown as monaco.editor.ITextModel;
 const pos = new monaco.Position(1, 12);
 assert.equal(getDebounceDelay(mockModel, pos), 250);
 });
});