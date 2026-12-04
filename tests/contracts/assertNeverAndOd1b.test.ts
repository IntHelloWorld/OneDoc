import { beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../src/presets/stylePresets";
import type { DocBlock, DocDocument } from "../../src/types/document";
import { assertNever } from "../../src/lib/assertNever";
import { computeBlockDiff } from "../../src/lib/docDiff";
import { lintDocument } from "../../src/lib/docLinter";
import { collectDocumentMatches } from "../../src/lib/docSearch";
import { astToMarkdown } from "../../src/lib/markdown/index";
import { checkHeadingNumberingCompliance } from "../../src/lib/numbering/index";
import {
  blocksToOdXml,
  getBlockTextForSimilarity,
  normalizeBlocksAgainstProfile,
  searchCurrentDocument,
} from "../../src/lib/odxml/index";

const invokeMock = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  compileOdPreviewBase64,
  exportDocx,
  exportDocxRedline,
  exportPdf,
} from "../../src/lib/tauri/documentApi";

const GOV_STYLE = BUILTIN_STYLE_PRESETS[1];

describe("PR-3c-3: fail-fast assertNever exhaustiveness guard", () => {
  it("throws an explicit error with context and variant name (zero silent fallback)", () => {
    const bogus = { type: "future_block", id: "bad-1" } as never;
    expect(() => assertNever(bogus, "testContext")).toThrow(
      /Unexpected exhaustive value in testContext: future_block/
    );
    expect(() => assertNever("bogus" as never)).toThrow(
      /Unexpected exhaustive value: bogus/
    );
  });

  it("fails fast on unknown DocBlock variants across odxml, markdown, numbering, docDiff, docLinter, and docSearch", () => {
    const unknownBlock = {
      type: "unknown_future_block",
      id: "x-1",
    } as unknown as DocBlock;
    const bogusDoc: DocDocument = {
      id: "d-bogus",
      title: "Bogus",
      styleProfileId: GOV_STYLE.id,
      updatedAt: "2026-01-01T00:00:00Z",
      blocks: [unknownBlock],
    };

    expect(() => blocksToOdXml([unknownBlock])).toThrow(/serializeBlock/);
    expect(() =>
      normalizeBlocksAgainstProfile([unknownBlock], GOV_STYLE)
    ).toThrow(/normalizeBlocksAgainstProfile/);
    expect(() => getBlockTextForSimilarity(unknownBlock)).toThrow(
      /getBlockTextForSimilarity/
    );
    expect(() =>
      searchCurrentDocument({
        xml: "",
        blocks: [unknownBlock],
        lineMap: new Map(),
        numbering: GOV_STYLE.numbering,
        corruptError: null,
        query: "x",
        regex: false,
        caseSensitive: false,
        maxResults: 10,
      })
    ).toThrow(/countBlockChars/);
    expect(() => astToMarkdown(bogusDoc)).toThrow(/astToMarkdown/);
    expect(() => lintDocument(bogusDoc, GOV_STYLE)).toThrow(
      /lintDocument:empty-block/
    );
    expect(() => collectDocumentMatches(bogusDoc, "x", false)).toThrow(
      /collectDocumentMatches/
    );
    expect(() =>
      checkHeadingNumberingCompliance(
        [
          { type: "heading", id: "h1", level: 1, text: "Chapter" },
          unknownBlock,
        ],
        GOV_STYLE.numbering
      )
    ).toThrow(/extractBlockBodyText/);

    const modifiedUnknown = {
      type: "unknown_future_block",
      id: "x-1",
      extra: 2,
    } as unknown as DocBlock;
    expect(() =>
      computeBlockDiff([unknownBlock], [modifiedUnknown])
    ).toThrow(/getBlockPlainTextForInlineDiff/);
  });
});

describe("PR-3c-3 (OD-1 B): documentApi passes raw doc directly without TS numPrefix injection", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue("ok");
  });

  const rawDoc: DocDocument = {
    id: "doc-od1b",
    title: "OD-1 B Test",
    styleProfileId: GOV_STYLE.id,
    updatedAt: "2026-01-01T00:00:00Z",
    blocks: [
      { type: "heading", id: "h1", level: 1, text: "总体要求" },
      { type: "heading", id: "h2", level: 2, text: "工作目标" },
      { type: "paragraph", id: "p1", runs: [{ text: "正文内容" }] },
    ],
  };

  it("passes unmodified rawDoc to export_docx, export_pdf, compile_od_preview_base64, and export_docx_redline even when numbering.enabled is true", async () => {
    expect(GOV_STYLE.numbering.enabled).toBe(true);

    await exportDocx(rawDoc, GOV_STYLE, "/out/a.docx", "/ws", "/ws/a.od");
    expect(invokeMock).toHaveBeenNthCalledWith(1, "export_docx", {
      doc: rawDoc,
      style: GOV_STYLE,
      outputPath: "/out/a.docx",
      workspaceRoot: "/ws",
      odPath: "/ws/a.od",
    });
    const sentExportDoc = (invokeMock.mock.calls[0][1] as { doc: DocDocument }).doc;
    expect(sentExportDoc).toBe(rawDoc);
    expect(
      sentExportDoc.blocks[0].type === "heading" &&
        sentExportDoc.blocks[0].numPrefix
    ).toBeUndefined();

    await exportPdf(rawDoc, GOV_STYLE, "/out/a.pdf", "/ws", null, "/ws/a.od");
    expect(invokeMock).toHaveBeenNthCalledWith(2, "export_pdf", {
      doc: rawDoc,
      style: GOV_STYLE,
      outputPath: "/out/a.pdf",
      workspaceRoot: "/ws",
      htmlContent: null,
      odPath: "/ws/a.od",
    });

    await compileOdPreviewBase64(rawDoc, GOV_STYLE, "/ws/a.od", "/ws");
    expect(invokeMock).toHaveBeenNthCalledWith(3, "compile_od_preview_base64", {
      doc: rawDoc,
      style: GOV_STYLE,
      odPath: "/ws/a.od",
      workspaceRoot: "/ws",
    });

    const proposedDoc: DocDocument = {
      ...rawDoc,
      blocks: [
        ...rawDoc.blocks,
        { type: "heading", id: "h3", level: 1, text: "实施步骤" },
      ],
    };
    await exportDocxRedline(
      rawDoc,
      proposedDoc,
      GOV_STYLE,
      "/out/redline.docx",
      "Reviewer",
      "/ws/a.od"
    );
    expect(invokeMock).toHaveBeenNthCalledWith(4, "export_docx_redline", {
      baseDoc: rawDoc,
      proposedDoc,
      style: GOV_STYLE,
      outputPath: "/out/redline.docx",
      author: "Reviewer",
      odPath: "/ws/a.od",
    });
  });
});
