// @vitest-environment happy-dom
import { useRef, useState } from "react";
import { act, cleanup, fireEvent, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_STYLE_PRESETS } from "../../../presets/stylePresets";
import type { DocxBodyStructureReport } from "../../../types/studioCompare";
import { applyBodyRangeDirect, createInitialZoningState, deriveZoneSelection } from "../studioZoningModel";
import { useStudioHistory } from "../useStudioHistory";
import type { StudioStyleSnapshot } from "../useStyleStudioDraft";
import type { ZoningSnapshot } from "../useStudioZoning";

const { replay } = vi.hoisted(() => ({ replay: vi.fn() }));
vi.mock("../../../lib/tauri", () => ({ applyFixedZoneFieldRewrites: replay }));

const report: DocxBodyStructureReport = {
  totalTopLevelChildren: 4,
  children: Array.from({ length: 4 }, (_, childIdx) => ({
    childIdx, kind: "paragraph" as const, previewText: "Text " + childIdx,
    anchorBlockId: "odp" + childIdx, sectionIndex: 1, containsToc: false, hasSectionBreak: false,
  })), groups: [], existingSlotChildIndices: [],
  cutBoundaries: [0, 1, 2, 3, 4].map(cutIdx => ({ cutIdx, allowed: true })),
  tocNotices: [], warnings: [],
  fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
};
const base: StudioStyleSnapshot = {
  draft: BUILTIN_STYLE_PRESETS[0], draftSnippets: [], draftSkeletonBlocks: [],
};
const adjusted = { ...base, draft: BUILTIN_STYLE_PRESETS[1] };
const field = (fieldKey: string) => ({
  fieldKey, part: "prefix", paraIndex: 0, charStart: 0, charEnd: 3,
  expectedSelectedText: "___", occurrenceIndex: 0,
});

function useExample({ identity, loaded }: { identity: string; loaded: boolean }) {
  const [style, setStyle] = useState(base);
  const [authored, setAuthored] = useState<ZoningSnapshot>();
  const source = createInitialZoningState(loaded ? report : null);
  const state = { ...source, ...authored };
  const outer = useRef(false);
  const zoneRestores = useRef(0);
  const history = useStudioHistory(identity, {
    styleSnapshot: style,
    isDirtyDraft: style !== base,
    savingTemplate: false,
    externalDirtyRef: outer,
    restoreStyleSnapshot: setStyle,
    handleResetToTemplateDefault: () => setStyle(base),
  }, {
    report: source.report,
    zoneSelection: deriveZoneSelection(state),
    snapshot: { segments: state.segments, styleOnly: state.styleOnly },
    restoreSnapshot: snapshot => {
      zoneRestores.current++;
      setAuthored(snapshot);
    },
    resetToUnassigned: () => setAuthored(undefined),
  }, { applying: false, reloadView: async () => {} }, identity, () => {});
  return {
    ...history, style, setStyle, zoneRestores, zone: deriveZoneSelection(state), segments: state.segments,
    select: (startChildIdx: number) => {
      const next = applyBodyRangeDirect(source, { startChildIdx, endChildIdxExclusive: 4 });
      if (!next.ok) throw Error("Invalid fixture range");
      setAuthored({ segments: next.state.segments, styleOnly: next.state.styleOnly });
    },
  };
}

const initialProps = { identity: "first", loaded: true };
afterEach(() => { cleanup(); replay.mockReset(); });

describe("Studio draft history", () => {
  it("hydrates early style steps without synthesizing an edit, and respects text inputs", () => {
    const { result, rerender } = renderHook(useExample, { initialProps: { ...initialProps, loaded: false } });
    act(() => result.current.setStyle(adjusted));
    rerender(initialProps);
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { ctrlKey: true, key: "z" });
    input.remove();
    expect(result.current.style).toBe(adjusted);
    fireEvent.keyDown(window, { ctrlKey: true, key: "z" });
    expect(result.current.style).toBe(base);
    expect(result.current.segments.length).toBeGreaterThan(0);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.dirty).toBe(false);
    fireEvent.keyDown(window, { ctrlKey: true, key: "y" });
    expect(result.current.style).toBe(adjusted);
    expect(result.current.canRedo).toBe(false);
    expect(replay).not.toHaveBeenCalled();
  });

  it("preserves the selected source through style undo and redo, including after restoring a range", () => {
    const { result } = renderHook(useExample, { initialProps });
    act(() => result.current.select(1));
    act(() => result.current.setStyle(adjusted));
    act(() => result.current.select(2));
    act(() => result.current.undo());
    expect(result.current.zoneRestores.current).toBe(1);
    act(() => result.current.undo());
    expect(result.current.style).toBe(base);
    act(() => result.current.redo());
    expect(result.current.style).toBe(adjusted);
    expect(result.current.zoneRestores.current).toBe(1);
    act(() => result.current.redo());
    expect(result.current.zoneRestores.current).toBe(2);
    expect(replay).not.toHaveBeenCalled();
  });

  it("resets style, range and marked fields in a single reversible operation", async () => {
    const { result } = renderHook(useExample, { initialProps });
    act(() => result.current.select(1));
    const zone = result.current.zone;
    act(() => result.current.setStyle(adjusted));
    act(() => result.current.append([field("client")]));
    await act(async () => result.current.reset());
    expect(replay).toHaveBeenCalledWith({ sessionId: "first", ops: [], replay: [], zoneSelection: undefined });
    expect(result.current.zone).toBeUndefined();
    expect(result.current.dirty).toBe(false);
    await act(async () => result.current.undo());
    expect(result.current.style).toBe(adjusted);
    expect(result.current.zone).toEqual(zone);
    expect(replay).toHaveBeenLastCalledWith({
      sessionId: "first", ops: [], replay: [[field("client")]], zoneSelection: zone,
    });
    await act(async () => result.current.redo());
    expect(result.current.dirty).toBe(false);
  });

  it("replays each batch only against its own shell and retries a rejected undo", async () => {
    const { result } = renderHook(useExample, { initialProps });
    act(() => result.current.select(1));
    const first = result.current.zone;
    act(() => result.current.append([field("one")]));
    act(() => result.current.select(2));
    const second = result.current.zone;
    act(() => result.current.append([field("two")]));
    replay.mockRejectedValueOnce(Error("stale"));
    await act(async () => result.current.undo());
    expect(result.current.error).toContain("stale");
    expect(result.current.canRedo).toBe(false);
    await act(async () => result.current.undo());
    expect(replay).toHaveBeenLastCalledWith(expect.objectContaining({
      replay: [[field("one")]], zoneSelection: first,
    }));
    await act(async () => result.current.redo());
    expect(replay).toHaveBeenLastCalledWith(expect.objectContaining({
      replay: [[field("two")]], zoneSelection: second,
    }));
  });

  it("rejects late replay and forgets prior batches even after returning to an old identity", async () => {
    let finish!: () => void;
    replay.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const { result, rerender } = renderHook(useExample, { initialProps });
    act(() => result.current.select(1));
    act(() => result.current.append([field("one")]));
    act(() => result.current.reset());
    expect(result.current.busy).toBe(true);
    rerender({ ...initialProps, identity: "second" });
    await act(async () => finish());
    await waitFor(() => expect(result.current.busy).toBe(false));
    rerender(initialProps);
    expect(result.current.canUndo).toBe(false);
    expect(result.current.dirty).toBe(false);
    expect(result.current.zone).toBeDefined();
  });
});
