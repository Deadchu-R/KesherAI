/** Office formats supported by the bridge contract. */
export type OfficeDocumentFormat = "xlsx" | "docx";

/** Stable feature labels for fidelity warnings, independent of the editor backend. */
export const OFFICE_FIDELITY_FEATURES = {
  xlsx: {
    charts: "Charts",
    "pivot-tables": "Pivot tables",
    "conditional-formatting": "Conditional formatting",
    "external-links": "External workbook links",
  },
  docx: {
    "text-formatting": "Text formatting",
    "page-layout": "Page layout",
    "headers-footers": "Headers and footers",
    "tracked-changes": "Tracked changes",
  },
} as const satisfies Record<OfficeDocumentFormat, Record<string, string>>;

/** A recognized feature for this format, or a feature described by the adapter. */
export type OfficeFidelityFeature<Format extends OfficeDocumentFormat> =
  (Format extends OfficeDocumentFormat ? keyof (typeof OFFICE_FIDELITY_FEATURES)[Format] : never) | "other";

/** The consequence of limited feature support in the adapter. */
export type OfficeFidelityImpact = "not-editable" | "may-change-on-save" | "dropped-on-save";

/** An adapter finding, optionally scoped to a location such as a sheet or section. */
export interface OfficeFidelityWarning<Format extends OfficeDocumentFormat> {
  readonly feature: OfficeFidelityFeature<Format>;
  readonly impact: OfficeFidelityImpact;
  readonly message: string;
  readonly location?: string;
}

/**
 * All fidelity warnings known for the current document or proposed save.
 * An empty list means the adapter reported no issues in its checks.
 */
export interface OfficeFidelityManifest<Format extends OfficeDocumentFormat> {
  readonly format: Format;
  readonly warnings: readonly OfficeFidelityWarning<Format>[];
}

/** Input or output bytes of an Office file. */
export interface OfficeDocumentFile<Format extends OfficeDocumentFormat> {
  readonly format: Format;
  readonly bytes: Uint8Array;
}

/** The adapter's editing snapshot and its current fidelity warnings. */
export interface OfficeDocumentSnapshot<Format extends OfficeDocumentFormat, Document> {
  readonly document: Document;
  readonly fidelity: OfficeFidelityManifest<Format>;
}

/** Encoded bytes and the fidelity warnings for that output. */
export interface OfficeDocumentSaveResult<Format extends OfficeDocumentFormat> {
  readonly file: OfficeDocumentFile<Format>;
  readonly fidelity: OfficeFidelityManifest<Format>;
}

/** A format-specific adapter whose editing model and patch operations are chosen by its implementation. */
export interface OfficeDocumentBridge<Format extends OfficeDocumentFormat, Document, Patch> {
  readonly format: Format;

  /**
   * Opens a source file and reports detected fidelity limitations.
   * @param file - The source Office file.
   */
  open(file: OfficeDocumentFile<Format>): Promise<OfficeDocumentSnapshot<Format, Document>>;

  /**
   * Applies one edit and returns an updated snapshot with its full warning list.
   * @param snapshot - The current snapshot, which remains usable if the edit fails.
   * @param patch - The edit to apply to the adapter's document model.
   */
  patch(
    snapshot: OfficeDocumentSnapshot<Format, Document>,
    patch: Patch,
  ): Promise<OfficeDocumentSnapshot<Format, Document>>;

  /**
   * Encodes the snapshot for export, with warnings the caller can show before writing the output.
   * @param snapshot - The edited snapshot to encode.
   */
  save(snapshot: OfficeDocumentSnapshot<Format, Document>): Promise<OfficeDocumentSaveResult<Format>>;
}
