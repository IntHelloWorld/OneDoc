import { describe, expect, it } from "vitest";
import {
  acceptAllDiffs,
  computeBlockDiff,
  computeInlineDiff,
  createPendingDiff,
  rejectAllDiffs,
  resolveDiffEntry,
} from "../docDiff";
import type { DocBlock } from "../../types/document";

function p(id: string, text: string): Extract<DocBlock, { type: "paragraph" }> {
  return { type: "paragraph", id, runs: [{ text }] };
}

function h(
  id: string,
  level: 1 | 2 | 3 | 4,
  text: string,
  numPrefix?: string
): Extract<DocBlock, { type: "heading" }> {
  return numPrefix !== undefined
    ? { type: "heading", id, level, text, numPrefix }
    : { type: "heading", id, level, text };
}

describe("docDiff: inline diff", () => {
  it("handles identical, empty, and mixed CJK + ASCII token diffs cleanly", () => {
    expect(computeInlineDiff("", "")).toEqual([]);
    expect(computeInlineDiff("same", "same")).toEqual([{ kind: "equal", text: "same" }]);
    expect(computeInlineDiff("", "新增")).toEqual([{ kind: "ins", text: "新增" }]);
    expect(computeInlineDiff("删除", "")).toEqual([{ kind: "del", text: "删除" }]);

    const spans = computeInlineDiff(
      "OneDoc 1.0 支持公文排版",
      "OneDoc 2.0 全面支持公文与论文排版"
    );
    const reconstructedOld = spans
      .filter((s) => s.kind !== "ins")
      .map((s) => s.text)
      .join("");
    const reconstructedNew = spans
      .filter((s) => s.kind !== "del")
      .map((s) => s.text)
      .join("");
    expect(reconstructedOld).toBe("OneDoc 1.0 支持公文排版");
    expect(reconstructedNew).toBe("OneDoc 2.0 全面支持公文与论文排版");
    expect(spans.some((s) => s.kind === "del" && s.text.includes("1"))).toBe(true);
    expect(spans.some((s) => s.kind === "ins" && s.text.includes("2"))).toBe(true);
  });

  it("falls back to coarse del+ins when token product exceeds 250k guard", () => {
    // 600 unique-ish Chinese chars on each side => 360,000 > 250,000
    const oldText = "甲".repeat(600);
    const newText = "乙".repeat(600);
    const spans = computeInlineDiff(oldText, newText);
    expect(spans).toEqual([
      { kind: "del", text: oldText },
      { kind: "ins", text: newText },
    ]);
  });
});

describe("docDiff: block alignment, numbering folding, and accept/reject", () => {
  it("aligns added, modified, deleted, and unchanged blocks and resolves individually", () => {
    const base: DocBlock[] = [
      h("s1", 1, "项目概述"),
      p("p1", "旧版项目背景介绍文字，内容较长用于锚定。"),
      p("p2", "需要删除的过时段落。"),
      p("p3", "保持不变的结尾段落。"),
    ];
    const proposed: DocBlock[] = [
      h("s1", 1, "项目概述"),
      p("p1", "新版项目背景介绍文字，内容较长用于锚定。"),
      p("p_new", "全新补充的里程碑说明段落。"),
      p("p3", "保持不变的结尾段落。"),
    ];

    const diff = createPendingDiff("更新背景并替换过时段", base, proposed);
    const kinds = diff.entries.map((e) => e.kind);
    expect(kinds).toContain("unchanged");
    expect(kinds).toContain("modified");
    expect(kinds).toContain("deleted");
    expect(kinds).toContain("added");

    const modEntry = diff.entries.find((e) => e.kind === "modified")!;
    expect(modEntry.inlineDiff?.length).toBeGreaterThan(0);

    // Accept modified entry, reject deletion, accept addition
    const step1 = resolveDiffEntry(diff, modEntry.key, true);
    expect(step1.remaining).not.toBeNull();
    const delEntry = step1.remaining!.entries.find((e) => e.kind === "deleted")!;
    const step2 = resolveDiffEntry(step1.remaining!, delEntry.key, false);
    expect(step2.remaining).not.toBeNull();
    const addEntry = step2.remaining!.entries.find((e) => e.kind === "added")!;
    const step3 = resolveDiffEntry(step2.remaining!, addEntry.key, true);
    expect(step3.remaining).toBeNull();

    // Preserved old deleted block + accepted modified + accepted added + unchanged tail
    // (In gap alignment with equal scores, added precedes deleted before reverse.)
    expect(step3.nextBase.map((b) => (b.type === "paragraph" ? b.runs[0].text : b.type))).toEqual([
      "heading",
      "新版项目背景介绍文字，内容较长用于锚定。",
      "全新补充的里程碑说明段落。",
      "需要删除的过时段落。",
      "保持不变的结尾段落。",
    ]);
  });

  it("folds pure heading numbering changes into a single numbering_batch while preserving order", () => {
    const base: DocBlock[] = [
      h("s1", 1, "第一章内容", "1. "),
      p("p1", "正文保持不变。"),
      h("s2", 1, "第二章内容", "2. "),
      p("p2", "另一段需要修改的正文。"),
    ];
    const proposed: DocBlock[] = [
      h("s1", 1, "第一章内容", "一、"),
      p("p1", "正文保持不变。"),
      h("s2", 1, "第二章内容", "二、"),
      p("p2", "另一段已经修改的正文。"),
    ];

    const entries = computeBlockDiff(base, proposed);
    const batch = entries.find((e) => e.kind === "numbering_batch");
    expect(batch).toBeDefined();
    expect(batch?.numberingFolded?.count).toBe(2);
    expect(batch?.numberingFolded?.changes.map((c) => c.blockId)).toEqual(["s1", "s2"]);

    const diff = createPendingDiff("切换编号并改正文", base, proposed);

    // Accept all applies both folded numbering updates and text modification in exact order
    const acceptedAll = acceptAllDiffs(diff);
    expect(acceptedAll.map((b) => b.id)).toEqual(["s1", "p1", "s2", "p2"]);
    expect((acceptedAll[0] as Extract<DocBlock, { type: "heading" }>).numPrefix).toBe("一、");
    expect((acceptedAll[2] as Extract<DocBlock, { type: "heading" }>).numPrefix).toBe("二、");
    expect((acceptedAll[3] as Extract<DocBlock, { type: "paragraph" }>).runs[0].text).toBe(
      "另一段已经修改的正文。"
    );

    // Reject all keeps base blocks untouched in exact order
    const rejectedAll = rejectAllDiffs(diff);
    expect(rejectedAll.map((b) => b.id)).toEqual(["s1", "p1", "s2", "p2"]);
    expect((rejectedAll[0] as Extract<DocBlock, { type: "heading" }>).numPrefix).toBe("1. ");
    expect((rejectedAll[3] as Extract<DocBlock, { type: "paragraph" }>).runs[0].text).toBe(
      "另一段需要修改的正文。"
    );

    // Resolving ONLY the numbering_batch leaves the paragraph diff pending
    const batchOnly = resolveDiffEntry(diff, batch!.key, true);
    expect(batchOnly.remaining).not.toBeNull();
    expect(batchOnly.nextBase.map((b) => b.id)).toEqual(["s1", "p1", "s2", "p2"]);
    expect((batchOnly.nextBase[0] as Extract<DocBlock, { type: "heading" }>).numPrefix).toBe("一、");
    expect((batchOnly.nextBase[2] as Extract<DocBlock, { type: "heading" }>).numPrefix).toBe("二、");
    expect((batchOnly.nextBase[3] as Extract<DocBlock, { type: "paragraph" }>).runs[0].text).toBe(
      "另一段需要修改的正文。"
    );
  });
});
