# Résumé PDF export

Call `renderResumePdf` from `@kesher/core` with a `ResumePdf` containing the language (`en` or `he`), title, and ordered sections. Each section has a heading, paragraphs, and optional bullets. The language selects the Typst template and its reading direction. The template gives the PDF a document title and uses semantic headings, paragraphs, and lists.

Configure the local server with `KESHER_TYPST_ADDON`, the absolute path to a trusted Node-API addon. The addon exports `renderPdfUa1(source: string, hebrewFont?: Buffer): Promise<Buffer>`. It compiles the supplied Typst source in-process and exports it with Typst’s PDF/UA-1 standard enabled. Compilation or conformance errors reject the promise. The addon provides the Libertinus Serif fonts. Hebrew exports also need `KESHER_TYPST_HEBREW_FONT` set to the absolute path of a Noto Sans Hebrew TTF or OTF font. The addon must make that font available to Typst as `Noto Sans Hebrew`.

Once configured, run `node --conditions=source --import tsx --test packages/core/src/resume-pdf.test.ts`. The two rendering tests require the addon and the Hebrew test also requires the font. The tests check the PDF signature, language, structure tree, and PDF/UA-1 metadata. A full accessibility check additionally requires validating the rendered files and checking reading order with assistive technology.
