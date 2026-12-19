import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS } from "../../presets/stylePresets";
import type { DocBlock } from "../../types/document";
import type { ParagraphLayout } from "../../types/layouts";
import type { DotxTemplateEntry, StyleProfile } from "../../types/style";

const layout: ParagraphLayout = { id: "caption", name: "图注", line: { rule: "atLeast", value: 320 } };
const base: StyleProfile = { ...BUILTIN_STYLE_PRESETS[0], id: "caption-test" };
const style: StyleProfile = { ...base, paragraphLayouts: [layout] };
const plain: DocBlock = { type: "paragraph", id: "p1", runs: [{ text: "图 1" }] };
const assigned = { ...plain, layoutRef: layout.id };
const snippet = { id: "s1", title: "插图题注", blocks: [assigned] };
const entry: DotxTemplateEntry = {
  id: style.id, name: style.name, description: "", category: "custom", shellHash: "hash",
  sourceKind: "external_dotx", roleMap: {}, fonts: [], warnings: [], profile: style, snippets: [snippet],
};

async function setup() {
  const { useAppStore: store } = await import("../useAppStore");
  const document = { ...store.getState().document, styleProfileId: base.id, blocks: [plain] };
  store.setState({
    document, templateSnapshot: style, effectiveStyle: style, activeStyleId: base.id,
    docOverrides: {}, dotxTemplates: [entry], isDirty: false,
    activeFileKind: "od", activeFileName: "caption.od", activeFilePath: "C:/ws/caption.od",
  });
  return { store, state: store.getState, document };
}

describe("paragraph layout transitions", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
  });
  afterEach(() => vi.useRealTimers());

  it("keeps a valid snippet undoable and rejects incompatible reset, switch and redo atomically", async () => {
    const { store, state, document } = await setup();
    store.setState({ templateSnapshot: base, docOverrides: { "/paragraphLayouts": [layout] } });
    expect(state().insertTemplateSnippet(snippet)).toBe(true);
    expect(state().document.blocks[1]).toMatchObject({ layoutRef: layout.id });
    const before = state();
    expect(state().resetStyleOverride("/paragraphLayouts")).toBe(false);
    expect(state().switchDocumentTemplate(BUILTIN_STYLE_PRESETS[0].id, { keepOverrides: false })).toBe(false);
    expect(state().document).toBe(before.document);
    expect(state().undoStack).toBe(before.undoStack);
    state().undo();
    expect(state().document.blocks).toEqual(document.blocks);
    expect(state().resetStyleOverride()).toBe(true);
    const history = state().redoStack;
    state().redo();
    expect(state().toast?.text).toContain(layout.id);
    expect(state().redoStack).toBe(history);
    expect(state().insertTemplateSnippet(snippet)).toBe(false);
    expect(state().applyStyleToCurrentDoc(style)).toBe(true);
    state().redo();
    expect(state().document.blocks).toEqual(before.document.blocks);
  });

  it("does not silently lose retained snippets while saving the library or upgrading an active file", async () => {
    const { state, store, document } = await setup();
    const save = {
      name: style.name, templateId: style.id, category: "custom", effectiveProfile: base,
      applyToLibrary: true, upgradeCurrentDocument: false,
    };
    expect((await state().commitStudioTemplateSave(save)).error).toContain(snippet.title);
    expect(await state().saveStyleProfile(base)).toBeNull();
    expect(state().dotxTemplates).toEqual([entry]);
    store.setState({ document: { ...document, blocks: [assigned] } });
    const response = await state().commitStudioTemplateSave({
      ...save, effectiveProfile: style, upgradeCurrentDocument: true, activeOdPath: "C:/ws/caption.od",
      nextDocOverrides: { "/paragraphLayouts": [] },
    });
    expect(response.error).toContain(layout.id);
    expect(state().dotxTemplates).toEqual([entry]);
    const cleared = await state().commitStudioTemplateSave({ ...save, clearSnippets: true });
    expect(cleared.result?.entry).not.toHaveProperty("snippets");
    expect(cleared.result?.entry.profile).not.toHaveProperty("paragraphLayouts");
  });

  it("retains an unresolved page break for repair and refuses to save the broken reference", async () => {
    const { state, store, document } = await setup();
    const broken = { ...document, blocks: [{ type: "page_break", id: "pb", layoutRef: "removed" } as const] };
    store.setState({ document: broken, isDirty: true });
    expect(await state().saveActiveFile()).toBe(false);
    expect(state().toast?.text).toContain("removed");
    expect(state().document).toBe(broken);
    expect(state().isDirty).toBe(true);
  });

  it("prevents a stale page break assignment from entering history or losing its template dependency", async () => {
    const { state, store } = await setup();
    const page: DocBlock = { type: "page_break", id: "pb", layoutRef: layout.id };
    expect(state().applyAgentProposal("分页", [page])).toBeNull();
    expect(state().applyStyleToCurrentDoc(base)).toBe(true);
    const pending = state();
    state().acceptAllDiffs();
    expect(state().pendingDiff).toBe(pending.pendingDiff);
    expect(state().document).toBe(pending.document);
    expect(state().undoStack).toBe(pending.undoStack);
    store.setState({ pendingDiff: null });
    expect(state().applyStyleToCurrentDoc(style)).toBe(true);
    expect(state().insertTemplateSnippet({ ...snippet, blocks: [page] })).toBe(true);
    const before = state();
    expect(state().switchDocumentTemplate(BUILTIN_STYLE_PRESETS[0].id, { keepOverrides: false })).toBe(false);
    expect(state().document).toBe(before.document);
    expect(state().undoStack).toBe(before.undoStack);
  });

  it("rejects missing and stale Agent assignments before revision and history changes", async () => {
    const { state } = await setup();
    const before = state();
    expect(state().applyAgentProposal("试改", [{ ...plain, layoutRef: "absent" }])).toContain("absent");
    expect(state()).toBe(before);
    expect(state().applyAgentProposal("图注", [assigned])).toBeNull();
    expect(state().applyStyleToCurrentDoc(base)).toBe(true);
    const pending = state();
    state().acceptAllDiffs();
    expect(state().pendingDiff).toBe(pending.pendingDiff);
    expect(state().undoStack).toBe(pending.undoStack);
    expect(await state().exportActiveRedlineDocx()).toBeNull();
    expect(state().toast?.text).toContain(layout.id);
    expect(state().applyStyleToCurrentDoc(style)).toBe(true);
    state().acceptAllDiffs();
    expect(state().document.blocks).toStrictEqual([assigned]);
  });

  it("prunes a redundant removal when the upgraded template has dropped the same layout", async () => {
    const { state, store } = await setup();
    expect(state().applyStyleToCurrentDoc(base)).toBe(true);
    expect(state().docOverrides).toEqual({ "/paragraphLayouts": [] });
    store.setState({
      dotxTemplates: [{ ...entry, profile: base, snippets: [] }],
      templateUpgradeBanner: { templateName: base.name, templateId: base.id, conflicts: [] },
    });
    expect(state().syncUpgradedTemplate()).toBe(true);
    expect(state().docOverrides).toEqual({});
    expect(state().effectiveStyle).not.toHaveProperty("paragraphLayouts");
  });

  it.each(["txt", "md", "welcome"] as const)("keeps references out of %s history", async kind => {
    const { state, store, document } = await setup();
    store.setState({ activeFileKind: kind });
    const before = state();
    expect(state().applyAgentProposal("图注", [assigned])).toContain(".od");
    expect(state().insertTemplateSnippet(snippet)).toBe(false);
    state().updateDocument({ ...document, blocks: [assigned] });
    expect(state().document).toBe(before.document);
    expect(state().pendingDiff).toBe(before.pendingDiff);
    expect(state().undoStack).toBe(before.undoStack);
  });
});
