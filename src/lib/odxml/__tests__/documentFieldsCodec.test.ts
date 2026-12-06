import { describe, expect, it } from "vitest";
import {
  applyAtomicBatchXmlEdits,
  blocksToOdXml,
  buildVirtualOutlineFromAst,
  computeOdXmlRevision,
  odXmlToBlocks,
  serializeBlocksWithLineMap,
} from "../index";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocBlock } from "../../../types/document";

const MODERN_REPORT_PRESET = BUILTIN_STYLE_PRESETS[0];

describe("odxml <od-fields> codec and multiEdit integration", () => {
  it("parses root <od-fields>, trims/dedupes keys, warns on invalid tags, and skips outline", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<od-doc version="1">
  <od-fields>
    <od-field key="  dept  ">信息处</od-field>
    <od-field key="">blank_key</od-field>
    <od-field>missing_key</od-field>
    <od-field key="nested">hello<b>drop</b></od-field>
    <unexpected>skip</unexpected>
    <od-field key="dept">办公室</od-field>
  </od-fields>
  <h1 id="s1">第一章 总则</h1>
  <p id="p1">正文</p>
</od-doc>
`;
    const parsed = odXmlToBlocks(xml);
    expect(parsed.error).toBeUndefined();
    expect(parsed.hasFieldsElement).toBe(true);
    expect(parsed.fields).toEqual({
      dept: "办公室",
      nested: "hello",
    });
    expect(parsed.blocks.map((b) => b.id)).toEqual(["s1", "p1"]);
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(4);
    expect(parsed.warnings.some((w) => w.kind === "unknown-tag")).toBe(false);

    const serialized = serializeBlocksWithLineMap(parsed.blocks, {
      fields: parsed.fields,
    });
    const outline = buildVirtualOutlineFromAst(
      parsed.blocks,
      serialized.lineMap,
      MODERN_REPORT_PRESET.numbering
    );
    expect(outline).toHaveLength(1);
    expect(outline[0]?.title).toBe("第一章 总则");
  });

  it("serializes fields-only empty body and shifts block lineMap past <od-fields>", () => {
    const emptyBodyXml = blocksToOdXml([], {
      fields: { b: "2", a: "1" },
    });
    expect(emptyBodyXml).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<od-doc version="1">\n  <od-fields>\n    <od-field key="a">1</od-field>\n    <od-field key="b">2</od-field>\n  </od-fields>\n</od-doc>\n`
    );

    const blocks: DocBlock[] = [
      { type: "heading", id: "s1", level: 1, text: "章节" },
      { type: "paragraph", id: "p1", runs: [{ text: "内容" }] },
    ];
    const withoutFields = serializeBlocksWithLineMap(blocks);
    const withFields = serializeBlocksWithLineMap(blocks, {
      fields: { a: "1", b: "2" },
    });
    // Header (2 lines) + <od-fields> (4 lines) => block 1 starts on line 7 instead of 3
    expect(withoutFields.lineMap.get("s1")).toEqual([3, 3]);
    expect(withFields.lineMap.get("s1")).toEqual([7, 7]);
    expect(withFields.lineMap.get("p1")).toEqual([8, 8]);
  });

  it("preserves fields on sectionId-scoped edits and tracks explicit field changes on whole-doc edits", () => {
    const blocks: DocBlock[] = [
      { type: "heading", id: "s1", level: 1, text: "一、总则" },
      { type: "paragraph", id: "p1", runs: [{ text: "第一段原文" }] },
    ];
    const initialFields = { doc_no: "2026-01", issuer: "办公厅" };
    const serialized = serializeBlocksWithLineMap(blocks, {
      profile: MODERN_REPORT_PRESET,
      fields: initialFields,
    });

    // 1. sectionId-scoped edit keeps initialFields and emits final revision with fields
    const scoped = applyAtomicBatchXmlEdits({
      snapshot: {
        xml: serialized.xml,
        lineMap: serialized.lineMap,
        blocks,
        fields: initialFields,
        corruptError: null,
      },
      rawEdits: [{ oldText: "第一段原文", newText: "第一段修订" }],
      sectionId: "s1",
      activeStyle: MODERN_REPORT_PRESET,
      existingIds: new Set(["s1", "p1"]),
    });
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;
    expect(scoped.fieldsChanged).toBe(false);
    expect(scoped.proposedFields).toBeUndefined();
    const expectedScopedXml = blocksToOdXml(scoped.proposedBlocks, {
      profile: MODERN_REPORT_PRESET,
      fields: initialFields,
    });
    expect(scoped.docRevision).toBe(computeOdXmlRevision(expectedScopedXml));

    // 2. Whole-doc edit modifying an <od-field> sets fieldsChanged + proposedFields
    const fieldEdit = applyAtomicBatchXmlEdits({
      snapshot: {
        xml: serialized.xml,
        lineMap: serialized.lineMap,
        blocks,
        fields: initialFields,
        corruptError: null,
      },
      rawEdits: [
        {
          oldText: '<od-field key="issuer">办公厅</od-field>',
          newText: '<od-field key="issuer">发改委</od-field>',
        },
      ],
      activeStyle: MODERN_REPORT_PRESET,
      existingIds: new Set(["s1", "p1"]),
    });
    expect(fieldEdit.ok).toBe(true);
    if (!fieldEdit.ok) return;
    expect(fieldEdit.fieldsChanged).toBe(true);
    expect(fieldEdit.proposedFields).toEqual({
      doc_no: "2026-01",
      issuer: "发改委",
    });

    // 3. Whole-doc edit removing <od-fields> sets fieldsChanged=true and proposedFields={}
    const clearEdit = applyAtomicBatchXmlEdits({
      snapshot: {
        xml: serialized.xml,
        lineMap: serialized.lineMap,
        blocks,
        fields: initialFields,
        corruptError: null,
      },
      rawEdits: [
        {
          oldText:
            '  <od-fields>\n    <od-field key="doc_no">2026-01</od-field>\n    <od-field key="issuer">办公厅</od-field>\n  </od-fields>\n',
          newText: "",
        },
      ],
      activeStyle: MODERN_REPORT_PRESET,
      existingIds: new Set(["s1", "p1"]),
    });
    expect(clearEdit.ok).toBe(true);
    if (!clearEdit.ok) return;
    expect(clearEdit.fieldsChanged).toBe(true);
    expect(clearEdit.proposedFields).toEqual({});
  });

  it("sorts integer-index keys by Unicode code point rather than JS object key order", () => {
    const xml = blocksToOdXml([], {
      fields: {
        "2": "two",
        "10": "ten",
        alpha: "alpha",
        "00": "zero-zero",
        "1": "one",
      },
    });
    expect(xml).toBe(
      [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<od-doc version="1">',
        "  <od-fields>",
        '    <od-field key="00">zero-zero</od-field>',
        '    <od-field key="1">one</od-field>',
        '    <od-field key="10">ten</od-field>',
        '    <od-field key="2">two</od-field>',
        '    <od-field key="alpha">alpha</od-field>',
        "  </od-fields>",
        "</od-doc>\n",
      ].join("\n")
    );
  });
});
