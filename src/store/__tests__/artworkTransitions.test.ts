import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import { blocksToOdXml } from "../../lib/odxml";
import type { DocBlock } from "../../types/document";

const inline = (index: number): DocBlock => ({
  type: "paragraph", id: "p" + index, runs: [{ text: "" }],
  artwork: {
    kind: "inline", widthEmu: 100000 + index, heightEmu: 80000,
    display: { width: 10, height: 10, unitsPerInch: 96, commands: [
      { op: "rectangle", rect: [1, 1, 9, 9] },
    ] },
  },
});

const blank = (index: number): DocBlock => ({
  type: "paragraph", id: "p" + index, runs: [{ text: "Body " + index }],
});

async function setup(blocks: DocBlock[]) {
  const { useAppStore: store } = await import("../useAppStore");
  const style = BUILTIN_STYLE_PRESETS[0];
  const document = { ...store.getState().document, styleProfileId: style.id, blocks };
  store.setState({
    document, templateSnapshot: style, effectiveStyle: style, activeStyleId: style.id,
    activeFileKind: "od", activeFileName: "diagram.od", activeFilePath: "C:/ws/diagram.od",
    odDocXml: blocksToOdXml(blocks), isDirty: false,
  });
  return { store, state: store.getState };
}

describe("artwork document boundaries", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
  });
  afterEach(() => vi.useRealTimers());

  it.each(["txt", "md", "welcome"] as const)("avoids entering unsupported %s history", async kind => {
    const { store, state } = await setup([blank(0)]);
    store.setState({ activeFileKind: kind });
    const original = state();
    expect(state().updateOdDocXml(blocksToOdXml([inline(0)]))).toBe(false);
    expect(state().applyAgentProposal("diagram", [inline(0)])).toContain(".od");
    state().updateDocument({ ...original.document, blocks: [inline(0)] });
    expect(state().document).toBe(original.document);
    expect(state().undoStack).toBe(original.undoStack);
    expect(state().pendingDiff).toBe(original.pendingDiff);
  });

  it("requires a native engine for the display even when browser printing is available", async () => {
    const { store, state } = await setup([inline(0)]);
    const print = vi.fn();
    store.setState({ triggerPrintFallback: print });
    expect(await state().exportActivePdf()).toBeNull();
    expect(print).not.toHaveBeenCalled();
    expect(state().toast?.text).toContain("静态绘图");
  });

  it("checks both sides of a partial move before changing the revision or proposal", async () => {
    const same = Array.from({ length: 7 }, (_, i) => inline(i + 1));
    const { state } = await setup([inline(0), ...same, blank(8)]);
    const before = state();
    expect(state().applyAgentProposal("overflow", [inline(0), ...same, inline(8)])).toBeTruthy();
    expect(state()).toBe(before);
    expect(state().applyAgentProposal("move", [blank(0), ...same, inline(8)])).toBeNull();
    const proposed = state();
    const edits = proposed.pendingDiff!.entries.filter(x => x.kind === "modified");
    expect(edits).toHaveLength(2);
    state().acceptDiffEntry(edits[1].key);
    expect(state().pendingDiff).toBe(proposed.pendingDiff);
    state().rejectDiffEntry(edits[0].key);
    expect(state().pendingDiff).toBe(proposed.pendingDiff);
    expect(state().document).toBe(proposed.document);
    expect(state().undoStack).toBe(proposed.undoStack);
    state().acceptAllDiffs();
    expect(state().document.blocks).toEqual([blank(0), ...same, inline(8)]);
  });
});
