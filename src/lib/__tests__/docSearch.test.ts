import { describe, expect, it } from "vitest";
import type { DocDocument } from "../../types/document";
import type { Heading } from "../style/headingLayouts";
import {
  applySingleMatchReplace, collectDocumentMatches, replaceAllInDocumentBlocks,
} from "../docSearch";
import { computeBlockDiff } from "../docDiff";
import { autoFixLintIssues } from "../docLinter";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import {
  applySolidifiedHeadingNumbers, applyStrippedHeadingPrefixes, detectManualHeadingPrefixes,
  planSolidifyHeadingNumbers, renumberDocumentHeadings,
} from "../numbering";
import { extractHeadingOnlySkeleton } from "../templatePayload";

const heading: Heading = {
  type: "heading", level: 1, id: "s1", text: "A1 B A1", layoutRef: "title",
  runs: [{ text: "A" }, { text: "1 B A", italic: true }, { text: "1", underline: true }],
};
const doc: DocDocument = {
  id: "doc", title: "", updatedAt: "", styleProfileId: "modern-report", blocks: [heading],
};

describe("styled heading text operations", () => {
  it("finds one plain label across run boundaries and styles each replacement at its start", () => {
    const matches = collectDocumentMatches(doc, "A1", true);
    expect(matches.map(x => [x.start, x.end])).toEqual([[0, 2], [5, 7]]);
    const changed = applySingleMatchReplace(doc, matches[1], "2号");
    expect(changed.blocks[0]).toEqual({
      ...heading, text: "A1 B 2号", runs: [{ text: "A" }, { text: "1 B 2号", italic: true }],
    });
    const all = replaceAllInDocumentBlocks(doc, "a1", "2号", false);
    expect(all.totalCount).toBe(2);
    expect(all.doc.blocks[0]).toEqual({
      ...heading, text: "2号 B 2号", runs: [{ text: "2号" }, { text: " B 2号", italic: true }],
    });
    expect(heading.text).toBe("A1 B A1");
    expect(replaceAllInDocumentBlocks(doc, heading.text, "", true).doc.blocks[0])
      .toEqual({ id: "s1", type: "heading", level: 1, text: "", layoutRef: "title" });
  });

  it("shows formatting edits even when the same heading also gets a new number", () => {
    const plain: Heading = { type: "heading", id: "s1", level: 1, text: heading.text, layoutRef: "title" };
    const entries = computeBlockDiff([plain], [{ ...heading, numPrefix: "1 " }]);
    expect(entries.map(e => e.kind)).toEqual(["modified"]);
    expect(entries[0].inlineDiff).toBeUndefined();
    const renumber = computeBlockDiff([heading], [{ ...heading, numPrefix: "1 " }]);
    expect(renumber[0].kind).toBe("numbering_batch");
    const [copy] = extractHeadingOnlySkeleton([heading]);
    expect(copy.type === "heading" && copy.runs).toEqual(heading.runs);
    expect(copy.type === "heading" && copy.runs?.[0]).not.toBe(heading.runs?.[0]);
  });

  it("keeps the italic suffix aligned through lint, renumber and numbering migrations", () => {
    const style = BUILTIN_STYLE_PRESETS[0];
    const numbering = {
      ...style.numbering, enabled: true, h1Pattern: "{n1} ", suffix: "space" as const,
    };
    const marked: Heading = {
      ...heading, text: "9 标题18", runs: [{ text: "9 标题" }, { text: "18", italic: true }],
    };
    const clean: Heading = {
      ...heading, text: "标题18", runs: [{ text: "标题" }, { text: "18", italic: true }],
    };
    const manual = detectManualHeadingPrefixes([marked], numbering);
    expect(applyStrippedHeadingPrefixes([marked], manual.hitsById).blocks).toEqual([clean]);
    expect(autoFixLintIssues({ ...doc, blocks: [marked] }, { ...style, numbering },
      ["heading-manual-prefix-s1"]).doc.blocks).toEqual([clean]);
    expect(renumberDocumentHeadings([marked], numbering).blocks).toEqual([{ ...clean, numPrefix: "1 " }]);
    const plan = planSolidifyHeadingNumbers([marked], numbering);
    expect(applySolidifiedHeadingNumbers([marked], plan.displayMap).blocks).toEqual([{
      ...marked, text: "1 标题18", runs: [{ text: "1 标题" }, { text: "18", italic: true }],
    }]);
  });
});
