import { describe, expect, it } from "vitest";
import {
  HEADING_ONLY_SKELETON_ERR,
  IMAGE_BLOCK_TEMPLATE_ERR,
  areSkeletonsEqual,
  areSnippetsEqual,
  cloneBlocksWithFreshIds,
  computeFieldSchemaDiff,
  extractHeadingOnlySkeleton,
  extractStructureOnlySkeleton,
  validateBlocksForTemplatePayload,
  validateSkeletonHeadingBlocks,
} from "../templatePayload";
import type { DocBlock } from "../../types/document";
import type { TemplateFieldDef } from "../../types/style";

const ALL_NON_IMAGE_BLOCKS: DocBlock[] = [
  { type: "title", id: "b1", text: "主标题" },
  { type: "subtitle", id: "b2", text: "副标题" },
  { type: "toc", id: "b3", title: "目录", maxLevel: 3 },
  { type: "heading", id: "b4", level: 1, text: "第一章 总则" },
  {
    type: "paragraph",
    id: "b5",
    runs: [{ text: "正文段落", bold: true }],
  },
  {
    type: "list",
    id: "b6",
    ordered: true,
    items: [[{ text: "第一条" }], [{ text: "第二条" }]],
  },
  { type: "quote", id: "b7", text: "引用条款" },
  { type: "code_block", id: "b8", language: "ts", code: "const x = 1;" },
  {
    type: "table",
    id: "b9",
    headers: ["事项", "期限"],
    rows: [["审批", "3 个工作日"]],
    headerRuns: [[{ text: "事项" }], [{ text: "期限" }]],
    rowRuns: [[[{ text: "审批" }], [{ text: "3 个工作日" }]]],
    colWidths: [1, 1],
    colAligns: ["left", "center"],
  },
  {
    type: "section_break",
    id: "b10",
    orientation: "landscape",
    label: "附件节",
  },
  { type: "divider", id: "b11" },
  { type: "page_break", id: "b12" },
];

describe("templatePayload pure helper contract (E04-T05)", () => {
  it("accepts all 12 non-image DocBlock variants, rejects Image blocks, and fails fast on unknown types", () => {
    expect(validateBlocksForTemplatePayload(ALL_NON_IMAGE_BLOCKS)).toBeNull();

    const imageBlock: DocBlock = {
      type: "image",
      id: "img-1",
      src: "assets/seal.png",
      alt: "印章",
    };
    const err = validateBlocksForTemplatePayload(
      [...ALL_NON_IMAGE_BLOCKS, imageBlock],
      "常用内容"
    );
    expect(err).toContain(IMAGE_BLOCK_TEMPLATE_ERR);
    expect(err).toContain("常用内容");

    const bogus = { type: "bogus_block", id: "bad" } as unknown as DocBlock;
    expect(() => validateBlocksForTemplatePayload([bogus])).toThrow();
  });

  it("extracts privacy-safe outline skeleton by default and pure-text/table skeleton optionally without images", () => {
    const docWithImage: DocBlock[] = [
      ...ALL_NON_IMAGE_BLOCKS,
      { type: "image", id: "img-2", src: "https://example.com/a.png", alt: "图" },
    ];

    const outlineOnly = extractStructureOnlySkeleton(docWithImage);
    expect(outlineOnly.map((b) => b.type)).toEqual([
      "title",
      "subtitle",
      "toc",
      "heading",
      "section_break",
      "divider",
      "page_break",
    ]);
    // Every extracted block gets a fresh distinct ID
    for (let i = 0; i < outlineOnly.length; i += 1) {
      expect(outlineOnly[i].id).toMatch(/^skel_/);
    }

    const pureTextAndTables = extractStructureOnlySkeleton(docWithImage, {
      includeProseAndTables: true,
      seedPrefix: "tpl",
    });
    expect(pureTextAndTables).toHaveLength(ALL_NON_IMAGE_BLOCKS.length);
    expect(pureTextAndTables.some((b) => b.type === "image")).toBe(false);
    expect(pureTextAndTables.some((b) => b.type === "table")).toBe(true);
    expect(pureTextAndTables[0].id).toMatch(/^tpl_/);
  });

  it("deep-clones runs and table matrices cleanly with fresh block IDs", () => {
    const source = ALL_NON_IMAGE_BLOCKS.slice(4, 9);
    const cloned = cloneBlocksWithFreshIds(source, "snip");
    expect(cloned).toHaveLength(source.length);
    expect(cloned[0].id).not.toBe(source[0].id);

    const clonedPara = cloned[0];
    const srcPara = source[0];
    if (clonedPara.type === "paragraph" && srcPara.type === "paragraph") {
      clonedPara.runs[0].text = "已修改";
      expect(srcPara.runs[0].text).toBe("正文段落");
    }

    const clonedTable = cloned[4];
    const srcTable = source[4];
    if (clonedTable.type === "table" && srcTable.type === "table") {
      clonedTable.rows[0][0] = "变更";
      expect(srcTable.rows[0][0]).toBe("审批");
    }
  });

  it("computes field schema diff and intersects removed/modified keys with filled doc fields", () => {
    const beforeFields: TemplateFieldDef[] = [
      {
        key: "doc_no",
        label: "发文字号",
        sourceKind: "customToken",
        locations: ["prefixBody"],
        required: true,
      },
      {
        key: "signer",
        label: "签发人",
        sourceKind: "customToken",
        locations: ["suffixTable"],
        required: false,
      },
      {
        key: "keep_unchanged",
        label: "保留字段",
        sourceKind: "customToken",
        locations: ["header"],
        required: false,
      },
    ];
    const afterFields: TemplateFieldDef[] = [
      {
        key: "doc_no",
        label: "公文发文字号",
        sourceKind: "customToken",
        locations: ["prefixBody", "header"],
        required: true,
      },
      {
        key: "keep_unchanged",
        label: "保留字段",
        sourceKind: "customToken",
        locations: ["header"],
        required: false,
      },
      {
        key: "issue_date",
        label: "成文日期",
        sourceKind: "customToken",
        locations: ["suffixBody"],
        required: false,
      },
    ];

    const diff = computeFieldSchemaDiff(beforeFields, afterFields, {
      doc_no: "国办发〔2026〕1号",
      signer: "   ",
      keep_unchanged: "保密",
    });

    expect(diff.added.map((f) => f.key)).toEqual(["issue_date"]);
    expect(diff.removed.map((f) => f.key)).toEqual(["signer"]);
    expect(diff.modified.map((m) => m.key)).toEqual(["doc_no"]);
    expect(diff.affectedFilledKeys).toEqual(["doc_no"]);
  });

  it("compares skeletons and snippets structurally for UI dirty indicators", () => {
    expect(areSkeletonsEqual(undefined, null)).toBe(true);
    expect(
      areSkeletonsEqual(
        { version: 1, blocks: [{ type: "heading", id: "h1", level: 1, text: "A" }] },
        { version: 1, blocks: [{ type: "heading", id: "h1", level: 1, text: "A" }] }
      )
    ).toBe(true);
    expect(
      areSkeletonsEqual(
        { version: 1, blocks: [{ type: "heading", id: "h1", level: 1, text: "A" }] },
        undefined
      )
    ).toBe(false);
    expect(
      areSnippetsEqual(
        [],
        undefined
      )
    ).toBe(true);
  });

  it("enforces U2 heading-only skeleton validation and filters extractHeadingOnlySkeleton strictly to headings", () => {
    const validHeadings: DocBlock[] = [
      { type: "heading", id: "h1", level: 1, text: "第一章" },
      { type: "heading", id: "h2", level: 2, text: "第一节" },
    ];
    expect(validateSkeletonHeadingBlocks(validHeadings)).toBeNull();
    expect(
      validateSkeletonHeadingBlocks([
        { type: "image", id: "img", src: "assets/logo.png", alt: "logo" },
      ])
    ).toContain(IMAGE_BLOCK_TEMPLATE_ERR);

    for (const blk of ALL_NON_IMAGE_BLOCKS) {
      if (blk.type === "heading") {
        expect(validateSkeletonHeadingBlocks([blk])).toBeNull();
      } else {
        expect(validateSkeletonHeadingBlocks([blk])).toContain(
          HEADING_ONLY_SKELETON_ERR
        );
      }
    }

    const extracted = extractHeadingOnlySkeleton(ALL_NON_IMAGE_BLOCKS, "u2skel");
    expect(extracted).toHaveLength(1);
    expect(extracted[0].type).toBe("heading");
    expect(extracted[0].id).toMatch(/^u2skel_/);
    expect(extracted[0].id).not.toBe("b4");
  });
});
