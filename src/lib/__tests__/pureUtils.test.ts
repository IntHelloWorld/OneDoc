import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocDocument } from "../../types/document";
import { canonicalJsonStringify, sha256HexUtf8 } from "../crypto/canonicalHash";
import {
  applySingleMatchReplace,
  collectDocumentMatches,
  escapeRegExp,
  replaceAllInDocumentBlocks,
  replaceInRuns,
} from "../docSearch";
import {
  collectBaselineBlockIds,
  collectStyleFontList,
  extractHeadingRenumberChanges,
  isPlainTextJsonFile,
  parsePdfPages,
  pdfTextToDocument,
} from "../docUtils";
import {
  classifyImageSrc,
  formatTruncatedRemoteUrl,
  isSafeImageSrc,
} from "../imagePolicy";
import {
  astToMarkdown,
  markdownToAst,
  parseInlineRuns,
  runsToMarkdown,
} from "../markdown/index";
import { isUnnumberedHeadingTitle } from "../numbering/index";
import { resolveExportOutputPath, resolveWorkspacePath } from "../pathUtils";

describe("crypto/canonicalHash", () => {
  it("matches FIPS 180-4 SHA-256 test vectors", () => {
    expect(sha256HexUtf8("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    expect(sha256HexUtf8("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
  });

  it("canonicalJsonStringify sorts keys deterministically and omits undefined", () => {
    const a = { b: 1, a: { y: undefined, x: 2, a: 3 } };
    const b = { a: { a: 3, x: 2 }, b: 1 };
    expect(canonicalJsonStringify(a)).toBe(canonicalJsonStringify(b));
    expect(canonicalJsonStringify(a)).toBe('{"a":{"a":3,"x":2},"b":1}');
  });
});

describe("imagePolicy", () => {
  it("classifies safe .od assets, raster data URIs (incl. bmp), and http(s) URLs", () => {
    expect(classifyImageSrc("assets/a1b2c3d4.png")).toBe("od-asset");
    expect(classifyImageSrc("data:image/bmp;base64,Qk0=")).toBe("raster-data-uri");
    expect(classifyImageSrc("https://example.com/a.png")).toBe("remote-http");
    expect(isSafeImageSrc("assets/img_1.webp")).toBe(true);
  });

  it("rejects traversal, subdirectories, svg/tiff data URIs, and local filesystem paths", () => {
    for (const bad of [
      "",
      "assets/.",
      "assets/..",
      "assets/sub/img.png",
      "../secret.png",
      "C:\\Windows\\win.ini",
      "/etc/passwd",
      "file:///tmp/a.png",
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zz4=",
      "data:image/tiff;base64,SUkqAA==",
    ]) {
      expect(classifyImageSrc(bad), bad).toBe("unsafe");
      expect(isSafeImageSrc(bad), bad).toBe(false);
    }
  });

  it("truncates long remote URLs while extracting hostname", () => {
    const longUrl = "https://cdn.example.org/" + "a".repeat(80) + ".png";
    const info = formatTruncatedRemoteUrl(longUrl);
    expect(info.host).toBe("cdn.example.org");
    expect(info.displayUrl.length).toBe(64);
    expect(info.displayUrl.endsWith("...")).toBe(true);
  });
});

describe("docUtils & pathUtils", () => {
  it("collects baseline block IDs across doc and pendingDiff", () => {
    const doc: DocDocument = {
      id: "d1",
      title: "T",
      styleProfileId: "modern-report",
      updatedAt: "2026-01-01T00:00:00Z",
      blocks: [{ type: "paragraph", id: "p1", runs: [{ text: "a" }] }],
    };
    const ids = collectBaselineBlockIds(doc, {
      id: "diff1",
      summary: "s",
      baseBlocks: [{ type: "paragraph", id: "p-old", runs: [{ text: "o" }] }],
      proposedBlocks: [{ type: "paragraph", id: "p-new", runs: [{ text: "n" }] }],
      entries: [],
    });
    expect([...ids].sort()).toEqual(["p-new", "p-old", "p1"]);
  });

  it("extracts heading renumber changes, style font lists, and PDF page sections", () => {
    const changes = extractHeadingRenumberChanges(
      [{ type: "heading", id: "h1", level: 1, numPrefix: "1. ", text: "Intro" }],
      [{ type: "heading", id: "h1", level: 1, numPrefix: "2. ", text: "Intro" }]
    );
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ oldPrefix: "1. ", newPrefix: "2. " });

    const fonts = collectStyleFontList(BUILTIN_STYLE_PRESETS[0]);
    expect(fonts.length).toBeGreaterThan(0);
    expect(new Set(fonts).size).toBe(fonts.length);

    expect(isPlainTextJsonFile("txt", "config.JSON")).toBe(true);
    expect(isPlainTextJsonFile("od", "config.json")).toBe(false);

    const pages = parsePdfPages("--- 第 1 页 ---\n第一段\n\n第二段\n--- 第 2 页 ---\n第三段");
    expect(pages).toHaveLength(2);
    const pdfDoc = pdfTextToDocument(
      "--- 第 1 页 ---\n第一段\n\n第二段",
      "report.pdf",
      "modern-report"
    );
    expect(pdfDoc.title).toBe("report");
    expect(pdfDoc.blocks).toHaveLength(3);
  });

  it("resolves workspace and export paths consistently", () => {
    expect(resolveExportOutputPath("out.docx", "C:\\ws", "default.docx")).toEqual({
      isExplicit: true,
      path: "C:\\ws\\out.docx",
    });
    expect(resolveExportOutputPath(undefined, "/tmp/ws", "default.docx")).toEqual({
      isExplicit: false,
      path: "/tmp/ws/default.docx",
    });
    expect(
      resolveWorkspacePath("docs/a.od", "/tmp/ws", [
        { path: "/tmp/ws/docs/a.od", relativePath: "docs/a.od" },
      ])
    ).toBe("/tmp/ws/docs/a.od");
  });
});

describe("docSearch", () => {
  it("finds and replaces matches across styled runs and updates document title", () => {
    expect(escapeRegExp("a+b*(c)?")).toBe("a\\+b\\*\\(c\\)\\?");

    const runs = replaceInRuns(
      [{ text: "Hello " }, { text: "world", bold: true }, { text: "!" }],
      4,
      9,
      "OneDoc"
    );
    expect(runs.map((r) => r.text).join("")).toBe("HellOneDocld!");

    const doc: DocDocument = {
      id: "d1",
      title: "Alpha Title",
      styleProfileId: "modern-report",
      updatedAt: "2026-01-01T00:00:00Z",
      blocks: [
        { type: "title", id: "t1", text: "Alpha Title" },
        {
          type: "paragraph",
          id: "p1",
          runs: [{ text: "Alpha " }, { text: "beta alpha", bold: true }],
        },
        {
          type: "table",
          id: "tb1",
          headers: ["Col Alpha"],
          rows: [["val alpha"]],
        },
      ],
    };

    const matches = collectDocumentMatches(doc, "alpha", false);
    expect(matches).toHaveLength(5);

    const single = applySingleMatchReplace(doc, matches[0], "Omega");
    expect(single.title).toBe("Omega Title");

    const all = replaceAllInDocumentBlocks(doc, "alpha", "Omega", false);
    expect(all.totalCount).toBe(5);
    expect(all.doc.title).toBe("Omega Title");
  });
});

describe("markdown codec & unique isUnnumberedHeadingTitle", () => {
  it("round-trips inline styles and block directives cleanly", () => {
    const runs = parseInlineRuns(
      'Normal **bold** *italic* ***both*** `code` <u>under</u> <span style="color:#C00000">red</span>'
    );
    expect(runsToMarkdown(runs)).toBe(
      'Normal **bold** *italic* ***both*** `code` <u>under</u> <span style="color:#C00000">red</span>'
    );

    const md = [
      "# Main Title",
      "",
      "## Section One",
      "",
      "Body with **bold** text.",
      "",
      "| A | B |",
      "| :--- | ---: |",
      "| 1 | 2 |",
      "",
      "<!-- onedoc:toc maxLevel=2 title=\"Contents\" -->",
      "",
      "<!-- onedoc:section orientation=\"landscape\" -->",
    ].join("\n");

    const ast = markdownToAst(md);
    const out = astToMarkdown(ast);
    expect(out).toContain("# Main Title");
    expect(out).toContain("## Section One");
    expect(out).toContain("<!-- onedoc:toc");
    expect(out).toContain("<!-- onedoc:section");
  });

  it("isUnnumberedHeadingTitle matches default & custom unnumbered lists only at H1", () => {
    const num = BUILTIN_STYLE_PRESETS[2].numbering;
    expect(isUnnumberedHeadingTitle("摘要", 1, num)).toBe(true);
    expect(isUnnumberedHeadingTitle("摘要", 2, num)).toBe(false);
    expect(isUnnumberedHeadingTitle("参考文献", 1, num)).toBe(true);
    expect(isUnnumberedHeadingTitle("研究背景", 1, num)).toBe(false);
  });
});
