// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FixedZoneFieldRewriteOp, FixedZoneParaItem, FixedZoneTextView, StudioZoneSelection,
} from "../../../types/style";
import type { DocxBodyStructureReport } from "../../../types/studioCompare";
import { labelsAfterEdit, planRangeFields, returnToLibrary, type SessionMarks } from "../studioRangeFields";
import { StudioRangeConfirmation, useStudioRangeGuard } from "../StudioRangeConfirmation";
import { resolvePaneATargetAnchor } from "../fixedZoneSelectorModel";
import type { ZoningChange } from "../useStudioZoning";

const { inspect, rewrite } = vi.hoisted(() => ({ inspect: vi.fn(), rewrite: vi.fn() }));
vi.mock("../../../lib/tauri", () => ({
  inspectFixedZoneTextView: inspect, applyFixedZoneFieldRewrites: rewrite,
}));

const zone = (startChildIdx: number, endChildIdxExclusive: number): StudioZoneSelection =>
  ({ mode: "userTopLevelRange", startChildIdx, endChildIdxExclusive });

const op = (fieldKey: string, paraIndex: number, part = "suffix"): FixedZoneFieldRewriteOp => ({
  fieldKey, part, paraIndex, charStart: 0, charEnd: 4, occurrenceIndex: 0, expectedSelectedText: "____",
});

const para = (sourceChildIdx: number, paraIndex: number, column: number): FixedZoneParaItem => ({
  part: "suffix", zone: "suffix", paraIndex, text: "____", sourceChildIdx,
  inTableCell: true, rowIndex: 0, colIndex: column, lockedSpans: [], existingTokens: [],
});

const header: FixedZoneParaItem = {
  part: "word/header1.xml", zone: "header", paraIndex: 0,
  text: "____", inTableCell: false, lockedSpans: [], existingTokens: [],
};

const view = (...paragraphs: FixedZoneParaItem[]): FixedZoneTextView => ({
  targetKind: "studio_session", sessionId: "session", fields: [], paragraphs, diagnostics: [], canEdit: true,
});

const from = view(para(4, 0, 0), para(5, 1, 0), para(5, 2, 1), header);
const to = view(para(5, 0, 0), para(5, 1, 1), header);
const marks: SessionMarks = {
  zone: zone(1, 4),
  sessionId: "session", labels: [], ops: [op("lost", 0), op("second", 2), op("company", 0, header.part)],
};

function change(): ZoningChange {
  return {
    previous: { styleOnly: false, segments: [] }, next: { styleOnly: false, segments: [] },
    previousSelection: marks.zone, nextSelection: zone(1, 5), disjoint: false,
    affectedFieldKeys: [], commit: vi.fn(() => true),
  };
}

function controller(value?: SessionMarks) {
  return { marks: value, revision: () => 7, setMarks: vi.fn(),
    library: { waiting: false, session: undefined, error: undefined },
    apply: rewrite.mockResolvedValue({ fieldRevision: 8 }),
  };
}

function mount() {
  const options = {
    identity: "draft", sessionId: "session", sessions: controller(marks), setBusy: vi.fn(),
  };
  const hook = renderHook(useStudioRangeGuard, { initialProps: options });
  return { ...hook, options };
}

afterEach(() => { cleanup(); inspect.mockReset(); rewrite.mockReset(); });

describe("fixed field safety during manual zoning", () => {
  it("rebases repeated cells by original child and ordinal, preserving batch order", () => {
    const plan = planRangeFields(marks, from, zone(1, 5), to);
    expect(plan.removed).toEqual(["lost"]);
    expect(plan.next.ops).toEqual([op("second", 1), op("company", 0, header.part)]);
  });

  it("preserves an explicit title binding and rejects a same-text literal at the new position", () => {
    const title = { kind: "rebindable_title", text: "____", label: "TITLE", charStart: 0, charEnd: 4 };
    const field = { ...para(5, 1, 0), lockedSpans: [title] };
    const mark = { ...op("cover", 1), action: "mark" as const, sourceChildIdx: 5 };
    const before = { ...marks, ops: [mark] };
    const source = view(para(4, 0, 0), field);
    const next = zone(1, 5);
    const rebased = planRangeFields(before, source, next, view({ ...field, paraIndex: 0 }));
    expect(rebased.next.ops).toEqual([{ ...mark, paraIndex: 0 }]);
    expect(() => planRangeFields(before, source, next, view(para(5, 0, 0)))).toThrow("位置无法核实");
  });

  it("suspends a removed row and its label and restores only the original occurrence", () => {
    const label = { fieldKey: "lost", label: "Invoice" };
    const moved = planRangeFields({ ...marks, labels: [label] }, from, zone(1, 5), to);
    expect(moved.next.labels).toEqual([]);
    expect(moved.next.inactiveLabels).toEqual([label]);
    expect(moved.next.ops.map(op => op.fieldKey)).not.toContain("lost");
    const back = planRangeFields(moved.next, to, marks.zone, from);
    expect(back.next.labels).toEqual([label]);
    expect(back.next.ops.at(-1)).toEqual(op("lost", 0));
    expect(back.restored).toHaveLength(1);
    const changed = view({ ...para(4, 0, 0), text: "___!" }, ...from.paragraphs.slice(1));
    expect(() => planRangeFields(moved.next, to, marks.zone, changed)).toThrow("位置无法核实");
  });

  it("restores the shared label when the last visible peer was removed or renamed", () => {
    const label = { fieldKey: "year", label: "Signing year" };
    const shared = { ...marks, ops: [op("year", 0), op("year", 2)], labels: [label] };
    const { next } = planRangeFields(shared, from, zone(1, 5), to);
    expect(next.labels).toEqual([label]);
    expect(labelsAfterEdit(next, { ops: next.ops, labels: [{ ...label, label: "Year" }] })).toEqual([]);
    for (const ops of [[], [op("other", 1)]]) {
      const plan = { ops, labels: [] };
      const edited = { ...next, ...plan, inactiveLabels: labelsAfterEdit(next, plan) };
      expect(edited.inactiveLabels).toEqual([label]);
      const back = planRangeFields(edited, to, shared.zone, from);
      expect(back.next.labels).toEqual([label]);
      expect(back.next.ops).toEqual([...ops.map(() => op("other", 2)), op("year", 0)]);
    }
  });

  it("retains the Word positions while the attached library shell is active", () => {
    const old = { sessionId: "saved", ops: [op("original", 0)], labels: [] };
    const cleared = planRangeFields({ ...marks, library: old }, from, undefined, undefined);
    const library = returnToLibrary(cleared.next, "saved")!;
    expect(library.ops).toEqual(old.ops);
    expect(library.inactiveWord?.ops).toEqual([]);
    const revived = planRangeFields(library.inactiveWord!, undefined, marks.zone, from);
    expect(revived.next.ops).toEqual(marks.ops);
    expect(revived.restored).toHaveLength(3);
  });

  it("moves a surviving suffix table to the prefix and reports a pruned header", () => {
    const prefix = [para(5, 4, 0), para(5, 5, 1)].map(p => ({
      ...p, part: "prefix", zone: "prefix" as const,
    }));
    const plan = planRangeFields(marks, from, {
      mode: "userTopLevelRange", startChildIdx: 6, endChildIdxExclusive: 7,
      excludedRanges: [{ startChildIdx: 4, endChildIdxExclusive: 5 }],
    }, view(...prefix));
    expect(plan.removed).toEqual(["lost", "company"]);
    expect(plan.next.ops).toEqual([op("second", 5, "prefix")]);
  });

  it("refuses to guess when a destination cell or source identity is missing", () => {
    expect(() => planRangeFields(marks, from, zone(1, 5), view(para(5, 1, 1)))).toThrow("位置无法核实");
    expect(() => planRangeFields(marks, view(para(4, 0, 0)), zone(1, 5), to)).toThrow("原文位置");
    expect(planRangeFields(marks, from, undefined, undefined).removed).toEqual(["lost", "second", "company"]);
  });

  it("shows exact lost keys and only commits retained changes after confirmation", async () => {
    const { options, result } = mount();
    const next = change();
    inspect.mockResolvedValueOnce(from).mockResolvedValueOnce(to);
    await act(async () => { expect(result.current.beforeChange(next)).toBe(false); });
    expect(next.commit).not.toHaveBeenCalled();
    expect(rewrite).not.toHaveBeenCalled();
    render(<StudioRangeConfirmation guard={result.current} />);
    expect(screen.getByText("lost")).toBeTruthy();
    expect(screen.queryByText("second")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-confirm-range-change"));
    await waitFor(() => expect(next.commit).toHaveBeenCalledTimes(1));
    const retained = [op("second", 1), op("company", 0, header.part)];
    expect(rewrite).toHaveBeenCalledWith("session", next.nextSelection, { ops: retained, labels: [] });
    expect(options.sessions.setMarks).toHaveBeenCalledWith(expect.objectContaining({
      zone: next.nextSelection, ops: retained, suspended: [expect.objectContaining({ op: op("lost", 0) })],
    }));
  });

  it("leaves native state and the draft unchanged on cancellation or invalid replay", async () => {
    const { options, result } = mount();
    const next = change();
    inspect.mockResolvedValueOnce(from).mockResolvedValueOnce(to);
    await act(async () => { result.current.beforeChange(next); });
    act(() => result.current.cancel());
    expect(rewrite).not.toHaveBeenCalled();
    inspect.mockResolvedValueOnce(from).mockResolvedValueOnce(to);
    rewrite.mockRejectedValueOnce(Error("stale selection"));
    await act(async () => { result.current.beforeChange(next); });
    await act(async () => result.current.confirm());
    expect(result.current.error).toContain("stale selection");
    expect(next.commit).not.toHaveBeenCalled();
    expect(options.sessions.setMarks).not.toHaveBeenCalled();
  });

  it("rejects a late mapping from the previous document", async () => {
    const { options, result, rerender } = mount();
    const next = change();
    let resolve!: (v: FixedZoneTextView) => void;
    inspect.mockResolvedValueOnce(from).mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    act(() => { result.current.beforeChange(next); });
    rerender({ ...options, identity: "other", sessionId: "other-session" });
    await act(async () => resolve(to));
    expect(result.current.pending).toBeNull();
    expect(next.commit).not.toHaveBeenCalled();
    expect(rewrite).not.toHaveBeenCalled();
  });
});

describe("manual range targeting and confirmation", () => {
  it("requires an explicit choice when a section has several stories, regardless of page parity", () => {
    const scope = {
      sectionIndex: 2, part: header.part, zone: "header", headerFooterKind: "first" as const,
      linkToPrevious: false, syncSectionIndices: [2], scopeLabel: "First", locked: false,
      anchorBlockId: "first",
    };
    const hfScopes = [scope, {
      ...scope, part: "word/header2.xml", headerFooterKind: "even" as const, anchorBlockId: "even",
    }];
    const children = [{
      sectionIndex: 2, childIdx: 19, anchorBlockId: "odp18", kind: "paragraph" as const,
      previewText: "", containsToc: false, hasSectionBreak: false,
    }];
    const meta = { page: 14, yRatio: 0.01, zoneHint: "header" as const, nearestBlockId: "odp18" };
    const source = { ...view(header), hfScopes };
    expect(resolvePaneATargetAnchor("odp18", meta, source, children)).toEqual({ kind: "choose_scope" });
    expect(resolvePaneATargetAnchor("first", meta, source, children)).toMatchObject({
      kind: "hf", scope, sectionIndex: 2,
    });
    expect(resolvePaneATargetAnchor("odp18", meta, { ...source, hfScopes: [scope] }, children))
      .toMatchObject({ kind: "hf", scope, sectionIndex: 2 });
    expect(resolvePaneATargetAnchor("odp18", meta, source, [])).toEqual({ kind: "choose_scope" });
  });

  it("never guesses between paragraphs at the same anchor", () => {
    const repeated = { ...header, anchorBlockId: "shared" };
    const source = view(repeated, { ...repeated, paraIndex: 1 });
    expect(resolvePaneATargetAnchor("shared", { page: 2, yRatio: 0.5 }, source, []))
      .toEqual({ kind: "segment", anchorId: "shared" });
  });

  it("asks before replacing a disjoint body even without field edits", async () => {
    const stableBusy = vi.fn();
    const next = { ...change(), nextSelection: zone(6, 8), disjoint: true };
    const { result } = renderHook(() => useStudioRangeGuard({
      identity: "new", setBusy: stableBusy, sessions: controller(),
    }));
    act(() => { expect(result.current.beforeChange(next)).toBe(false); });
    expect(next.commit).not.toHaveBeenCalled();
    expect(result.current.pending?.change.nextSelection).toEqual(zone(6, 8));
    await act(async () => result.current.confirm());
    expect(next.commit).toHaveBeenCalledTimes(1);
    expect(rewrite).not.toHaveBeenCalled();
  });

  it("restores the original session when the range revision changes during replay", async () => {
    const { options, result } = mount();
    const next = { ...change(), commit: vi.fn(() => false) };
    inspect.mockResolvedValueOnce(from).mockResolvedValueOnce(to);
    await act(async () => { result.current.beforeChange(next); });
    await act(async () => result.current.confirm());
    expect(rewrite).toHaveBeenCalledTimes(2);
    expect(rewrite).toHaveBeenLastCalledWith("session", marks.zone, { ops: marks.ops, labels: [] }, 8);
    expect(result.current.error).toContain("范围已变化");
    expect(options.sessions.setMarks).not.toHaveBeenCalled();
  });
});

describe("surviving story preflight", () => {
  const story = { part: "word/customCoverHdr.xml", fieldKeys: ["company"] };
  const shared = { part: "word/header2.xml", fieldKeys: ["company"] };
  const report: DocxBodyStructureReport = {
    totalTopLevelChildren: 6, children: [], groups: [], cutBoundaries: [],
    existingSlotChildIndices: [], tocNotices: [], warnings: [],
    fieldsSummary: { totalCount: 1, placeholderKeys: ["company"], docpropertyKeys: [],
      corePropertyKeys: [], fields: [] },
    headerFooterParts: [story, shared],
  };
  const setup = (source = report) => {
    const options = { identity: "draft", sessionId: "session", report: source,
      setBusy: vi.fn(), sessions: controller() };
    return renderHook(useStudioRangeGuard, { initialProps: options });
  };

  it("reports the lost header even if a body field and another header retain its key", async () => {
    const { result } = setup();
    const next = change();
    const body = { ...para(5, 0, 0), existingTokens: [
      { charStart: 0, charEnd: 11, rawToken: "{{company}}", fieldKey: "company" },
    ] };
    inspect.mockResolvedValueOnce({ ...view(body), headerFooterParts: [story, shared] })
      .mockResolvedValueOnce({ ...view(body), headerFooterParts: [shared] });
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.pending?.removed).toEqual(["company"]);
    expect(next.commit).not.toHaveBeenCalled();
    expect(rewrite).not.toHaveBeenCalled();
  });

  it("only blocks a broken link if its referring header survives", async () => {
    const part = { ...story, fieldKeys: [] };
    const { result } = setup({ ...report, headerFooterParts: [part], bookmarkLinks: [
      { name: "chapter", sourcePart: part.part, targetChildIdx: 4 },
    ] });
    const next = { ...change(), previousSelection: undefined };
    inspect.mockResolvedValueOnce({ ...view(header), headerFooterParts: [part] });
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.error).toContain("chapter");
    expect(next.commit).not.toHaveBeenCalled();
    inspect.mockResolvedValueOnce(view());
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.error).toBe("");
    expect(next.commit).toHaveBeenCalledTimes(1);
  });

  it("checks the surviving final story when entering style-only mode", async () => {
    const { result } = setup();
    const next = { ...change(), nextSelection: { mode: "styleOnly" as const } };
    inspect.mockResolvedValueOnce({ ...view(header), headerFooterParts: [shared] })
      .mockResolvedValueOnce({ ...view(header), headerFooterParts: [shared] });
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.pending).toBeNull();
    expect(next.commit).toHaveBeenCalledTimes(1);
    expect(inspect).toHaveBeenLastCalledWith({ sessionId: "session", expectedFieldRevision: 7, zoneSelection: next.nextSelection });
  });

  it("discloses both saved rows even when the attached source keeps one identical key and category", async () => {
    const field = { key: "client", label: "Client", sourceKind: "placeholder", required: false,
      locations: ["prefixTable" as const] };
    const existing = (rowIndex: number): FixedZoneParaItem => ({
      ...para(4, rowIndex, 1), part: "prefix", zone: "prefix", rowIndex, text: "{{client}}",
      existingTokens: [{ fieldKey: "client", rawToken: "{{client}}", charStart: 0, charEnd: 10 }],
    });
    const saved = { ...view(existing(0), existing(1)), sessionId: "library", fields: [field] };
    const source = { ...view(existing(0)), fields: [field] };
    const sessions = { ...controller(), library: {
      waiting: false, error: undefined, session: { sessionId: "library", draftDocKey: "lib", fieldRevision: 7,
        templateId: "tpl", templateRevision: "rev", shellHash: "hash" },
    } };
    const options = { identity: "draft", sessionId: "session", setBusy: vi.fn(), sessions, savedFields: [field] };
    const { result } = renderHook(useStudioRangeGuard, { initialProps: options });
    const next = { ...change(), previousSelection: undefined };
    inspect.mockResolvedValueOnce(source).mockResolvedValueOnce(saved);
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.pending?.fields?.locations).toEqual([
      "client · prefix，第 1 行，第 2 列，段落 1，第 1 字符",
      "client · prefix，第 2 行，第 2 列，段落 2，第 1 字符",
    ]);
    expect(next.commit).not.toHaveBeenCalled();
    act(() => result.current.cancel());
    expect(rewrite).not.toHaveBeenCalled();
  });

  it("checks saved field locations independently of their keys", async () => {
    const field = { key: "company", label: "Company", sourceKind: "placeholder", required: false };
    const options = { identity: "draft", sessionId: "session", setBusy: vi.fn(), sessions: controller(),
      savedFields: [{ ...field, locations: ["header" as const, "prefixBody" as const] }] };
    const { result } = renderHook(useStudioRangeGuard, { initialProps: options });
    const next = { ...change(), previousSelection: undefined };
    inspect.mockResolvedValueOnce({ ...view(), fields: [{ ...field, locations: ["prefixBody"] }] });
    await act(async () => { result.current.beforeChange(next); });
    expect(result.current.pending?.removed).toEqual(["company"]);
    expect(next.commit).not.toHaveBeenCalled();
  });
});
