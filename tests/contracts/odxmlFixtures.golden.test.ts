import { describe, expect, it } from "vitest";
import {
  blocksToOdXml,
  buildVirtualOutline,
  computeOdXmlRevision,
  odXmlToBlocks,
  readOdXmlSlice,
  reconcileBlockIds,
  serializeBlocksWithLineMap,
} from "../../src/lib/odxml";
import type { DocBlock } from "../../src/types/document";
import {
  listRepoDir,
  readRepoTextFile,
  repoPathExists,
} from "../setup/fixtureIo.mjs";

function normalizeLf(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

const FIXTURE_DIR_PARTS = ["src-tauri", "tests", "fixtures", "odxml"] as const;
const allInFiles = listRepoDir(...FIXTURE_DIR_PARTS)
  .filter((f) => f.endsWith(".in.xml"))
  .sort();

describe("odXmlCodec golden: all 16 cross-language fixtures (01..16, no-profile mode)", () => {
  it("discovers all 16 cross-language ODXML fixture pairs (01..16)", () => {
    expect(allInFiles).toHaveLength(16);
  });

  for (const inFile of allInFiles) {
    const outFile = inFile.replace(/\.in\.xml$/, ".out.xml");

    it(`matches settled canonical output & 0-warning 2nd-save byte stability for ${inFile}`, () => {
      expect(repoPathExists(...FIXTURE_DIR_PARTS, outFile)).toBe(true);

      const inputXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, inFile));
      const expectedXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, outFile));

      // No-profile mode: compare TS odXmlToBlocks -> blocksToOdXml directly against settled golden XML
      const parsed = odXmlToBlocks(inputXml);
      expect(parsed.error).toBeUndefined();
      if (inFile === "01-missing-dup-reserved-ids.in.xml") {
        expect(parsed.blocks.map((b) => b.id)).toEqual([
          "ttl1",
          "sub1",
          "s1",
          "p2",
          "p1",
          "p3",
          "l1",
          "q1",
          "c1",
          "t1",
          "img1",
          "toc1",
          "sb1",
          "hr1",
          "pb1",
        ]);
      }

      const actualXml = blocksToOdXml(parsed.blocks);
      expect(actualXml).toBe(expectedXml);

      // Idempotency / 2nd-save stability: re-parsing canonical output must yield 0 warnings & identical bytes
      const reparsed = odXmlToBlocks(actualXml);
      expect(reparsed.error).toBeUndefined();
      expect(reparsed.warnings).toEqual([]);
      expect(blocksToOdXml(reparsed.blocks)).toBe(expectedXml);
    });
  }
});

const DOC_FIXTURE_DIR_PARTS = [
  "src-tauri",
  "tests",
  "fixtures",
  "odxml",
  "doc",
] as const;
const docInFiles = listRepoDir(...DOC_FIXTURE_DIR_PARTS)
  .filter((f) => f.endsWith(".in.xml"))
  .sort();

describe("odXmlCodec golden: document-level <od-fields> fixtures (doc/01..03)", () => {
  it("discovers all 3 document-level ODXML fixture pairs", () => {
    expect(docInFiles).toHaveLength(3);
  });

  for (const inFile of docInFiles) {
    const outFile = inFile.replace(/\.in\.xml$/, ".out.xml");

    it(`matches Rust canonical output, parsed fields, lineMap offset & idempotency for doc/${inFile}`, () => {
      expect(repoPathExists(...DOC_FIXTURE_DIR_PARTS, outFile)).toBe(true);

      const inputXml = normalizeLf(readRepoTextFile(...DOC_FIXTURE_DIR_PARTS, inFile));
      const expectedXml = normalizeLf(readRepoTextFile(...DOC_FIXTURE_DIR_PARTS, outFile));

      const parsed = odXmlToBlocks(inputXml);
      expect(parsed.error).toBeUndefined();

      if (inFile === "01-fields-with-blocks.in.xml") {
        expect(parsed.fields).toEqual({
          alpha: "A < B > C",
          empty_field: "",
          issuer: "办公厅",
          z_dept: "研发中心 & 架构组",
        });
        expect(parsed.blocks).toHaveLength(2);
        const withFields = serializeBlocksWithLineMap(parsed.blocks, {
          fields: parsed.fields,
        });
        const withoutFields = serializeBlocksWithLineMap(parsed.blocks);
        expect(withFields.lineMap.get(parsed.blocks[0].id)).toEqual([9, 9]);
        expect(withFields.lineMap.get(parsed.blocks[1].id)).toEqual([10, 10]);
        expect(withoutFields.lineMap.get(parsed.blocks[0].id)).toEqual([3, 3]);
      } else if (inFile === "02-fields-only-empty-body.in.xml") {
        expect(parsed.blocks).toEqual([]);
        expect(parsed.fields).toEqual({
          doc_no: "国发〔2026〕1号",
          recipient: "国务院各部委",
        });
      } else if (inFile === "03-empty-fields-omitted.in.xml") {
        expect(parsed.blocks).toHaveLength(1);
        expect(parsed.fields).toBeUndefined();
      }

      const actualXml = blocksToOdXml(
        parsed.blocks,
        parsed.fields ? { fields: parsed.fields } : undefined
      );
      expect(actualXml).toBe(expectedXml);

      const reparsed = odXmlToBlocks(actualXml);
      expect(reparsed.error).toBeUndefined();
      expect(reparsed.warnings).toEqual([]);
      expect(reparsed.fields).toEqual(parsed.fields);
      expect(
        blocksToOdXml(
          reparsed.blocks,
          reparsed.fields ? { fields: reparsed.fields } : undefined
        )
      ).toBe(expectedXml);
    });
  }
});

describe("odXmlCodec B6/B9 aligned serialization & security invariants", () => {
  it("serializes empty <ul> and <ol> across two lines matching Rust writer (#14)", () => {
    const ulXml = blocksToOdXml([
      { type: "list", id: "l1", ordered: false, items: [] },
    ]);
    const olXml = blocksToOdXml([
      { type: "list", id: "l2", ordered: true, items: [] },
    ]);
    expect(ulXml).toContain("  <ul>\n  </ul>");
    expect(olXml).toContain("  <ol>\n  </ol>");
  });

  it("pads jagged table rows to header/max column count matching Rust writer (#16a)", () => {
    const blocks: DocBlock[] = [
      {
        type: "table",
        id: "t1",
        headers: ["A", "B", "C"],
        rows: [["1"], ["甲", "乙"]],
      },
    ];
    const xml = blocksToOdXml(blocks);
    expect(xml).toContain("<tr><td>1</td><td></td><td></td></tr>");
    expect(xml).toContain("<tr><td>甲</td><td>乙</td><td></td></tr>");
  });

  it("omits whitespace-only decorative attributes while preserving explicit empty SectionBreak header/footer (#16b/#16c)", () => {
    const blocks: DocBlock[] = [
      { type: "heading", id: "h1", level: 2, numPrefix: "   ", text: "纯标题" },
      { type: "quote", id: "q1", text: "内容", title: "   " },
      { type: "code_block", id: "c1", language: "  ", code: "x" },
      { type: "toc", id: "toc1", title: "  ", maxLevel: 2 },
      {
        type: "section_break",
        id: "sb1",
        breakType: "nextPage",
        headerText: "",
        footerText: "",
        label: "  ",
      },
    ];
    const xml = blocksToOdXml(blocks);
    expect(xml).toContain("  <h2>纯标题</h2>");
    expect(xml).toContain("  <blockquote>内容</blockquote>");
    expect(xml).toContain("  <pre><code><![CDATA[x]]></code></pre>");
    expect(xml).toContain('  <od-toc max-level="2" />');
    expect(xml).toContain(
      '  <od-section-break break-type="nextPage" header-text="" footer-text="" />'
    );
    expect(xml).not.toContain("label=");
  });

  it("enforces single-segment assets/ and 6 raster data URI types on both read and write (#15)", () => {
    const input = `<od-doc version="1">
  <figure id="i1"><img src="data:image/tiff;base64,SUkqAA==" /></figure>
  <figure id="i2"><img src="data:image/tif;base64,SUkqAA==" /></figure>
  <figure id="i3"><img src="assets/sub/nested.png" /></figure>
  <figure id="i4"><img src="assets/.." /></figure>
  <figure id="i5"><img src="assets/." /></figure>
</od-doc>`;
    const parsed = odXmlToBlocks(input);
    expect(parsed.error).toBeUndefined();
    expect(parsed.warnings).toHaveLength(5);
    for (const block of parsed.blocks) {
      expect(block.type).toBe("image");
      if (block.type === "image") {
        expect(block.src).toBe("");
      }
    }

    // Write-side guard: direct AST with disallowed src must serialize as src=""
    const directXml = blocksToOdXml([
      { type: "image", id: "img1", src: "assets/sub/escape.png" },
      { type: "image", id: "img2", src: "data:image/tiff;base64,SUkqAA==" },
      { type: "image", id: "img3", src: "assets/ok_01.bmp" },
    ]);
    expect(directXml).toContain('<figure><img src="" /></figure>');
    expect(directXml).not.toContain("escape.png");
    expect(directXml).not.toContain("image/tiff");
    expect(directXml).toContain('<figure><img src="assets/ok_01.bmp" /></figure>');
  });
});

describe("odXmlCodec: reconcileBlockIds, virtual outline, and slice reading", () => {
  it("reconciles block IDs across edits without reusing deleted IDs", () => {
    const oldBlocks: DocBlock[] = [
      { type: "heading", id: "s1", level: 1, text: "引言" },
      { type: "paragraph", id: "p1", runs: [{ text: "原始第一段内容，保持不变。" }] },
      { type: "paragraph", id: "p2", runs: [{ text: "这段将被彻底删除不再保留。" }] },
      { type: "paragraph", id: "p3", runs: [{ text: "第三段文字略有微调的原始版本。" }] },
    ];
    const newBlocks: DocBlock[] = [
      { type: "heading", id: "tmp1", level: 1, text: "引言" },
      { type: "paragraph", id: "tmp2", runs: [{ text: "原始第一段内容，保持不变。" }] },
      { type: "paragraph", id: "tmp3", runs: [{ text: "第三段文字略有微调的新版本。" }] },
      { type: "paragraph", id: "tmp4", runs: [{ text: "全新插入的末尾段落。" }] },
    ];

    const reconciled = reconcileBlockIds(oldBlocks, newBlocks);
    expect(reconciled[0].id).toBe("s1");
    expect(reconciled[1].id).toBe("p1");
    expect(reconciled[2].id).toBe("p3"); // matched by similarity DP
    // Fresh ID must NOT reuse deleted "p2"
    expect(reconciled[3].id).not.toBe("p2");
    expect(reconciled[3].id).toBe("p4");
  });

  it("computes deterministic revision hashes, virtual outlines, and bounded slices", () => {
    const blocks: DocBlock[] = [
      { type: "title", id: "ttl1", text: "测试文档" },
      { type: "heading", id: "s1", level: 1, text: "第一章" },
      { type: "paragraph", id: "p1", runs: [{ text: "段落一" }] },
      { type: "heading", id: "s2", level: 1, text: "第二章" },
      { type: "paragraph", id: "p2", runs: [{ text: "段落二" }] },
    ];
    const xml = blocksToOdXml(blocks);
    const rev1 = computeOdXmlRevision(xml);
    const rev2 = computeOdXmlRevision(xml);
    expect(rev1).toBe(rev2);
    expect(rev1.length).toBeGreaterThanOrEqual(8);

    const outline = buildVirtualOutline(xml);
    expect(outline.map((s) => s.sectionId)).toContain("s1");
    expect(outline.map((s) => s.sectionId)).toContain("s2");

    const slice = readOdXmlSlice(xml, { sectionId: "s2" });
    expect(slice.docRevision).toBe(rev1);
    expect(slice.revision).toBe(computeOdXmlRevision(slice.content));
    expect(slice.revision).not.toBe(rev1);
    expect(slice.content).toContain("第二章");
    expect(slice.content).toContain("段落二");
    expect(slice.content).not.toContain("段落一");
  });
});
