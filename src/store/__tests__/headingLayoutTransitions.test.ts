import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetMemoryStorage } from "../../../tests/setup/memoryStorage";
import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../presets/stylePresets";
import type { HeadingLayout } from "../../types/layouts";
import type { DotxTemplateEntry } from "../../types/style";

const layout: HeadingLayout = { id: "last", name: "末章", level: 1, beforeTwips: 0 };
const target = BUILTIN_STYLE_PRESETS[0];
const heading = { type: "heading" as const, id: "h1", level: 1 as const, text: "标题" };

async function setup() {
  const { useAppStore: store } = await import("../useAppStore");
  const base = cloneStyleProfile(target);
  base.id = "tpl-layout";
  base.headingLayouts = [layout];
  const doc = {
    ...store.getState().document,
    styleProfileId: base.id,
    blocks: [{ ...heading, layoutRef: layout.id }],
  };
  const plain = { ...doc, blocks: [heading] };
  store.setState({
    activeFileKind: "od", activeFileName: "layout.od", activeFilePath: "C:/ws/layout.od",
    templateSnapshot: base, effectiveStyle: base, activeStyleId: base.id,
    docOverrides: {}, document: doc, isDirty: false,
  });
  function assertRejected(previous: ReturnType<typeof store.getState>) {
    const { toast, ...after } = store.getState();
    const { toast: _toast, ...before } = previous;
    expect(toast).toMatchObject({ type: "error", text: expect.stringContaining("版式") });
    expect(after).toEqual(before);
    expect(after.document).toBe(before.document);
    expect(after.pendingDiff).toBe(before.pendingDiff);
    expect(after.undoStack).toBe(before.undoStack);
    expect(after.redoStack).toBe(before.redoStack);
  }
  return { store, doc, plain, base, assertRejected };
}

describe("heading layout references across document transitions", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    resetMemoryStorage();
  });
  afterEach(() => vi.useRealTimers());

  it("rejects a template switch before an Agent can apply further tweaks", async () => {
    const { store, assertRejected } = await setup();
    const { executeUpdateStyleProfile } = await import("../../lib/agent/executors/styleLintExportTools");
    const previous = store.getState();
    expect(previous.switchDocumentTemplate(target.id, { keepOverrides: false })).toBe(false);
    assertRejected(previous);
    expect(previous.setActiveStyleId(target.id)).toBe(false);
    assertRejected(previous);
    const result = executeUpdateStyleProfile({ styleId: target.id, bodyFontZh: "更改" }, previous);
    expect(result.isError).toBe(true);
    assertRejected(previous);
  });

  it("checks retained overrides and refuses to reset definitions used in the document", async () => {
    const { store, base, assertRejected } = await setup();
    store.setState({
      templateSnapshot: { ...base, headingLayouts: [] },
      docOverrides: { "/headingLayouts": [layout] },
    });
    const previous = store.getState();
    expect(previous.resetStyleOverride("/headingLayouts")).toBe(false);
    assertRejected(previous);
    expect(previous.resetStyleOverride()).toBe(false);
    assertRejected(previous);
    expect(previous.applyStyleToCurrentDoc({ ...base, headingLayouts: [] })).toBe(false);
    assertRejected(previous);
    expect(previous.switchDocumentTemplate(target.id, { keepOverrides: false })).toBe(false);
    assertRejected(previous);
    expect(previous.switchDocumentTemplate(target.id, { keepOverrides: true })).toBe(true);
    expect(store.getState().effectiveStyle.headingLayouts).toEqual([layout]);
  });

  it("keeps the upgrade banner and snapshot if the same id now belongs to another level", async () => {
    const { store, base, assertRejected } = await setup();
    const entry: DotxTemplateEntry = {
      id: base.id, name: base.name, description: "", category: "custom", shellHash: "hash",
      sourceKind: "external_dotx", roleMap: {}, fonts: [], warnings: [],
      profile: { ...base, headingLayouts: [{ ...layout, level: 2 }] },
    };
    store.setState({
      dotxTemplates: [entry],
      templateUpgradeBanner: { templateId: base.id, templateName: base.name, conflicts: [], dotxEntry: entry },
    });
    const previous = store.getState();
    expect(previous.syncUpgradedTemplate()).toBe(false);
    assertRejected(previous);
    store.setState({ docOverrides: { "/headingLayouts": [layout] } });
    expect(store.getState().syncUpgradedTemplate()).toBe(true);
    expect(store.getState().effectiveStyle.headingLayouts).toEqual([layout]);
  });

  it("rejects incompatible Studio upgrades before updating the library or the current document", async () => {
    const { store, base } = await setup();
    const previous = store.getState();
    const response = await previous.commitStudioTemplateSave({
      name: base.name, category: "custom", effectiveProfile: base,
      applyToLibrary: true, upgradeCurrentDocument: true, activeOdPath: "C:/ws/layout.od",
      nextDocOverrides: { "/headingLayouts": [] },
    });
    expect(response.result).toBeNull();
    expect(response.error).toContain("版式");
    expect(store.getState()).toBe(previous);
  });

  it.each(["undo", "redo"] as const)("preserves both stacks on a blocked %s and supports retry", async (direction) => {
    const { store, doc, plain, base, assertRejected } = await setup();
    if (direction === "undo") {
      store.getState().updateDocument(plain, true);
    } else {
      store.setState({ document: plain });
      store.getState().updateDocument(doc, true);
      store.getState().undo();
    }
    expect(store.getState().document.blocks).toEqual([heading]);
    expect(store.getState().applyStyleToCurrentDoc({ ...base, headingLayouts: [] })).toBe(true);
    const previous = store.getState();
    previous[direction]();
    assertRejected(previous);
    expect(store.getState().toast?.text).toContain(direction === "undo" ? "撤销" : "重做");
    store.getState()[direction]();
    assertRejected(previous);
    expect(store.getState().applyStyleToCurrentDoc(base)).toBe(true);
    store.getState()[direction]();
    expect(store.getState().document.blocks).toEqual(doc.blocks);
  });

  it("checks layouts on direct Agent writes to an empty document before changing title or fields", async () => {
    const { store, plain } = await setup();
    const { executeOdWrite, executeOdTree } = await import("../../lib/agent/executors/odTools");
    store.setState({ document: { ...plain, blocks: [] } });
    const previous = store.getState();
    const { docRevision } = JSON.parse(executeOdTree({}, previous).result);
    for (const block of ['<h1 layoutRef="missing">标题</h1>', '<h2 layoutRef="last">标题</h2>']) {
      const xml = '<od-fields><od-field key="issuer">变更</od-field></od-fields>\n<title>新标题</title>\n' + block;
      const res = executeOdWrite({ xml, expectedRevision: docRevision }, previous);
      expect(res.isError).toBe(true);
      expect(JSON.parse(res.result)).toMatchObject({ ok: false, docRevision, error: expect.stringContaining("版式") });
      expect(store.getState()).toBe(previous);
    }
    const valid = executeOdWrite({ xml: '<h1 layoutRef="last">标题</h1>' }, previous);
    expect(valid.isError).toBe(false);
    expect(store.getState().document.blocks[0]).toMatchObject({ layoutRef: "last" });
    expect(store.getState().pendingDiff).toBeNull();
  });

  it("rejects incompatible section writes and atomic edits without replacing existing proposals", async () => {
    const { store, plain } = await setup();
    const { executeOdWrite, executeOdEdit, executeOdTree } = await import("../../lib/agent/executors/odTools");
    store.setState({ document: plain });
    const valid = executeOdWrite({ xml: '<h1 layoutRef="last">标题</h1>\n<p>待审</p>' }, store.getState());
    expect(valid.isError).toBe(false);
    const previous = store.getState();
    const { docRevision, sections } = JSON.parse(executeOdTree({}, previous).result);
    const sectionId = sections.find((s: { level: number }) => s.level === 1).sectionId;
    const write = executeOdWrite({ sectionId, xml: '<h1 layoutRef="absent">标题</h1>' }, previous);
    const edit = executeOdEdit({
      summary: "Attempt an unknown heading layout",
      edits: [
        { oldText: "待审", newText: "不可部分生效" },
        { oldText: 'layoutRef="last"', newText: 'layoutRef="absent"' },
      ],
    }, previous);
    for (const res of [write, edit]) {
      expect(res.isError).toBe(true);
      expect(JSON.parse(res.result)).toMatchObject({ ok: false, docRevision, error: expect.stringContaining("absent") });
      expect(store.getState()).toBe(previous);
    }
  });

  it.each(["one", "all"])("rechecks a stale proposal on acceptance (%s) and allows retry", async (choice) => {
    const { store, plain, assertRejected } = await setup();
    const { executeOdEdit } = await import("../../lib/agent/executors/odTools");
    store.setState({ document: plain });
    const edit = executeOdEdit({
      summary: "Apply the last heading layout",
      edits: [{ oldText: "<h1", newText: '<h1 layoutRef="last"' }],
    }, store.getState());
    expect(edit.isError).toBe(false);
    expect(store.getState().switchDocumentTemplate(target.id)).toBe(true);
    const previous = store.getState();
    const entry = previous.pendingDiff!.entries.find((e) => e.kind === "modified")!;
    const accept = () => choice === "one"
      ? store.getState().acceptDiffEntry(entry.key)
      : store.getState().acceptAllDiffs();
    accept();
    assertRejected(previous);
    expect(store.getState().toast?.text).toContain("last");
    expect(store.getState().applyStyleToCurrentDoc({ ...target, headingLayouts: [layout] })).toBe(true);
    accept();
    expect(store.getState().pendingDiff).toBeNull();
    expect(store.getState().document.blocks[0]).toMatchObject({ layoutRef: "last" });
    expect(store.getState().undoStack).toHaveLength(previous.undoStack.length + 1);
    store.getState().undo();
    expect(store.getState().document.blocks).toEqual(plain.blocks);
  });

  it("allows independent edits and rejection when another pending layout becomes incompatible", async () => {
    const { store, plain, doc, base, assertRejected } = await setup();
    store.setState({ document: plain });
    expect(store.getState().applyAgentProposal("两条建议", [
      ...doc.blocks, { type: "paragraph", id: "p", runs: [{ text: "新增" }] },
    ])).toBeNull();
    expect(store.getState().applyStyleToCurrentDoc({
      ...base, headingLayouts: [{ ...layout, level: 2 }],
    })).toBe(true);
    const previous = store.getState();
    previous.acceptAllDiffs();
    assertRejected(previous);
    const paragraph = previous.pendingDiff!.entries.find((e) => e.kind === "added")!;
    previous.acceptDiffEntry(paragraph.key);
    const accepted = store.getState().document.blocks[1];
    expect(accepted).toMatchObject({ type: "paragraph", runs: [{ text: "新增" }] });
    store.getState().rejectAllDiffs();
    expect(store.getState().pendingDiff).toBeNull();
    expect(store.getState().document.blocks[0]).toEqual(heading);
    expect(store.getState().document.blocks[1]).toEqual(accepted);
  });

  it("allows Markdown headings without a layout to change templates and undo", async () => {
    const { store, plain } = await setup();
    store.setState({ activeFileKind: "md", activeFileName: "a.md", activeFilePath: "C:/ws/a.md", document: plain });
    expect(store.getState().switchDocumentTemplate(target.id)).toBe(true);
    store.getState().updateDocument({ ...plain, blocks: [{ ...heading, text: "新标题" }] }, true);
    store.getState().undo();
    expect(store.getState().document.blocks).toEqual([heading]);
  });
});
