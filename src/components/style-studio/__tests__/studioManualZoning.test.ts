// @vitest-environment happy-dom
import { studioChildren } from "./helpers/studioChildren";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { StudioZoneSelection } from "../../../types/style";
import type {
  AttachExemplarAlignmentReport,
  DocxBodyStructureReport,
} from "../../../types/studioCompare";
import { useStudioAttachExemplar, type UseStudioAttachExemplarParams } from "../useStudioAttachExemplar";
import { hasLegalRange, partitionError } from "../studioRangeRules";
import { useStudioZoning, type ZoningChange } from "../useStudioZoning";

const api = vi.hoisted(() => ({
  isTauriRuntime: () => true,
  inspectDocxBodyStructure: vi.fn(),
  alignAttachedExemplar: vi.fn(),
  pickStudioCompareSourceFile: vi.fn(),
}));
vi.mock("../../../lib/tauri", () => api);

function structure(title: string): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 5,
    children: studioChildren([title, "引言", "样例一", "样例二", "尾注"]),
    existingSlotChildIndices: [],
    groups: [{
      groupId: "g1", title, kind: "heading_section", headingLevel: 1, previewText: title,
      range: { startChildIdx: 0, endChildIdxExclusive: 5 }, childCount: 5,
      containsToc: false, hasSectionBreak: false, hasPageBreak: false,
    }],
    cutBoundaries: Array.from({ length: 6 }, (_, cutIdx) => ({
      cutIdx, allowed: cutIdx !== 3, disabledReason: cutIdx === 3 ? "Inside table" : undefined,
    })),
    tocNotices: [], warnings: [],
    fieldsSummary: {
      totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [],
    },
  };
}

function alignment(summary: string): AttachExemplarAlignmentReport {
  return {
    status: "partial", summary, shellHashMatched: false, preservedOverrideCount: 0,
  };
}

function attachment(): UseStudioAttachExemplarParams {
  return {
    draftId: "saved", templateId: "saved", expectedShellHash: "expected",
    entryIntent: "attach_exemplar", isBuiltinDraft: false,
    matchedFields: [{
      key: "dept", label: "Department", sourceKind: "placeholder", locations: ["prefixBody"], required: false,
    }],
    draft: BUILTIN_STYLE_PRESETS[0],
    extractionSourcePath: "example.docx",
    onSetCompareSourcePath: vi.fn(),
    onSetSourceDocxPath: vi.fn(),
    onSetEntryIntent: vi.fn(),
    onSetCompareBeforeActive: vi.fn(),
    onResetPendingStyleOnly: vi.fn(),
    onResetBuiltinDismissed: vi.fn(),
    onDismissBuiltinExemplar: vi.fn(),
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("Manual Studio intake", () => {
  afterEach(cleanup);
  beforeEach(() => {
    vi.resetAllMocks();
    api.inspectDocxBodyStructure.mockResolvedValue(structure("Chapter"));
  });

  it("keeps start, focus and validation transient and restores an authored range without focus", async () => {
    const { result } = renderHook(() => useStudioZoning("example.docx"));
    await waitFor(() => expect(result.current.report).toBeTruthy());
    const { snapshot, restoreSnapshot } = result.current;
    expect(result.current.zoneSelection).toBeUndefined();
    expect(result.current.styleOnly).toBe(false);
    expect(result.current.segments.every((part) => part.zoneState === "fixed")).toBe(true);

    act(() => {
      result.current.selectClip("g1");
      expect(result.current.setEndCut(0).ok).toBe(false);
      expect(result.current.setStartCut(3).ok).toBe(false);
      expect(result.current.setStartCut(1).ok).toBe(true);
    });
    expect(result.current.snapshot).toBe(snapshot);
    expect(result.current.pendingStart).toBe(1);
    act(() => { expect(result.current.setEndCut(3).ok).toBe(false); });
    expect(result.current.boundaryNotice).toContain("Inside table");
    expect(result.current.zoneSelection).toBeUndefined();
    expect(result.current.snapshot).toBe(snapshot);

    act(() => { expect(result.current.setEndCut(4).ok).toBe(true); });
    const saved = result.current.snapshot;
    expect(result.current.pendingStart).toBeNull();
    expect(result.current.restoreSnapshot).toBe(restoreSnapshot);
    act(() => result.current.resetToUnassigned());
    expect(result.current.zoneSelection).toBeUndefined();
    expect(result.current.snapshot).toEqual(snapshot);
    act(() => restoreSnapshot(saved));
    expect(result.current.zoneSelection).toEqual({
      mode: "userTopLevelRange", startChildIdx: 1, endChildIdxExclusive: 4,
    });
    expect(result.current.primarySelectedClipId).toBeNull();
    expect(result.current.boundaryNotice).toBeNull();
  });

  it("supports end-first inclusive selection and whole-body replacement without erasing exclusions", async () => {
    const { result } = renderHook(() => useStudioZoning("example.docx"));
    await waitFor(() => expect(result.current.report).toBeTruthy());
    act(() => { result.current.setEndChild(1); });
    expect(result.current.pendingEnd).toBe(2);
    expect(result.current.zoneSelection).toBeUndefined();
    act(() => { expect(result.current.setStartChild(4).ok).toBe(false); });
    expect(result.current.pendingEnd).toBe(2);
    act(() => { result.current.setStartChild(1); });
    expect(result.current.selectedRange).toEqual({ startChildIdx: 1, endChildIdxExclusive: 2 });
    act(() => { result.current.setChildZoneState(4, "excluded"); });
    const last = result.current.snapshot;
    act(() => { expect(result.current.setEndChild(4).ok).toBe(false); });
    expect(result.current.snapshot).toBe(last);
    act(() => { result.current.clearRange(); });
    expect(result.current.zoneSelection).toBeUndefined();
    expect(result.current.excludedRanges).toEqual([{ startChildIdx: 4, endChildIdxExclusive: 5 }]);
    act(() => {
      result.current.setChildZoneState(4, "fixed");
      result.current.setStartChild(0);
      result.current.setEndChild(4);
    });
    expect(result.current.selectedRange).toEqual({ startChildIdx: 0, endChildIdxExclusive: 5 });
    expect(result.current.excludedRanges).toEqual([]);
  });

  it("defers disjoint replacement and field loss until confirmation, rejecting stale commits", async () => {
    const facts = structure("Chapter");
    facts.children[4].fieldKeys = ["dept", "dept"];
    api.inspectDocxBodyStructure.mockResolvedValue(facts);
    const changes: ZoningChange[] = [];
    const { result } = renderHook(() => useStudioZoning("example.docx", {
      beforeChange: change => { changes.push(change); return !change.disjoint; },
    }));
    await waitFor(() => expect(result.current.report).toBeTruthy());
    act(() => { result.current.applyRange({ startChildIdx: 0, endChildIdxExclusive: 1 }); });
    const previous = result.current.snapshot;
    act(() => { result.current.setStartChild(4); });
    expect(changes).toHaveLength(1);
    act(() => { expect(result.current.setEndChild(4).pending).toBe(true); });
    expect(result.current.snapshot).toBe(previous);
    expect(changes[1]).toMatchObject({ disjoint: true, affectedFieldKeys: ["dept"] });
    act(() => { expect(changes[1].commit()).toBe(true); });
    expect(changes[1].commit()).toBe(false);
    expect(result.current.selectedRange).toEqual({ startChildIdx: 4, endChildIdxExclusive: 5 });
    act(() => { result.current.applyRange({ startChildIdx: 0, endChildIdxExclusive: 1 }); });
    act(() => result.current.restoreSnapshot(previous));
    expect(changes[2].commit()).toBe(false);
  });

  it("protects original slots and references from retained TOC and header stories", async () => {
    const facts = structure("Chapter");
    facts.children[0].containsToc = true;
    facts.existingSlotChildIndices = [1];
    facts.bookmarkLinks = [
      { name: "chapter", sourceChildIdx: 0, targetChildIdx: 1 },
      { name: "header", targetChildIdx: 4 },
    ];
    api.inspectDocxBodyStructure.mockResolvedValue(facts);
    const { result } = renderHook(() => useStudioZoning("example.docx"));
    await waitFor(() => expect(result.current.report).toBeTruthy());
    const initial = result.current.snapshot;
    act(() => {
      expect(result.current.applyRange({ startChildIdx: 0, endChildIdxExclusive: 1 }).reason).toContain("原有正文插槽");
      expect(result.current.applyRange({ startChildIdx: 1, endChildIdxExclusive: 2 }).reason).toContain("目录");
      expect(result.current.setChildZoneState(4, "excluded").reason).toContain("页眉或页脚");
      expect(result.current.applyRange({ startChildIdx: 0, endChildIdxExclusive: 5 }).reason).toContain("header");
    });
    expect(result.current.snapshot).toBe(initial);
    act(() => { expect(result.current.applyRange({ startChildIdx: 0, endChildIdxExclusive: 2 }).ok).toBe(true); });
  });

  it("recognizes legal multi-block reference cycles and reports when every body is protected", () => {
    const report = structure("Chapter");
    report.bookmarkLinks = [
      { name: "first", sourceChildIdx: 1, targetChildIdx: 0 },
      { name: "second", sourceChildIdx: 0, targetChildIdx: 1 },
      { name: "retained", targetChildIdx: 2 },
      { name: "last", targetChildIdx: 4 },
    ];
    expect(hasLegalRange(report, [])).toBe(true);
    expect(hasLegalRange(report, [{ startChildIdx: 0, endChildIdxExclusive: 2 }])).toBe(false);
    report.existingSlotChildIndices = [3];
    expect(hasLegalRange(report, [])).toBe(false);
    report.cutBoundaries[3].allowed = true;
    expect(hasLegalRange(report, [])).toBe(true);
    report.bookmarkLinks.push({ name: "conditional", sourcePart: "word/header2.xml", targetChildIdx: 3 });
    expect(hasLegalRange(report, [])).toBe(true);
    expect(partitionError(report, { startChildIdx: 3, endChildIdxExclusive: 4 }, [])).toBeUndefined();
  });

  it("isolates new bases even on the same source and rejects late inspection after reset", async () => {
    const { result, rerender } = renderHook(
      (identity: string) => useStudioZoning("example.docx", { identity }),
      { initialProps: "one" }
    );
    await waitFor(() => expect(result.current.report).toBeTruthy());
    act(() => { result.current.setClipZoneState(["g1"], "body"); });
    expect(result.current.zoneSelection?.mode).toBe("userTopLevelRange");
    const stale = deferred<DocxBodyStructureReport>();
    api.inspectDocxBodyStructure.mockReturnValueOnce(stale.promise);
    rerender("two");
    expect(result.current.zoneSelection).toBeUndefined();
    expect(result.current.report).toBeNull();
    act(() => result.current.resetToUnassigned());
    await waitFor(() => expect(result.current.report?.groups[0].title).toBe("Chapter"));
    await act(async () => stale.resolve(structure("Late")));
    expect(result.current.report?.groups[0].title).toBe("Chapter");
    expect(result.current.zoneSelection).toBeUndefined();
  });

  it("checks each effective manual attachment range once, discarding old checks on edit and undo", async () => {
    const base = attachment();
    const first = deferred<AttachExemplarAlignmentReport>();
    const third = deferred<AttachExemplarAlignmentReport>();
    api.alignAttachedExemplar.mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce(alignment("second"))
      .mockReturnValueOnce(third.promise);
    const { result, rerender } = renderHook(
      (zoneSelection?: StudioZoneSelection) => useStudioAttachExemplar({ ...base, zoneSelection })
    );
    expect(api.alignAttachedExemplar).not.toHaveBeenCalled();
    const range = { mode: "userTopLevelRange", startChildIdx: 1, endChildIdxExclusive: 5 } as const;
    rerender(range);
    rerender({ ...range });
    expect(api.alignAttachedExemplar).toHaveBeenCalledTimes(1);
    expect(api.alignAttachedExemplar).toHaveBeenCalledWith({
      sourceFilePath: "example.docx", templateId: "saved", expectedShellHash: "expected",
      currentDraft: base.draft, existingFieldKeys: ["dept"], zoneSelection: range,
    });

    rerender({ ...range, startChildIdx: 2 });
    await waitFor(() => expect(result.current.alignReport?.summary).toBe("second"));
    await act(async () => first.resolve(alignment("first")));
    expect(result.current.alignReport?.summary).toBe("second");
    rerender({ ...range, excludedRanges: [{ startChildIdx: 0, endChildIdxExclusive: 1 }] });
    expect(api.alignAttachedExemplar).toHaveBeenCalledTimes(3);
    rerender(undefined);
    await act(async () => third.resolve(alignment("third")));
    expect(result.current.alignReport).toBeNull();
    expect(result.current.aligning).toBe(false);
    expect(base.onSetSourceDocxPath).not.toHaveBeenCalled();
    expect(base.onSetEntryIntent).not.toHaveBeenCalled();
  });

  it("invalidates a pending file dialog and pending source replacement without mutating the draft", async () => {
    const params = attachment();
    const picked = deferred<string>();
    const check = deferred<AttachExemplarAlignmentReport>();
    api.pickStudioCompareSourceFile.mockReturnValueOnce(picked.promise);
    api.alignAttachedExemplar.mockReturnValueOnce(check.promise);
    const { result, unmount } = renderHook(() => useStudioAttachExemplar(params));
    await act(async () => {
      const pendingPick = result.current.pickAndAttachExemplar();
      result.current.cancelPending();
      picked.resolve("late.docx");
      expect(await pendingPick).toBe(false);
    });
    expect(api.alignAttachedExemplar).not.toHaveBeenCalled();
    let pendingCheck!: Promise<boolean>;
    act(() => { pendingCheck = result.current.attachExemplarFromPath("other.docx"); });
    unmount();
    check.resolve(alignment("stale"));
    expect(await pendingCheck).toBe(false);
    expect(params.onSetSourceDocxPath).not.toHaveBeenCalled();
  });
});
