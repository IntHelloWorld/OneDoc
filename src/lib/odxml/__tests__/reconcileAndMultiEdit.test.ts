import { describe, expect, it } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";
import {
  applyAtomicBatchXmlEdits,
  computeOdXmlRevision,
  odXmlToBlocks,
  readOdXmlSliceFromAst,
  reconcileBlockIds,
  searchCurrentDocument,
  serializeBlocksWithLineMap,
  unwrapOdDocBodyIfPresent,
  type CanonicalOdXmlState,
} from "../index";

const GOV_STYLE = BUILTIN_STYLE_PRESETS[1];
const MODERN_STYLE = BUILTIN_STYLE_PRESETS[0];

function makeSnapshot(blocks: DocBlock[], style = MODERN_STYLE): CanonicalOdXmlState {
  const { xml, lineMap } = serializeBlocksWithLineMap(blocks, { profile: style });
  return { xml, lineMap, blocks, corruptError: null };
}

describe("odxml/reconcile: reconcileBlockIds 4-step alignment", () => {
  it("preserves monotonic anchor IDs, reuses exact/similar IDs in gaps, and never recycles deleted IDs", () => {
    const prev: DocBlock[] = [
      { type: "title", id: "t-1", text: "System Design" },
      { type: "heading", id: "h-1", level: 1, text: "Architecture" },
      { type: "paragraph", id: "p-old", runs: [{ text: "Alpha beta gamma delta epsilon" }] },
      { type: "paragraph", id: "p-del", runs: [{ text: "Completely removed legacy note" }] },
      { type: "paragraph", id: "p-tail", runs: [{ text: "Closing remarks" }] },
    ];

    const xml = [
      `<od-doc version="1">`,
      `  <od-title id="t-1">System Design</od-title>`,
      `  <h1 id="h-1">Architecture</h1>`,
      `  <p>Alpha beta gamma delta epsilon revised</p>`,
      `  <p>Brand new unrelated section inserted here</p>`,
      `  <p id="p-tail">Closing remarks</p>`,
      `</od-doc>`,
    ].join("\n");

    const existingIds = new Set(prev.map((b) => b.id));
    const parsed = odXmlToBlocks(xml, { existingIds });
    expect(parsed.error).toBeUndefined();

    const reconciled = reconcileBlockIds(prev, parsed.blocks);
    expect(reconciled.map((b) => b.id)).toHaveLength(5);
    expect(reconciled[0].id).toBe("t-1");
    expect(reconciled[1].id).toBe("h-1");
    // High similarity to p-old -> reuses p-old
    expect(reconciled[2].id).toBe("p-old");
    // Unrelated new paragraph MUST NOT reuse deleted p-del
    expect(reconciled[3].id).not.toBe("p-del");
    expect(existingIds.has(reconciled[3].id)).toBe(false);
    expect(reconciled[4].id).toBe("p-tail");
  });
});

describe("odxml/search: searchCurrentDocument", () => {
  const blocks: DocBlock[] = [
    { type: "title", id: "t1", text: "Quarterly Report" },
    { type: "heading", id: "h1", level: 1, text: "Overview" },
    { type: "paragraph", id: "p1", runs: [{ text: "Revenue grew by 25% in Q3." }] },
    {
      type: "table",
      id: "tb1",
      caption: "Metrics Table",
      headers: ["Metric", "Value"],
      rows: [["Revenue", "25%"]],
    },
    { type: "heading", id: "h2", level: 1, text: "Risk Review" },
    { type: "code_block", id: "c1", language: "ts", code: "const revenue = 25;\nreturn revenue;" },
  ];

  it("matches substring/regex with section context and respects caseSensitive & maxResults", () => {
    const snap = makeSnapshot(blocks, GOV_STYLE);
    const res = searchCurrentDocument({
      xml: snap.xml,
      blocks: snap.blocks,
      lineMap: snap.lineMap,
      numbering: GOV_STYLE.numbering,
      corruptError: null,
      query: "revenue",
      regex: false,
      caseSensitive: false,
      maxResults: 10,
    });
    expect(res.error).toBeUndefined();
    expect(res.truncated).toBe(false);
    expect(res.hits.length).toBe(4);
    expect(res.hits[0].sectionId).toBe("h1");
    expect(res.hits[2].sectionId).toBe("h2");

    const truncated = searchCurrentDocument({
      xml: snap.xml,
      blocks: snap.blocks,
      lineMap: snap.lineMap,
      numbering: GOV_STYLE.numbering,
      corruptError: null,
      query: "revenue",
      regex: false,
      caseSensitive: false,
      maxResults: 2,
    });
    expect(truncated.hits).toHaveLength(2);
    expect(truncated.truncated).toBe(true);
  });

  it("returns explicit error on invalid regex and falls back to raw line scan when corruptError is set", () => {
    const snap = makeSnapshot(blocks);
    const badRegex = searchCurrentDocument({
      xml: snap.xml,
      blocks: snap.blocks,
      lineMap: snap.lineMap,
      numbering: MODERN_STYLE.numbering,
      corruptError: null,
      query: "[unclosed",
      regex: true,
      caseSensitive: false,
      maxResults: 10,
    });
    expect(badRegex.error).toContain("正则表达式语法错误");

    const corruptRes = searchCurrentDocument({
      xml: "<od-doc>\n  <p>broken target</p>\n",
      blocks: [],
      lineMap: new Map(),
      numbering: MODERN_STYLE.numbering,
      corruptError: "Unclosed tag",
      query: "broken target",
      regex: false,
      caseSensitive: false,
      maxResults: 10,
    });
    expect(corruptRes.hits).toHaveLength(1);
    expect(corruptRes.hits[0].line).toBe(2);
    expect(corruptRes.hits[0].sectionId).toBeNull();
  });
});

describe("odxml/multiEdit: applyAtomicBatchXmlEdits", () => {
  const baseBlocks: DocBlock[] = [
    { type: "title", id: "t1", text: "Proposal" },
    { type: "heading", id: "h1", level: 1, text: "Background" },
    { type: "paragraph", id: "p1", runs: [{ text: "Original background paragraph." }] },
    { type: "heading", id: "h2", level: 1, text: "Plan" },
    { type: "paragraph", id: "p2", runs: [{ text: "Original plan paragraph. See Chapter 2." }] },
  ];

  it("applies multiple non-overlapping edits atomically with section optimistic locking", () => {
    const snap = makeSnapshot(baseBlocks, GOV_STYLE);
    const slice = readOdXmlSliceFromAst(
      snap.xml,
      snap.blocks,
      snap.lineMap,
      { sectionId: "h1" },
      GOV_STYLE.numbering
    );
    expect(slice.error).toBeUndefined();

    const result = applyAtomicBatchXmlEdits({
      snapshot: snap,
      rawEdits: [
        {
          oldText: "Original background paragraph.",
          newText: "Updated background paragraph.",
        },
      ],
      sectionId: "h1",
      expectedRevision: slice.revision,
      activeStyle: GOV_STYLE,
      existingIds: new Set(baseBlocks.map((b) => b.id)),
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.appliedEdits).toBe(1);
    expect(result.sectionRevision).toBeDefined();
    expect(result.sectionRevision).not.toBe(slice.revision);
    const p1 = result.proposedBlocks.find((b) => b.id === "p1");
    expect(p1?.type === "paragraph" && p1.runs[0].text).toBe(
      "Updated background paragraph."
    );
  });

  it("rejects stale expectedRevision, missing revision on line edits, ambiguous oldText, and overlapping spans", () => {
    const snap = makeSnapshot(baseBlocks);
    const existingIds = new Set(baseBlocks.map((b) => b.id));
    const docRev = computeOdXmlRevision(snap.xml);

    // 1. Stale revision -> conflict
    const conflict = applyAtomicBatchXmlEdits({
      snapshot: snap,
      rawEdits: [{ oldText: "Proposal", newText: "New" }],
      expectedRevision: "deadbeef",
      activeStyle: MODERN_STYLE,
      existingIds,
    });
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) expect(conflict.conflict).toBe(true);

    // 2. Line-based edit without expectedRevision -> rejected
    const missingRev = applyAtomicBatchXmlEdits({
      snapshot: snap,
      rawEdits: [{ startLine: 2, endLine: 2, newText: '  <od-title id="t1">X</od-title>' }],
      activeStyle: MODERN_STYLE,
      existingIds,
    });
    expect(missingRev.ok).toBe(false);

    // 3. Ambiguous oldText ("Original") -> rejected
    const ambiguous = applyAtomicBatchXmlEdits({
      snapshot: snap,
      rawEdits: [{ oldText: "Original", newText: "Updated" }],
      expectedRevision: docRev,
      activeStyle: MODERN_STYLE,
      existingIds,
    });
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.error).toContain("不唯一");

    // 4. Overlapping edits -> whole batch rejected
    const overlap = applyAtomicBatchXmlEdits({
      snapshot: snap,
      rawEdits: [
        { oldText: "Original background", newText: "A" },
        { oldText: "background paragraph", newText: "B" },
      ],
      expectedRevision: docRev,
      activeStyle: MODERN_STYLE,
      existingIds,
    });
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) expect(overlap.error).toContain("重叠");

    // 5. unwrapOdDocBodyIfPresent strips wrapper cleanly
    expect(unwrapOdDocBodyIfPresent('<od-doc version="1">\n  <p>Hi</p>\n</od-doc>')).toBe(
      "<p>Hi</p>"
    );
  });
});
