import { describe, expect, it } from "vitest";
import {
  blocksToOdXml,
  buildVirtualOutline,
  computeOdXmlRevision,
  odXmlToBlocks,
  readOdXmlSlice,
  reconcileBlockIds,
} from "../odXmlCodec";
import type { DocBlock } from "../../types/document";
import {
  listRepoDir,
  readRepoTextFile,
  repoPathExists,
} from "../../../tests/setup/fixtureIo.mjs";

function normalizeLf(s: string): string {
  return s.replace(/\r\n/g, "\n");
}

const FIXTURE_DIR_PARTS = ["src-tauri", "tests", "fixtures", "odxml"] as const;
const allInFiles = listRepoDir(...FIXTURE_DIR_PARTS).filter((f) =>
  f.endsWith(".in.xml")
);
// Per §2.4: fixtures 01..12 + #13 (13-heading-numbered-true, settled to TS form) MUST pass on TS today.
// Fixtures #14, #15, #16 represent TS-side Phase 1 PR-1a alignment targets.
const passingFixtures = allInFiles.filter((f) => /^(0[1-9]|1[0-3])-/.test(f));
const phase1DriftFixtures = allInFiles.filter((f) => /^(1[4-6])-/.test(f));

describe("odXmlCodec golden: cross-language fixtures 01..13 (no-profile mode)", () => {
  it("discovers all 13 TS-passing cross-language ODXML fixture pairs (01..13) and 3 Phase 1 drift pairs (14..16)", () => {
    expect(passingFixtures).toHaveLength(13);
    expect(phase1DriftFixtures).toHaveLength(3);
    expect(passingFixtures.length + phase1DriftFixtures.length).toBe(
      allInFiles.length
    );
  });

  for (const inFile of passingFixtures) {
    const outFile = inFile.replace(/\.in\.xml$/, ".out.xml");

    it(`matches settled canonical output & 0-warning idempotency for ${inFile}`, () => {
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

      // Idempotency: re-parsing canonical output must yield 0 warnings & identical XML
      const reparsed = odXmlToBlocks(actualXml);
      expect(reparsed.error).toBeUndefined();
      expect(reparsed.warnings).toEqual([]);
      expect(blocksToOdXml(reparsed.blocks)).toBe(expectedXml);
    });
  }
});

describe("odXmlCodec golden: Phase 1 drift fixtures (#14-#16) & known B6/B9 drifts", () => {
  for (const inFile of phase1DriftFixtures) {
    const outFile = inFile.replace(/\.in\.xml$/, ".out.xml");
    it(`characterizes ${inFile} parses cleanly today while diverging from settled Phase 1 output`, () => {
      expect(repoPathExists(...FIXTURE_DIR_PARTS, outFile)).toBe(true);
      const inputXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, inFile));
      const expectedXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, outFile));
      const parsed = odXmlToBlocks(inputXml);
      expect(parsed.error).toBeUndefined();
      expect(blocksToOdXml(parsed.blocks)).not.toBe(expectedXml);
    });

    it.fails(
      `[Phase 1 drift fixture] ${inFile} matches settled spec after PR-1a`,
      () => {
        const inputXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, inFile));
        const expectedXml = normalizeLf(readRepoTextFile(...FIXTURE_DIR_PARTS, outFile));
        const parsed = odXmlToBlocks(inputXml);
        expect(parsed.error).toBeUndefined();
        expect(blocksToOdXml(parsed.blocks)).toBe(expectedXml);
      }
    );
  }

  // Known Phase 1 drift B9 (#14): TS outputs single-line empty <ul></ul> whereas Rust outputs 2 lines.
  it("characterizes current TS single-line empty list output before B9 fix", () => {
    const blocks: DocBlock[] = [{ type: "list", id: "l1", ordered: false, items: [] }];
    expect(blocksToOdXml(blocks)).toContain("  <ul></ul>");
  });

  it.fails(
    "[B9 Phase 1 · #14] serializes empty list across two lines matching Rust writer",
    () => {
      const blocks: DocBlock[] = [{ type: "list", id: "l1", ordered: false, items: [] }];
      const xml = blocksToOdXml(blocks);
      expect(xml).toContain("  <ul>\n  </ul>");
    }
  );

  // Known Phase 1 drift B9 (#16a): TS outputs jagged table rows verbatim whereas Rust pads <td> to header_cols.
  it("characterizes current TS unpadded jagged table row before B9 fix", () => {
    const blocks: DocBlock[] = [
      { type: "table", id: "t1", headers: ["A", "B", "C"], rows: [["1"]] },
    ];
    expect(blocksToOdXml(blocks)).toContain("<tr><td>1</td></tr>");
  });

  it.fails(
    "[B9 Phase 1 · #16a] pads jagged table rows to header column count matching Rust writer",
    () => {
      const blocks: DocBlock[] = [
        {
          type: "table",
          id: "t1",
          headers: ["A", "B", "C"],
          rows: [["1"]],
        },
      ];
      const xml = blocksToOdXml(blocks);
      expect(xml).toContain("<tr><td>1</td><td></td><td></td></tr>");
    }
  );

  // Known Phase 1 drift B9 (#16b): TS emits decorative empty attrs (e.g. data-title="   ") whereas Rust omits whitespace-only decorative attrs.
  it("characterizes current TS whitespace decorative attribute emission before B9 fix", () => {
    const blocks: DocBlock[] = [
      { type: "quote", id: "q1", text: "内容", title: "   " },
    ];
    expect(blocksToOdXml(blocks)).toContain('  <blockquote data-title="   ">内容</blockquote>');
  });

  it.fails(
    "[B9 Phase 1 · #16b] omits whitespace-only decorative attributes matching Rust writer",
    () => {
      const blocks: DocBlock[] = [
        { type: "quote", id: "q1", text: "内容", title: "   " },
      ];
      const xml = blocksToOdXml(blocks);
      expect(xml).toContain("  <blockquote>内容</blockquote>");
    }
  );

  // Preserved TS semantics (#16c): SectionBreak explicit empty header-text="" / footer-text="" MUST be emitted.
  it("preserves explicit empty header-text='' and footer-text='' on SectionBreak (#16c)", () => {
    const blocks: DocBlock[] = [
      {
        type: "section_break",
        id: "sb1",
        headerText: "",
        footerText: "",
      },
    ];
    const xml = blocksToOdXml(blocks);
    expect(xml).toContain('header-text=""');
    expect(xml).toContain('footer-text=""');
  });

  // Known Phase 1 drift B6 (#15): TS currently accepts data:image/tiff in writer; aligned raster whitelist excludes tiff.
  it("characterizes current TS acceptance of data:image/tiff without warnings before B6 fix", () => {
    const input =
      '<od-doc version="1">\n  <figure id="img1"><img src="data:image/tiff;base64,SUkqAA==" alt="t" /></figure>\n</od-doc>';
    const parsed = odXmlToBlocks(input);
    expect(parsed.error).toBeUndefined();
    expect(parsed.warnings).toEqual([]);
  });

  it.fails(
    "[B6 Phase 1 · #15] warns/rejects data:image/tiff aligned with Rust raster image whitelist",
    () => {
      const input =
        '<od-doc version="1">\n  <figure id="img1"><img src="data:image/tiff;base64,SUkqAA==" alt="t" /></figure>\n</od-doc>';
      const parsed = odXmlToBlocks(input);
      expect(parsed.error).toBeUndefined();
      expect(parsed.warnings.length).toBeGreaterThan(0);
    }
  );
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
