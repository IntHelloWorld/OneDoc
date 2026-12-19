// @vitest-environment happy-dom
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FixedZoneParaItem, FixedZoneTextView, StudioFieldPlan } from "../../../types/style";
import { FixedZoneTextSelector } from "../FixedZoneTextSelector";
import { StudioSegmentFields } from "../StudioSegmentFields";
import { buildGlobalFieldsInventory, sourceParagraphs } from "../fixedZoneSelectorModel";
import { buildFieldIndex, prepareFieldEdit, selectFieldSpot } from "../studioFieldMutations";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const empty: StudioFieldPlan = { ops: [], labels: [] };

function paragraph(text: string, overrides: Partial<FixedZoneParaItem> = {}): FixedZoneParaItem {
  const existingTokens = Array.from(text.matchAll(/\{\{([a-z]+)\}\}/g), match => {
    const charStart = Array.from(text.slice(0, match.index)).length;
    return { charStart, charEnd: charStart + match[0].length, fieldKey: match[1], rawToken: match[0] };
  });
  return {
    text, part: "prefix", zone: "prefix", paraIndex: 0, sourceChildIdx: 2,
    existingTokens, lockedSpans: [], inTableCell: false, ...overrides,
  };
}

function viewOf(...paragraphs: FixedZoneParaItem[]): FixedZoneTextView {
  const keys = new Set(paragraphs.flatMap(p => p.existingTokens.map(t => t.fieldKey)));
  return {
    targetKind: "studio_session", canEdit: true, fieldRevision: 0, paragraphs, diagnostics: [],
    fields: Array.from(keys, key => ({ key, label: key, sourceKind: "text", locations: [], required: true })),
  };
}

const editor = (view: FixedZoneTextView, plan: StudioFieldPlan = empty) => {
  const onApplyFieldPlan = vi.fn(async (_plan: StudioFieldPlan) => true);
  const props = {
    view, onApplyFieldPlan, paragraphs: sourceParagraphs(view),
    fieldPlan: plan, canEdit: true, applying: false,
  };
  return { ...render(<FixedZoneTextSelector {...props} />), props, onApplyFieldPlan };
};

const byId = (id: string) => screen.getByTestId("fz-" + id);
const change = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const click = (id: string) => fireEvent.click(byId(id));
const blocked = () => (byId("manual-apply-btn") as HTMLButtonElement).disabled;

function select(start: number, end: number) {
  const root = byId("para-prefix-0").querySelector("[data-fz-para-key]")!;
  const node = root.querySelector("[data-fz-seg-start]")!.firstChild!;
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  vi.spyOn(window, "getSelection").mockReturnValue({
    rangeCount: 1, isCollapsed: false, getRangeAt: () => range,
  } as unknown as Selection);
  fireEvent.mouseUp(root);
}

describe("explicit source field review", () => {
  it("reserves dormant keys until the hidden occurrences can be reviewed together", () => {
    editor(viewOf(paragraph("2026")), { ...empty, reservedKeys: ["year"] });
    select(0, 4);
    change("manual-key-input", "year");
    expect(blocked()).toBe(true);
    expect(screen.getByText(/恢复原位置后确认关联/)).toBeTruthy();
    change("manual-key-input", "another_year");
    expect(blocked()).toBe(false);
  });

  it("reviews the second year in scalar offsets, rejects half a surrogate and waits for confirmation", async () => {
    const { onApplyFieldPlan } = editor(viewOf(paragraph("🙂2026年12月2日，2026年1月3日")));
    select(1, 2);
    expect(byId("selection-warning").textContent).toContain("截断");
    select(13, 17);
    change("manual-label-input", "签订年份");
    change("manual-key-input", "body");
    expect(blocked()).toBe(true);
    change("manual-key-input", "year");
    expect(byId("change-preview").textContent).toContain("第 2 处");
    expect(byId("change-preview").textContent).toContain("签订年份 {{year}}");
    expect(onApplyFieldPlan).not.toHaveBeenCalled();
    let done!: (ok: boolean) => void;
    onApplyFieldPlan.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    click("manual-apply-btn");
    click("manual-apply-btn");
    expect(onApplyFieldPlan).toHaveBeenCalledTimes(1);
    expect(onApplyFieldPlan).toHaveBeenCalledWith({
      labels: [{ fieldKey: "year", label: "签订年份" }],
      ops: [{
        part: "prefix", paraIndex: 0, sourceChildIdx: 2, charStart: 12, charEnd: 16,
        occurrenceIndex: 1, expectedSelectedText: "2026", fieldKey: "year",
      }],
    });
    await act(async () => done(true));
    expect(screen.queryByTestId("fz-manual-selection-bar")).toBeNull();
  });

  it("preserves literal spaces, requires explicit reuse and abandons the review on source changes", async () => {
    const original = viewOf(paragraph("　  "), paragraph("{{party}}", { paraIndex: 3 }));
    const { props, onApplyFieldPlan, rerender } = editor(original);
    click("whole-prefix-0");
    expect((byId("manual-key-input") as HTMLInputElement).value).toBe("");
    change("manual-key-input", "party");
    expect(blocked()).toBe(true);
    expect(byId("same-name-sync-notice").textContent).toContain("第 4 段");
    click("reuse-confirm");
    expect(blocked()).toBe(false);
    change("manual-key-input", "partyA");
    change("manual-key-input", "party");
    expect(blocked()).toBe(true);
    click("reuse-confirm");
    rerender(<FixedZoneTextSelector {...props} view={{ ...original, fieldRevision: 3 }} />);
    expect(screen.queryByTestId("fz-manual-selection-bar")).toBeNull();
    expect(onApplyFieldPlan).not.toHaveBeenCalled();
    click("whole-prefix-0");
    change("manual-key-input", "new");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan.mock.calls[0][0].ops[0]).toMatchObject({
      expectedSelectedText: "　  ", charStart: 0, charEnd: 3,
    });
  });

  it("groups a paired token once and does not enable edits for an unpaired branch", () => {
    const view = viewOf(
      paragraph("{{item}}", { altPairingStatus: "paired", altBranch: "choice", canonicalParaIndex: 0 }),
      paragraph("{{item}}", { altPairingStatus: "paired", altBranch: "fallback", canonicalParaIndex: 0, paraIndex: 1 }),
      paragraph("单边", { paraIndex: 2, altPairingStatus: "unpaired", altBlockedReason: "缺少显示分支" })
    );
    editor(view);
    expect(buildGlobalFieldsInventory(view)[0].occurrenceCount).toBe(1);
    expect(screen.queryByTestId("fz-para-prefix-1")).toBeNull();
    expect(byId("para-prefix-2").textContent).toContain("缺少显示分支");
    expect(screen.queryByTestId("fz-whole-prefix-2")).toBeNull();
  });
});

function linked() {
  const view = viewOf(paragraph("🙂{{party}}，{{party}}，{{other}}"));
  view.sourceParagraphs = [paragraph("🙂甲，{{party}}，{{other}}")];
  view.fields[0].label = "甲方";
  const plan = {
    labels: [{ fieldKey: "party", label: "甲方" }],
    ops: [{
      part: "prefix", paraIndex: 0, sourceChildIdx: 2, charStart: 1, charEnd: 2,
      expectedSelectedText: "甲", occurrenceIndex: 0, fieldKey: "party",
    }],
  };
  return { view, plan };
}

describe("linked fields, combining new marks and saved placeholders", () => {
  it("maps a later saved token back to its original offset and unlinks only that occurrence", async () => {
    const { view, plan } = linked();
    const { onApplyFieldPlan } = editor(view, plan);
    click("edit-prefix-0-11");
    change("manual-label-input", "签署人");
    expect(blocked()).toBe(true);
    change("manual-key-input", "signer");
    expect(byId("change-preview").textContent).toContain("其余 1 处保留");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan).toHaveBeenCalledWith({
      ops: [...plan.ops, {
        action: "rename", part: "prefix", paraIndex: 0, sourceChildIdx: 2,
        expectedSelectedText: "{{party}}", charStart: 3, charEnd: 12,
        occurrenceIndex: 0, fieldKey: "signer",
      }],
      labels: [...plan.labels, { fieldKey: "signer", label: "签署人" }],
    });
  });

  it("changes one shared name with no token rewrite and cancels deletion without any write", async () => {
    const { view, plan } = linked();
    const { onApplyFieldPlan } = editor(view, plan);
    click("edit-prefix-0-1");
    click("remove-start");
    click("edit-all");
    expect(blocked()).toBe(true);
    click("replacement-clear");
    expect(blocked()).toBe(false);
    fireEvent.click(screen.getByText("取消"));
    expect(onApplyFieldPlan).not.toHaveBeenCalled();
    click("edit-prefix-0-1");
    click("edit-all");
    change("manual-label-input", "委托方");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan).toHaveBeenCalledWith({ ops: plan.ops, labels: [{ fieldKey: "party", label: "委托方" }] });
  });

  it("removes a new mark by omission, replacing only the stored token with explicit text", async () => {
    const { view, plan } = linked();
    const { onApplyFieldPlan } = editor(view, plan);
    click("edit-prefix-0-1");
    click("edit-all");
    click("remove-start");
    click("replacement-text");
    change("replacement-input", "{{oops}}");
    expect(blocked()).toBe(true);
    change("replacement-input", " 原名 ");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan).toHaveBeenCalledWith({
      labels: [],
      ops: [{
        action: "replace", replacementText: " 原名 ", part: "prefix", paraIndex: 0, sourceChildIdx: 2,
        fieldKey: "party", expectedSelectedText: "{{party}}", charStart: 3, charEnd: 12, occurrenceIndex: 0,
      }],
    });
  });

  it("keeps the original key when clearing a previously renamed stored token", () => {
    const { view, plan } = linked();
    const index = buildFieldIndex(view, plan);
    const rename = prepareFieldEdit(view, plan, index, index.byKey.get("party")![0], true,
      { kind: "set", fieldKey: "signer", label: "签署人", reuse: false }) as StudioFieldPlan;
    expect(rename.ops.map(op => [op.fieldKey, op.action])).toEqual([["signer", undefined], ["signer", "rename"]]);
    const renamed = { ...view, paragraphs: [paragraph("🙂{{signer}}，{{signer}}，{{other}}")] };
    const next = buildFieldIndex(renamed, rename);
    const clear = prepareFieldEdit(renamed, rename, next, next.byKey.get("signer")![1], false,
      { kind: "remove", replacement: "" }) as StudioFieldPlan;
    expect(clear.ops[1]).toMatchObject({ action: "replace", replacementText: "", fieldKey: "party" });
    expect(index.unresolved.size).toBe(0);
    expect(buildFieldIndex(renamed, plan).unresolved.size).toBe(1);
    expect(typeof selectFieldSpot(view, plan, view.sourceParagraphs![0], 0, 2)).toBe("string");
  });
});

type SegmentProps = ComponentProps<typeof StudioSegmentFields>;
function segmentProps(view: FixedZoneTextView, zoneState = "fixed"): SegmentProps {
  const fieldsState = {
    view, targetMode: "session", fieldPlan: empty, applyFieldPlan: vi.fn(async () => true),
    focusTargetParagraph: vi.fn(), focusHfScope: vi.fn(), clearTargetHighlight: vi.fn(),
  };
  const zoning = {
    selectedChildIdx: 2, selectedRange: { startChildIdx: 3, endChildIdxExclusive: 4 },
    segments: [{ range: { startChildIdx: 2, endChildIdxExclusive: 3 }, zoneState }],
  };
  return { fieldsState, zoning, section: null, activeSegment: null, onOpenFields: vi.fn() } as unknown as SegmentProps;
}

describe("fixed content in the current segment", () => {
  it("requires cell selection, disambiguates identical rows, and inserts only at an explicit empty cell", async () => {
    const cell = { inTableCell: true, tableId: "table", colIndex: 1 };
    const view = viewOf(
      paragraph("相同", { ...cell, rowIndex: 0 }),
      paragraph("相同", { ...cell, paraIndex: 1, rowIndex: 1 }),
      paragraph("", { ...cell, paraIndex: 2, rowIndex: 2, insertableCell: true }),
      paragraph("", { ...cell, paraIndex: 3, rowIndex: 3 })
    );
    const props = segmentProps(view);
    const { rerender } = render(<StudioSegmentFields {...props} />);
    expect(screen.queryByTestId("fz-whole-prefix-0")).toBeNull();
    expect(byId("table-cell-pick-prefix-1").textContent).toContain("第 2 行");
    click("table-cell-pick-prefix-1");
    expect(props.fieldsState.focusTargetParagraph).toHaveBeenCalledWith({ part: "prefix", paraIndex: 1 });
    function focus(paraIndex: number) {
      rerender(<StudioSegmentFields {...props} fieldsState={{
        ...props.fieldsState, activeTargetHighlight: { part: "prefix", paraIndex, nonce: paraIndex },
      }} />);
    }
    focus(1);
    expect(screen.queryByTestId("fz-whole-prefix-0")).toBeNull();
    click("whole-prefix-1");
    change("manual-key-input", "row");
    await act(async () => { click("manual-apply-btn"); });
    expect(props.fieldsState.applyFieldPlan).toHaveBeenCalledWith({
      labels: [], ops: [expect.objectContaining({ paraIndex: 1, expectedSelectedText: "相同" })],
    });
    focus(3);
    expect(screen.queryByTestId("fz-insert-prefix-3")).toBeNull();
    focus(2);
    click("insert-prefix-2");
    change("manual-key-input", "cell");
    await act(async () => { click("manual-apply-btn"); });
    expect(props.fieldsState.applyFieldPlan).toHaveBeenCalledWith({
      labels: [], ops: [expect.objectContaining({
        action: "insertCell", paraIndex: 2, expectedSelectedText: "", charStart: 0, charEnd: 0,
      })],
    });
    for (const zone of ["excluded", "body"]) {
      rerender(<StudioSegmentFields {...segmentProps(view, zone)} />);
      expect(screen.queryByTestId("fixed-zone-text-selector")).toBeNull();
    }
  });

  it("requires an explicit story and blocks linked changes through a locked part", () => {
    const view = viewOf(
      paragraph("{{party}}", { part: "header", zone: "header" }),
      paragraph("{{party}}", { part: "footer", zone: "footer" })
    );
    view.hfScopes = [
      { part: "header", zone: "header", sectionIndex: 2, headerFooterKind: "even", scopeLabel: "偶数页",
        linkToPrevious: true, syncSectionIndices: [1, 2], locked: false },
      { part: "footer", zone: "footer", sectionIndex: 2, headerFooterKind: "first", scopeLabel: "首页",
        linkToPrevious: false, syncSectionIndices: [2], locked: true, lockReasons: ["复杂域"] },
    ];
    const props = segmentProps(view);
    props.section = {
      sectionIndex: 2, label: "第 2 节", statusLabel: "", hasHeader: true, hasFooter: true,
      markedCount: 2, locked: false,
    };
    const { rerender } = render(<StudioSegmentFields {...props} />);
    expect(screen.queryByTestId("fz-edit-header-0-0")).toBeNull();
    change("segment-hf-picker", "header");
    expect(props.fieldsState.focusHfScope).toHaveBeenCalledWith({ sectionIndex: 2, part: "header" });
    props.fieldsState.activeHfScopeFilter = { sectionIndex: 2, part: "header" };
    rerender(<StudioSegmentFields {...props} />);
    expect(byId("para-header-0").textContent).toContain("偶数页");
    expect(byId("para-header-0").textContent).toContain("同步第 1、2 节");
    click("edit-header-0-0");
    click("edit-all");
    change("manual-key-input", "company");
    expect(blocked()).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("复杂域");
    props.fieldsState.activeHfScopeFilter = { sectionIndex: 2, part: "footer" };
    rerender(<StudioSegmentFields {...props} />);
    expect((byId("edit-footer-0-0") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("individual Word title results", () => {
  const title = { kind: "rebindable_title", text: "旧值", label: "TITLE", charStart: 2, charEnd: 4 };
  const source = () => paragraph("🙂 旧值!", { lockedSpans: [title] });

  it("requires a complete source result and explicit confirmation with a separate key", async () => {
    const view = viewOf(source());
    const { onApplyFieldPlan } = editor(view);
    click("rebind-title-prefix-0-2");
    expect(screen.getByRole("note").textContent).toContain("页眉");
    fireEvent.click(screen.getByText("取消"));
    expect(onApplyFieldPlan).not.toHaveBeenCalled();
    click("rebind-title-prefix-0-2");
    change("manual-label-input", "封面");
    change("manual-key-input", "Title");
    expect(blocked()).toBe(true);
    change("manual-key-input", "cover");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan).toHaveBeenCalledWith({
      ops: [{
        action: "mark", part: "prefix", paraIndex: 0, sourceChildIdx: 2, charStart: 2,
        charEnd: 4, expectedSelectedText: "旧值", occurrenceIndex: 0, fieldKey: "cover",
      }],
      labels: [{ fieldKey: "cover", label: "封面" }],
    });
  });

  it("prevents crossing a title and keeps other complex fields, stale text and headers locked", () => {
    const para = source();
    for (const [start, end] of [[1, 4], [2, 3], [2, 5]]) {
      expect(typeof selectFieldSpot(viewOf(para), empty, para, start, end)).toBe("string");
    }
    for (const other of [
      { ...para, text: "🙂 新值!" },
      { ...para, zone: "header" as const, part: "word/header1.xml" },
      { ...para, lockedSpans: [{ ...title, kind: "complex_field" }] },
      { ...para, lockedSpans: [title, { ...title, kind: "bookmark" }] },
    ]) {
      expect(typeof selectFieldSpot(viewOf(other), empty, other, 2, 4)).toBe("string");
    }
  });

  it("can undo an unsaved binding without losing its original title occurrence", async () => {
    const view = viewOf(paragraph("🙂 {{cover}}!"));
    view.sourceParagraphs = [source()];
    const { onApplyFieldPlan } = editor(view, {
      ops: [{ action: "mark", part: "prefix", paraIndex: 0, sourceChildIdx: 2,
        charStart: 2, charEnd: 4, expectedSelectedText: "旧值", occurrenceIndex: 0, fieldKey: "cover" }],
      labels: [],
    });
    expect(screen.queryByTestId("fz-rebind-title-prefix-0-2")).toBeNull();
    click("edit-prefix-0-2");
    click("remove-start");
    await act(async () => { click("manual-apply-btn"); });
    expect(onApplyFieldPlan).toHaveBeenCalledWith(empty);
  });
});
