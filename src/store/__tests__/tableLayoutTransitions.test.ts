import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocBlock } from "../../types/document";
import type { TableLayout } from "../../types/layouts";

const layout: TableLayout = { id: "small", name: "窄表", columnTwips: [200, 800] };
const base = BUILTIN_STYLE_PRESETS[0];
const profile = { ...base, tableLayouts: [layout] };
const table: Extract<DocBlock, { type: "table" }> = {
  type: "table", id: "table", grid: {}, headers: [], rows: [["A", "B"]],
};
const styled = { ...table, grid: { layoutRef: layout.id } };
const snippet = { id: "example", title: "窄表", blocks: [styled] };

async function setup() {
  const { useAppStore: store } = await import("../useAppStore");
  store.setState({
    activeFileKind: "od", activeFileName: "table.od", activeFilePath: "C:/ws/table.od",
    templateSnapshot: profile, effectiveStyle: profile, activeStyleId: profile.id,
    docOverrides: {}, document: { ...store.getState().document, blocks: [table] },
    selectedBlockIds: [], pendingDiff: null, isDirty: false,
  });
  return store;
}

describe("table layout references across proposal and template boundaries", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
  });
  afterEach(() => vi.useRealTimers());

  it("blocks stale proposals and redlines until the compatible layout is restored", async () => {
    const state = (await setup()).getState;
    const { executeOdEdit } = await import("../../lib/agent/executors/odTools");
    const edit = executeOdEdit({
      summary: "Apply the small table layout",
      edits: [{ oldText: 'data-grid="true"', newText: 'data-layout-ref="small"' }],
    }, state());
    expect(edit.isError).toBe(false);
    const proposed = state().pendingDiff!;
    const entry = proposed.entries.find(item => item.kind === "modified")!;
    expect(entry).toBeDefined();
    expect(state().applyStyleToCurrentDoc(base)).toBe(true);
    expect(state().docOverrides).toEqual({ "/tableLayouts": [] });
    const before = state();
    expect(await state().exportActiveRedlineDocx("C:/ws/redline.docx")).toBeNull();
    expect(state().toast?.text).toContain(layout.id);
    state().acceptDiffEntry(entry.key);
    state().acceptAllDiffs();
    expect(state().pendingDiff).toBe(proposed);
    expect(state().document).toBe(before.document);
    expect(state().undoStack).toBe(before.undoStack);
    expect(state().resetStyleOverride("/tableLayouts")).toBe(true);
    state().acceptAllDiffs();
    expect(state().pendingDiff).toBeNull();
    expect(state().document.blocks).toEqual([styled]);
    state().undo();
    expect(state().document.blocks).toEqual([table]);
  });

  it("rejects an incompatible write even for an empty document and keeps malformed proposals atomic", async () => {
    const store = await setup();
    const { executeOdWrite } = await import("../../lib/agent/executors/odTools");
    store.setState({ document: { ...store.getState().document, blocks: [] } });
    const before = store.getState();
    for (const xml of [
      '<table data-layout-ref="small"><tr><td>A</td></tr></table>',
      '<table data-layout-ref="missing"><tr><td>A</td><td>B</td></tr></table>',
    ]) {
      const result = executeOdWrite({ xml: "<od-title>Changed</od-title>" + xml }, before);
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.result).error).toContain("版式");
    }
    expect(before.applyAgentProposal("Invalid", [{ ...table, grid: { layoutRef: " bad" } }])).toContain("版式");
    expect(store.getState()).toBe(before);
  });

  it("checks snippets against their target profile before library saves and against the document on insert", async () => {
    const state = (await setup()).getState;
    const rejected = await state().commitStudioTemplateSave({
      name: base.name, category: "custom", effectiveProfile: base,
      applyToLibrary: true, upgradeCurrentDocument: false, snippets: [snippet],
    });
    expect(rejected.error).toContain(layout.id);
    expect(state().applyStyleToCurrentDoc(base)).toBe(true);
    const before = state();
    expect(before.insertTemplateSnippet(snippet)).toBe(false);
    expect(state().document).toBe(before.document);
    expect(state().undoStack).toBe(before.undoStack);
    expect(state().resetStyleOverride()).toBe(true);
    expect(state().insertTemplateSnippet(snippet)).toBe(true);
    const copy = state().document.blocks[1];
    expect(copy).toMatchObject({ ...styled, id: expect.any(String) });
    expect(copy.id).not.toBe(table.id);
    expect(state().switchDocumentTemplate(base.id, { keepOverrides: false })).toBe(false);
    const upgrade = await state().commitStudioTemplateSave({
      name: profile.name, category: "custom", effectiveProfile: profile,
      applyToLibrary: true, upgradeCurrentDocument: true, activeOdPath: "C:/ws/table.od",
      nextDocOverrides: { "/tableLayouts": [] },
    });
    expect(upgrade.error).toContain(layout.id);
    state().undo();
    expect(state().document.blocks).toEqual([table]);
  });

  it("protects retained snippets during a profile-only save and permits explicit deletion", async () => {
    const store = await setup();
    const state = store.getState;
    const id = "custom-table";
    const editedProfile = { ...base, id };
    const entry = {
      id, name: base.name, description: "", category: "custom", shellHash: "hash",
      sourceKind: "external_dotx", roleMap: {}, fonts: [], warnings: [],
      profile: { ...profile, id }, snippets: [snippet],
    };
    store.setState({ dotxTemplates: [entry] });
    expect(await state().saveStyleProfile(editedProfile)).toBeNull();
    expect(state().toast?.text).toContain(layout.id);
    const request = {
      name: entry.name, templateId: id, category: entry.category, effectiveProfile: editedProfile,
      applyToLibrary: true, upgradeCurrentDocument: false,
    };
    const rejected = await state().commitStudioTemplateSave(request);
    expect(rejected.error).toContain(layout.id);
    expect(state().dotxTemplates[0]).toBe(entry);
    const ok = await state().commitStudioTemplateSave({ ...request, clearSnippets: true });
    expect(ok.result?.appliedToLibrary).toBe(true);
    expect(state().dotxTemplates[0].snippets).toBeUndefined();
    expect(state().dotxTemplates[0].profile.tableLayouts).toBeUndefined();
  });
});
