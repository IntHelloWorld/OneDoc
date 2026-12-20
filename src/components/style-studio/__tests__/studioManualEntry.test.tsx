// @vitest-environment happy-dom
import { forwardRef, useImperativeHandle, useRef, type ForwardedRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";

import { inspectStudioSourceFormat } from "../../../lib/tauri";
import * as runtime from "../../../lib/tauri/runtime";

const testState = vi.hoisted(() => ({ isTauri: true }));

vi.mock("../../pdf/PdfJsSurface", async () => ({
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: { pdfPath: string | null; resetKey?: string },
      ref: ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: () => boolean;
        scrollToPage: () => boolean;
        scrollToPageRatio: () => boolean;
        getViewportPagePosition: () => { page: number; yRatio: number } | null;
        measureAnchors: () => { anchors: []; maxScrollY: number };
      }>
    ) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: () => true,
        scrollToPage: () => true,
        scrollToPageRatio: () => true,
        getViewportPagePosition: () => ({ page: 1, yRatio: 0.2 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));
      return <div ref={containerRef} data-testid={`mock-pdf-${props.resetKey ?? "default"}`} data-pdf-path={props.pdfPath ?? ""} />;
    }),
}));

const tauriMocks = vi.hoisted(() => ({
  inspectDocxBodyStructure: vi.fn(),
  openStudioDraftSession: vi.fn(),
  renderStudioDraftPdf: vi.fn(),
  closeStudioDraftSession: vi.fn(async () => true),
  auditDotxTemplateLeak: vi.fn(),
  inspectFixedZoneTextView: vi.fn(),
  saveStudioTemplate: vi.fn(),
  exportOdtplTemplate: vi.fn(),
  pickSaveOdtplPath: vi.fn(),
  updateDotxHeadingNumberingMode: vi.fn(),
  renderDocxPdf: vi.fn(async () => ({
    ok: true, pdfPath: "C:\\ws\\truth.pdf", cached: true, durationMs: 5, pages: 2, engine: "word", isTruthGrade: true, warnings: [],
  })),
  subscribeRenderProgress: vi.fn(async () => () => {}),
  getRenderEngines: vi.fn(async () => ({
    available: true,
    engines: [{ kind: "word" as const, displayName: "Microsoft Word", version: "16.0", isTruthGrade: true, isDefaultDocxHost: true }],
    truthPreviewSupported: true,
    circuitBroken: false,
  })),
  cancelRenderJob: vi.fn(async () => ({ docKey: "studio-preview", cancelledQueued: false, cancelledActive: false })),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
}));

vi.mock("../../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => testState.isTauri,
    inspectDocxBodyStructure: tauriMocks.inspectDocxBodyStructure,
    inspectStudioSourceFormat: vi.fn((await import("./helpers/studioChildren")).inspectSourceFixture),
    openStudioDraftSession: tauriMocks.openStudioDraftSession,
    renderStudioDraftPdf: tauriMocks.renderStudioDraftPdf,
    closeStudioDraftSession: tauriMocks.closeStudioDraftSession,
    auditDotxTemplateLeak: tauriMocks.auditDotxTemplateLeak,
    inspectFixedZoneTextView: tauriMocks.inspectFixedZoneTextView,
    saveStudioTemplate: tauriMocks.saveStudioTemplate,
    exportOdtplTemplate: tauriMocks.exportOdtplTemplate,
    pickSaveOdtplPath: tauriMocks.pickSaveOdtplPath,
    updateDotxHeadingNumberingMode: tauriMocks.updateDotxHeadingNumberingMode,
    renderDocxPdf: tauriMocks.renderDocxPdf,
    subscribeRenderProgress: tauriMocks.subscribeRenderProgress,
    getRenderEngines: tauriMocks.getRenderEngines,
    cancelRenderJob: tauriMocks.cancelRenderJob,
    checkInstalledFonts: tauriMocks.checkInstalledFonts,
    compileOdPreviewBase64: tauriMocks.compileOdPreviewBase64,
    pickStudioCompareSourceFile: vi.fn(async () => null),
    pickWorkspaceFolder: vi.fn(async () => null),
    saveRecoveryDraft: vi.fn(async () => true),
    deleteRecoveryDraft: vi.fn(async () => true),
    listRecoveryDrafts: vi.fn(async () => []),
    sendAgentPrompt: vi.fn(async () => {}),
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocxBodyStructureReport, StudioDraftSessionInfo } from "../../../types/studioCompare";
import type {
  DotxTemplateEntry,
  DoubleNumberingReport,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
} from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { StudioModeBConfirmModal } from "../StudioModeBConfirmModal";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";
import { useStyleStudioDraft } from "../useStyleStudioDraft";

const INITIAL_STORE_STATE = useAppStore.getState();

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  fireEvent(window, new Event("resize"));
}

function makeConfirmedDn(): DoubleNumberingReport {
  return {
    hasNativeHeadingNumbering: true, severity: "confirmed", recommendedChoice: "native",
    summary: "H1 绑定原生 w:numPr 编号并与自动编号冲突",
    sampleExpectedHeading: "第一章 项目立项背景", sampleActualCombinedPreview: "第一章 第一章 项目立项背景",
    affectedRoles: [{ role: "h1", styleId: "Heading1", styleName: "标题 1", numId: "1", ilvl: 0, sampleFormat: "第1章", expectedHeading: "第一章 项目立项背景", actualCombinedPreview: "第一章 第一章 项目立项背景", severity: "confirmed" }],
  };
}

function makeSuspectedDn(): DoubleNumberingReport {
  return {
    hasNativeHeadingNumbering: true, severity: "suspected", recommendedChoice: "native",
    summary: "检测到原生标题样式可能含自动编号",
    affectedRoles: [{ role: "h1", styleId: "Heading1", styleName: "标题 1", numId: "1", ilvl: 0, severity: "suspected" }],
  };
}

function makeReport(): DocxBodyStructureReport {
  return {
    totalTopLevelChildren: 2,
    children: Array.from({ length: 2 }, (_, childIdx) => ({
      childIdx, kind: "paragraph" as const, previewText: "Text " + childIdx,
      anchorBlockId: "odp" + childIdx, sectionIndex: 1, containsToc: false, hasSectionBreak: false,
    })), existingSlotChildIndices: [],
    groups: [{ groupId: "g-1", kind: "heading_section", title: "第一章 项目立项背景", previewText: "背景说明", range: { startChildIdx: 0, endChildIdxExclusive: 2 }, childCount: 2, anchorBlockId: "odp1", headingLevel: 1, containsToc: false, hasSectionBreak: false, hasPageBreak: false }],
    cutBoundaries: [{ cutIdx: 0, allowed: true, anchorBlockId: "odp1" }, { cutIdx: 1, allowed: true }, { cutIdx: 2, allowed: true }],
    tocNotices: [], fieldsSummary: { totalCount: 0, placeholderKeys: [], docpropertyKeys: [], corePropertyKeys: [], fields: [] },
    warnings: [],
  };
}

function makeSessionInfo(overrides: Partial<StudioDraftSessionInfo> = {}): StudioDraftSessionInfo {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    fieldRevision: 0, sessionId: "sess-manual-1", sourceFilePath: "C:\\ws\\2025年度项目立项申报书.docx", sourceRenderPath: "C:\\session\\source.docx",
    sourceDocKey: "src:manual-1", draftDocKey: "od:manual-1", sourceKind: "docx", dotxNormalizedInMemory: false, convertedFromLegacy: false,
    profile, roleMap: { body: "Normal", h1: "Heading1" },
    importedDoc: { id: "imp-doc-1", title: "立项申报书", styleProfileId: profile.id, blocks: [{ type: "heading", id: "h1", level: 1, text: "项目立项背景" }, { type: "paragraph", id: "p1", runs: [{ text: "正文示例" }] }], updatedAt: "2026-01-01T00:00:00Z" },
    conversionDiagnostics: [], anchorMappings: [], warnings: [],
    doubleNumbering: makeConfirmedDn(),
    ...overrides,
  };
}

function makeSavedDotxEntry(id = "tpl-dn-1", doubleNumbering?: DoubleNumberingReport): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = id;
  profile.name = "公文双编号母版";
  profile.category = "custom";
  return {
    id, name: "公文双编号母版", description: "含双编号测试母版", category: "custom",
    shellHash: "hash-dn-1", templateRevision: "rev-dn-1", sourceKind: "external_dotx",
    profile, roleMap: { body: "Normal", h1: "Heading1" }, fonts: ["仿宋"], warnings: [],
    ...(doubleNumbering ? { doubleNumbering } : {}),
  };
}

describe("Manual Studio entry and double-numbering safety", () => {
  beforeEach(() => {
    resetModalStackForTests();
    testState.isTauri = true;
    vi.clearAllMocks();
    setViewportWidth(1440);

    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeReport());
    tauriMocks.openStudioDraftSession.mockImplementation(async req => req.templateId ? {
      sessionId: "lib-manual", draftDocKey: "lib-preview", fieldRevision: 0,
      templateId: req.templateId, templateRevision: req.expectedRevision, shellHash: req.expectedShellHash,
    } : makeSessionInfo());
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      fieldRevision: req.expectedFieldRevision, sessionId: req.sessionId, revision: req.revision, docKey: "od:manual-1", ok: true, cached: false, durationMs: 6,
      pdfPath: `C:\\ws\\draft-${req.revision}.pdf`, engine: "word", isTruthGrade: true, pages: 2, warnings: [],
    }));
    tauriMocks.auditDotxTemplateLeak.mockResolvedValue({
      fixedZoneTexts: [], embeddedImages: [], outlineHeadings: [], customProperties: [], sanitizationNotices: [],
      headerFooterLock: { locked: false, lockedParts: [], reasons: [] }, docPropsItems: [],
    });
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue({ targetKind: "session", canEdit: true, paragraphs: [], fields: [], diagnostics: [] });
    tauriMocks.pickSaveOdtplPath.mockResolvedValue("C:\\export\\out.odtpl");
    tauriMocks.exportOdtplTemplate.mockResolvedValue("C:\\export\\out.odtpl");
    tauriMocks.saveStudioTemplate.mockImplementation(async (req) => ({
      entry: { ...makeSavedDotxEntry("tpl-saved-dn", { ...makeConfirmedDn(), recommendedChoice: req.headingNumberingMode }), name: req.name, profile: { ...req.effectiveProfile, id: "tpl-saved-dn" }, roleMap: req.roleMap },
      appliedToLibrary: req.applyToLibrary, upgradedCurrentDocument: Boolean(req.upgradeCurrentDocument),
      headerFooterLocked: false, splitRoles: [], warnings: [],
    }));
    tauriMocks.updateDotxHeadingNumberingMode.mockImplementation(async (id: string, mode: string) => ({
      ...makeSavedDotxEntry(id, { ...makeConfirmedDn(), recommendedChoice: mode }),
    }));

    useAppStore.setState({ ...INITIAL_STORE_STATE, workspacePath: "C:\\ws", dotxTemplates: [], styleStudioOpen: false });
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
  });

  it("keeps the chosen base untouched through a misleading source, edits, reset and undo", () => {
    const base = BUILTIN_STYLE_PRESETS[1];
    const activeState = useAppStore.getState();
    const original = structuredClone(activeState.document);
    activeState.openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", templateId: base.id,
      sourceDocxPath: "C:\\ws\\misleading.docx",
    });
    const { result } = renderHook(() => useStyleStudioDraft());
    const opened = result.current.styleSnapshot;
    expect(result.current.baseTemplate).toEqual(base);
    expect(opened.draft.typography).toEqual(base.typography);
    expect(opened.draft.id).not.toBe(base.id);
    expect(opened.draft.name).toBe("misleading");
    expect(opened.draftRoleMap).toBeUndefined();
    expect(result.current.tab).toBe("segment");
    const source = makeSessionInfo({ sourceFilePath: result.current.sourceDocxPath });
    act(() => result.current.setExemplarSession(source));
    expect(result.current.styleSnapshot).toBe(opened);
    expect(result.current.doubleNumberingState.status).toBe("confirm_needed");
    expect(result.current.isDirtyDraft).toBe(false);

    act(() => result.current.updateSpec({ fontZh: "手动字体" }));
    const edited = result.current.styleSnapshot;
    expect(edited.draft.typography.body.fontZh).toBe("手动字体");
    expect(result.current.isDirtyDraft).toBe(true);
    const sequence = result.current.draftResetSeq;
    act(() => result.current.handleResetToTemplateDefault());
    expect(result.current.styleSnapshot).toEqual(opened);
    expect(result.current.draftResetSeq).toBe(sequence);
    expect(result.current.sourceDocxPath).toBe(source.sourceFilePath);
    expect(result.current.isDirtyDraft).toBe(false);
    act(() => result.current.restoreStyleSnapshot(edited));
    expect(result.current.styleSnapshot).toEqual(edited);
    expect(result.current.isDirtyDraft).toBe(true);
    expect(result.current.baseTemplate).toEqual(base);
    expect(useAppStore.getState().document).toEqual(original);
  });

  it("preserves saved bindings including aliases and shared owners, and only imports typography as a new base", () => {
    const saved = makeSavedDotxEntry();
    saved.roleMap = {
      body: "ExplicitBody", h1: "ExplicitHeading", tableBody: "ExplicitBody",
      roleAliases: { h2: ["SubStyleA", "LegacyH2"] },
      primaryContentOwners: { "para:ExplicitBody": "body" },
    };
    saved.skeleton = { version: 1, blocks: [{ type: "paragraph", id: "p", runs: [{ text: "示例" }] }] };
    useAppStore.setState({ dotxTemplates: [saved] });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: saved.id, initialTab: "fields",
    });
    const { result, unmount } = renderHook(() => useStyleStudioDraft());
    expect(result.current.tab).toBe("fields");
    const original = structuredClone(saved);
    act(() => result.current.setExemplarSession(makeSessionInfo()));
    expect(result.current.draftRoleMap).toEqual(saved.roleMap);
    expect(result.current.draftRoleMap).not.toBe(saved.roleMap);
    expect(result.current.draftSkeletonBlocks).toEqual(saved.skeleton.blocks);
    expect(result.current.isDirtyDraft).toBe(false);
    act(() => result.current.handleSelectProfile(BUILTIN_STYLE_PRESETS[0]));
    expect(result.current.draftRoleMap?.body).toBe("Normal");
    expect(result.current.draftRoleMap?.primaryContentOwners).toBeUndefined();
    act(() => result.current.handleSelectProfile(saved.profile));
    expect(result.current.draftRoleMap).toEqual(saved.roleMap);
    expect(saved).toEqual(original);
    unmount();

    useAppStore.getState().openTemplateStudio({ mode: "create_from_word", templateId: saved.id,
      intent: "from_exemplar", sourceDocxPath: "C:\\ws\\new.docx" });
    const fresh = renderHook(() => useStyleStudioDraft()).result;
    expect(fresh.current.draft.typography).toEqual(saved.profile.typography);
    expect(fresh.current.draftRoleMap).toBeUndefined();
    expect(fresh.current.draftSkeletonBlocks).toEqual([]);
    expect(fresh.current.matchedDraftNativeTemplate).toBeNull();
  });

  it("limits the built-in role map to the generated example and keeps it clean", () => {
    const base = BUILTIN_STYLE_PRESETS[0];
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", intent: "browse_builtin", templateId: base.id });
    const { result } = renderHook(() => useStyleStudioDraft());
    expect(result.current.draftRoleMap).toEqual({
      body: "Normal", h1: "Heading1", h2: "Heading2", h3: "Heading3", h4: "Heading4",
      title: "OneDocTitle", subtitle: "OneDocSubtitle", quote: "OneDocQuote", caption: "OneDocCaption",
    });
    expect(result.current.isDirtyDraft).toBe(false);
    act(() => {
      result.current.setEntryIntent("attach_exemplar");
      result.current.setSourceDocxPath("C:\\ws\\unrelated.docx");
    });
    expect(result.current.draftRoleMap).toBeUndefined();
    expect(result.current.isDirtyDraft).toBe(false);
  });

  it("requires explicit discard for a dirty base switch and for closing with field or range edits", () => {
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", templateId: BUILTIN_STYLE_PRESETS[0].id, sourceDocxPath: "C:\\ws\\new.docx",
    });
    const { result } = renderHook(() => useStyleStudioDraft());
    act(() => result.current.updateSpec({ fontZh: "手动字体" }));
    const before = result.current.styleSnapshot;
    const choose = () => result.current.handleChooseBase(BUILTIN_STYLE_PRESETS[1]);
    act(choose);
    expect(result.current.unsavedExitOpen).toBe(true);
    act(() => result.current.cancelDiscard());
    expect(result.current.styleSnapshot).toBe(before);
    act(choose);
    act(() => result.current.handleDiscardAndExit());
    expect(result.current.baseTemplate).toEqual(BUILTIN_STYLE_PRESETS[1]);
    expect(result.current.draft.typography).toEqual(BUILTIN_STYLE_PRESETS[1].typography);
    expect(result.current.sourceDocxPath).toBe("C:\\ws\\new.docx");
    expect(result.current.isDirtyDraft).toBe(false);
    result.current.externalDirtyRef.current = true;
    act(() => result.current.requestReturnToWorkspace());
    expect(result.current.unsavedExitOpen).toBe(true);
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    act(() => result.current.handleDiscardAndExit());
    expect(useAppStore.getState().styleStudioOpen).toBe(false);
  });

  it("rejects late import results after changing draft or resetting", async () => {
    let complete!: (entry: DotxTemplateEntry) => void;
    const pending = new Promise<DotxTemplateEntry>((resolve) => { complete = resolve; });
    useAppStore.setState({ importDotxTemplateDialog: () => pending });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    const { result } = renderHook(() => useStyleStudioDraft());
    let importing!: Promise<void>;
    act(() => { importing = result.current.handleImportDotx(); });
    act(() => result.current.handleResetToTemplateDefault());
    const reset = result.current.styleSnapshot;
    await act(async () => {
      complete(makeSavedDotxEntry());
      await importing;
    });
    expect(result.current.styleSnapshot).toBe(reset);
    expect(result.current.importingDotx).toBe(false);
    expect(result.current.unsavedExitOpen).toBe(false);
  });

  it("prompts for edits made during an import and retains the imported explicit bindings", async () => {
    const entry = makeSavedDotxEntry("tpl-imported");
    entry.skeleton = { version: 1, blocks: [{ type: "heading", id: "h", level: 1, text: "标题" }] };
    let complete!: (value: DotxTemplateEntry) => void;
    const pending = new Promise<DotxTemplateEntry>((resolve) => { complete = resolve; });
    useAppStore.setState({ importDotxTemplateDialog: () => pending });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    const { result } = renderHook(() => useStyleStudioDraft());
    let importing!: Promise<void>;
    act(() => { importing = result.current.handleImportDotx(); });
    act(() => result.current.updateSpec({ fontZh: "手动字体" }));
    await act(async () => {
      complete(entry);
      await importing;
    });
    expect(result.current.unsavedExitOpen).toBe(true);
    expect(result.current.draft.typography.body.fontZh).toBe("手动字体");
    act(() => result.current.handleDiscardAndExit());
    expect(result.current.draft).toEqual(entry.profile);
    expect(result.current.draftRoleMap).toEqual(entry.roleMap);
    expect(result.current.draftSkeletonBlocks).toEqual(entry.skeleton.blocks);
    expect(result.current.isDirtyDraft).toBe(false);
  });

  it("defers native window close until discard and unregisters before reissuing it", async () => {
    let request!: () => void;
    const release = vi.fn();
    const intercept = vi.spyOn(runtime, "interceptAppWindowClose").mockImplementation(async fn => {
      request = fn;
      return release;
    });
    const close = vi.spyOn(runtime, "closeAppWindow").mockResolvedValue();
    try {
      useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc" });
      render(<TemplateStudioOverlay />);
      expect(intercept).not.toHaveBeenCalled();
      const font = screen.getByLabelText("中文字体") as HTMLInputElement;
      fireEvent.change(font, { target: { value: "保留我的编辑" } });
      act(() => request());
      fireEvent.keyDown(window, { key: "Escape" });
      expect(font.value).toBe("保留我的编辑");
      expect(close).not.toHaveBeenCalled();
      act(() => request());
      fireEvent.click(screen.getByRole("button", { name: "放弃修改并关闭窗口" }));
      await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
      expect(release).toHaveBeenCalledTimes(1);
      expect(release.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
    } finally {
      intercept.mockRestore();
      close.mockRestore();
    }
  });

  it("focuses cancel in both reset and discard dialogs and restores keyboard focus on Escape", () => {
    setViewportWidth(1100);
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc" });
    render(<TemplateStudioOverlay />);
    const font = screen.getByLabelText("中文字体") as HTMLInputElement;
    fireEvent.change(font, { target: { value: "保留我的编辑" } });
    const reset = screen.getByRole("button", { name: "恢复模板默认" });
    const exit = screen.getByTestId("studio-return-btn");
    for (const [trigger, label] of [[reset, "取消"], [exit, "继续编辑"]] as const) {
      trigger.focus();
      fireEvent.click(trigger);
      expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getByRole("button", { name: label }));
      fireEvent.keyDown(window, { key: "Escape" });
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(screen.getByTestId("template-studio-inspector")).toBeTruthy();
      expect(font.value).toBe("保留我的编辑");
      expect(useAppStore.getState().styleStudioOpen).toBe(true);
    }
  });

  it("keeps the global controls unclipped on active document entry", () => {
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc" });
    render(<TemplateStudioOverlay />);
    const typography = screen.getByTestId("studio-global-group-typography");
    expect(typography.className).toContain("overflow-visible");
    expect(typography.className).not.toContain("overflow-hidden");
  });

  it("enforces confirmed double-numbering delivery gate across Save, Apply, and Export without blocking suspected or re-prompting", async () => {
    const suspectedEntry = makeSavedDotxEntry("tpl-suspected", makeSuspectedDn());
    useAppStore.setState({ dotxTemplates: [suspectedEntry] });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({ mode: "edit_library", intent: "edit_saved_template", templateId: suspectedEntry.id });
    });
    const firstRender = render(<TemplateStudioOverlay />);
    await waitFor(() => expect((screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.queryByTestId("dotx-double-numbering-dialog")).toBeNull();
    expect(screen.getByTestId("studio-mode-b-confirm-modal")).toBeTruthy();
    firstRender.unmount();
    const confirmedEntry = makeSavedDotxEntry("tpl-confirmed", makeConfirmedDn());
    useAppStore.setState({ dotxTemplates: [confirmedEntry], activeNativeTemplate: confirmedEntry, resolvedDoubleNumberingKeys: {} });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({ mode: "edit_library", intent: "edit_saved_template", templateId: confirmedEntry.id });
    });
    const secondRender = render(<TemplateStudioOverlay />);
    await waitFor(() => expect((screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    const gateDialog = screen.getByTestId("dotx-double-numbering-dialog");
    expect(gateDialog.textContent).not.toContain("·");
    expect(within(gateDialog).getByTestId("double-numbering-choose-native-btn")).toBeTruthy();
    expect(within(gateDialog).getByTestId("double-numbering-choose-suppress-btn")).toBeTruthy();
    expect(gateDialog.textContent).not.toContain("认领");
    expect(screen.queryByTestId("studio-mode-b-confirm-modal")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("dotx-double-numbering-dialog")).toBeNull();
    expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();

    // Export blocked -> choose 用 OneDoc 编号 -> immediately resumes export without re-prompting
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-export-odtpl"));
    const exportGate = screen.getByTestId("dotx-double-numbering-dialog");
    await act(async () => {
      fireEvent.click(within(exportGate).getByTestId("double-numbering-choose-suppress-btn"));
    });
    await waitFor(() => {
      expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();
      expect(tauriMocks.auditDotxTemplateLeak).toHaveBeenCalledWith(expect.objectContaining({ headingNumberingMode: "suppress" }));
      expect(tauriMocks.exportOdtplTemplate).toHaveBeenCalledWith(expect.objectContaining({ headingNumberingMode: "suppress" }));
      expect(tauriMocks.exportOdtplTemplate).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.queryByTestId("dotx-double-numbering-dialog")).toBeNull();
    expect(screen.getByTestId("studio-mode-b-confirm-modal")).toBeTruthy();
    secondRender.unmount();

    // Apply to Document blocked -> choose 用模板编号 -> resumes apply
    const applyConfirmed = makeSavedDotxEntry("tpl-apply-dn", makeConfirmedDn());
    const applyDocSpy = vi.fn(() => true);
    useAppStore.setState({
      activeFileKind: "od", activeFileName: "report.od", activeFilePath: "C:\\ws\\report.od",
      activeStyleId: applyConfirmed.id, templateSnapshot: cloneStyleProfile(applyConfirmed.profile),
      effectiveStyle: cloneStyleProfile(applyConfirmed.profile), dotxTemplates: [applyConfirmed],
      activeNativeTemplate: applyConfirmed, resolvedDoubleNumberingKeys: {}, applyStyleToCurrentDoc: applyDocSpy,
    });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", intent: "tune_active_doc", templateId: applyConfirmed.id });
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-apply-doc-btn"));
    expect(applyDocSpy).not.toHaveBeenCalled();
    const applyGate = screen.getByTestId("dotx-double-numbering-dialog");
    await act(async () => {
      fireEvent.click(within(applyGate).getByTestId("double-numbering-choose-native-btn"));
    });
    await waitFor(() => {
      expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();
      expect(applyDocSpy).toHaveBeenCalledWith(expect.any(Object), "native");
      expect(applyDocSpy).toHaveBeenCalledTimes(1);
    });
  });

  it("compares a paragraph, run and shared story without touching the draft or B", async () => {
    const report = makeReport();
    report.headerFooterScopes = (["header", "footer"] as const).map(zone => ({
      sectionIndex: 1, zone, part: "word/" + zone + "1.xml", headerFooterKind: "default",
      scopeLabel: "第 1 节 常规页", linkToPrevious: false, syncSectionIndices: [1, 2], locked: true,
    }));
    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(report);
    setViewportWidth(1600);
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: makeSessionInfo().sourceFilePath,
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    fireEvent.click(await screen.findByTestId("studio-tree-child-0"));
    fireEvent.click(await screen.findByTestId("studio-show-source-format"));
    expect(document.activeElement?.contains(screen.getByTestId("studio-source-format"))).toBe(true);
    const selector = await screen.findByTestId("studio-source-format-role");
    fireEvent.change(selector, { target: { value: "title" } });
    await screen.findByTestId("studio-source-format-sizePt");
    fireEvent.change(screen.getByTestId("studio-source-format-run"), { target: { value: "0" } });
    await waitFor(() => expect(inspectStudioSourceFormat).toHaveBeenCalledWith(expect.objectContaining({
      paragraphIndex: 0, runIndex: 0,
    })));
    expect(inspectStudioSourceFormat).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: "sess-manual-1", target: { kind: "body", childIdx: 0 },
    }));
    fireEvent.click(screen.getByTestId("studio-tree-child-1"));
    await waitFor(() => expect(inspectStudioSourceFormat).toHaveBeenLastCalledWith(expect.objectContaining({
      target: { kind: "body", childIdx: 1 },
    })));
    fireEvent.click(screen.getByTestId("studio-rail-hf-sec-1"));
    const stories = await screen.findByTestId("studio-source-story");
    expect(stories.querySelectorAll("option").length).toBe(3);
    fireEvent.change(stories, { target: { value: "footer/default" } });
    await waitFor(() => expect(inspectStudioSourceFormat).toHaveBeenLastCalledWith(expect.objectContaining({
      target: { kind: "headerFooter", sectionIndex: 1, zone: "footer", variant: "default" },
    })));
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    expect((screen.getByLabelText("撤销") as HTMLButtonElement).disabled).toBe(true);
    expect(tauriMocks.saveStudioTemplate).not.toHaveBeenCalled();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
  });

  it("keeps a saved shell and its mappings when an unassigned reference is attached", async () => {
    const saved = makeSavedDotxEntry();
    saved.roleMap = { body: "ExplicitBody", h1: "ExplicitHeading", roleAliases: { h1: ["Legacy"] } };
    useAppStore.setState({ dotxTemplates: [saved] });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "attach_exemplar", templateId: saved.id,
      sourceDocxPath: makeSessionInfo().sourceFilePath,
    });
    render(<TemplateStudioOverlay />);
    await screen.findByTestId("studio-range-picker");
    await waitFor(() => expect(tauriMocks.openStudioDraftSession).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("studio-tab-fields"));
    expect(screen.getByTestId("studio-fixed-zone-fields-panel")).toBeTruthy();
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.queryByTestId("dotx-double-numbering-dialog")).toBeNull();
    const modal = await screen.findByTestId("studio-mode-b-confirm-modal");
    fireEvent.click(within(modal).getByRole("button", { name: "仅保存模板" }));
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1));
    const request = tauriMocks.saveStudioTemplate.mock.calls[0][0];
    expect(request).toMatchObject({
      sourceNativeTemplateId: saved.id,
      sourceNativeShellHash: saved.shellHash,
      expectedRevision: saved.templateRevision,
      roleMap: saved.roleMap,
      effectiveProfile: saved.profile,
    });
    expect(request).toMatchObject({ sessionId: "lib-manual", expectedFieldRevision: 0 });
    for (const key of ["sourceFilePath", "zoneSelection", "baseProfile"]) {
      expect(request).not.toHaveProperty(key);
    }
  });

  it("applies numbering only to the document even if its initial native reference is shared with the library", () => {
    const entry = makeSavedDotxEntry("tpl-isolation", makeConfirmedDn());
    useAppStore.setState({ activeFileKind: "od", templateSnapshot: entry.profile, activeNativeTemplate: entry, dotxTemplates: [entry] });
    expect(useAppStore.getState().applyStyleToCurrentDoc(entry.profile, "suppress")).toBe(true);
    expect(useAppStore.getState().activeNativeTemplate?.doubleNumbering?.recommendedChoice).toBe("suppress");
    expect(useAppStore.getState().dotxTemplates[0].doubleNumbering?.recommendedChoice).toBe("native");
  });

  it("rechecks native numbering when a formerly disabled level becomes active in the draft", async () => {
    const saved = makeSavedDotxEntry("tpl-native", makeSuspectedDn());
    useAppStore.setState({
      dotxTemplates: [saved],
      resolvedDoubleNumberingKeys: { [saved.id + ":" + saved.shellHash]: "native" },
    });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: saved.id,
    });
    const { result } = renderHook(() => useStyleStudioDraft());
    expect(result.current.draft.numbering.enabled).toBe(false);
    expect(result.current.doubleNumberingState.status).toBe("resolved");
    act(() => result.current.handleSelectNumberingScheme("gov"));
    expect(result.current.doubleNumberingState.status).toBe("confirm_needed");
    act(() => result.current.requestSubmitAction("save_template"));
    expect(result.current.pendingDeliveryGate?.kind).toBe("save_template");
    await act(async () => result.current.resolvePendingDeliveryGate("suppress"));
    expect(result.current.doubleNumberingState.status).toBe("resolved");
    expect(result.current.effectiveHeadingNumberingMode).toBe("suppress");
    expect(result.current.saveDialog).toBe("save");
  });

  it("stages a saved-template decision until commit and leaves the library unchanged on cancel", async () => {
    const saved = makeSavedDotxEntry("tpl-dn-failure", makeConfirmedDn());
    useAppStore.setState({ dotxTemplates: [saved], resolvedDoubleNumberingKeys: {} });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library", intent: "edit_saved_template", templateId: saved.id,
    });
    const { result } = renderHook(() => useStyleStudioDraft());
    act(() => result.current.requestSubmitAction("save_template"));
    await act(async () => result.current.resolvePendingDeliveryGate("suppress"));
    expect(result.current.saveDialog).toBe("save");
    act(() => result.current.setSaveDialog(undefined));
    expect(result.current.effectiveHeadingNumberingMode).toBe("suppress");
    expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();
    expect(tauriMocks.saveStudioTemplate).not.toHaveBeenCalled();
    expect(useAppStore.getState().dotxTemplates[0].doubleNumbering?.recommendedChoice).toBe("native");
    expect(useAppStore.getState().resolvedDoubleNumberingKeys).toEqual({});
  });

  it("gates an explicit range save and remembers that choice for exporting the saved shell", async () => {
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word", intent: "from_exemplar", sourceDocxPath: "C:\\ws\\2025年度项目立项申报书.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    const start = await screen.findByLabelText("正文插槽起点边界");
    expect((screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(start, { target: { value: "0" } });
    expect((screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "2" } });
    await waitFor(() => expect((screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement).disabled).toBe(false));

    // Save from exemplar triggers confirmed double-numbering delivery gate -> resolve once -> Save
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    const saveGate = screen.getByTestId("dotx-double-numbering-dialog");
    await act(async () => {
      fireEvent.click(within(saveGate).getByTestId("double-numbering-choose-suppress-btn"));
    });
    const modeBModal = await screen.findByTestId("studio-mode-b-confirm-modal");
    await act(async () => {
      fireEvent.click(within(modeBModal).getByRole("button", { name: "仅保存模板" }));
    });
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1));
    const savedReq = tauriMocks.saveStudioTemplate.mock.calls[0][0];
    expect(savedReq.headingNumberingMode).toBe("suppress");
    expect(savedReq.baseProfile).toEqual(useAppStore.getState().templateSnapshot);
    expect(savedReq).not.toHaveProperty('sourceFilePath');
    expect(savedReq.expectedFieldRevision).toBe(0);
    expect(savedReq.sessionId).toBe(makeSessionInfo().sessionId);
    expect(savedReq.roleMap).toBeUndefined();
    expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();
    expect(screen.queryByTestId("studio-dirty-badge")).toBeNull();

    // Exporting .odtpl right after Save must NOT re-prompt DotxDoubleNumberingDialog
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-more-export-odtpl"));
    });
    await waitFor(() => expect(tauriMocks.exportOdtplTemplate).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("dotx-double-numbering-dialog")).toBeNull();
  });

  it("isolates unrelated library exports from the active draft numbering decision", async () => {
    // Cross-template isolation: exporting an unrelated library entry MUST NOT resolve active draft's conflict
    const activeConfirmed = makeSavedDotxEntry("tpl-active-dn", makeConfirmedDn());
    const otherConfirmed = makeSavedDotxEntry("tpl-other-dn", makeConfirmedDn());
    otherConfirmed.shellHash = "hash-other-dn";
    useAppStore.setState({
      dotxTemplates: [activeConfirmed, otherConfirmed],
      activeNativeTemplate: activeConfirmed,
      resolvedDoubleNumberingKeys: { [otherConfirmed.id + ":" + otherConfirmed.shellHash]: "suppress" },
    });
    await act(async () => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library", intent: "edit_saved_template", templateId: activeConfirmed.id,
      });
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-library-manager"));
    const libModal = screen.getByTestId("template-library-manager-modal");
    fireEvent.click(within(libModal).getByTestId("studio-library-export-tpl-other-dn"));
    const otherGate = screen.getByTestId("dotx-double-numbering-dialog");
    await act(async () => {
      fireEvent.click(within(otherGate).getByTestId("double-numbering-choose-native-btn"));
    });
    await waitFor(() => {
      expect(tauriMocks.updateDotxHeadingNumberingMode).not.toHaveBeenCalled();
      expect(tauriMocks.exportOdtplTemplate).toHaveBeenCalledWith(expect.objectContaining({ templateId: "tpl-other-dn", headingNumberingMode: "native" }));
      expect(tauriMocks.exportOdtplTemplate).toHaveBeenCalledTimes(1);
    });
    fireEvent.click(within(libModal).getByRole("button", { name: "关闭模板库管理" }));

    // Active unresolved draft must still enforce its own delivery gate on Save!
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.getByTestId("dotx-double-numbering-dialog")).toBeTruthy();
    expect(screen.queryByTestId("studio-mode-b-confirm-modal")).toBeNull();
  });

  it("defaults StudioModeBConfirmModal strategy to split_derived when primaryContentOwners indicates explicit shared bindings and reject otherwise", async () => {
    const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const onCommitSave = vi.fn<
      (
        request: StudioTemplateSaveRequest,
        postSaveAction?: "save_only" | "save_and_create_od"
      ) => Promise<
        | { result: StudioTemplateSaveResult; error?: undefined }
        | { result: null; error: string }
      >
    >(async () => ({
      result: {
        entry: makeSavedDotxEntry("tpl-split-check"),
        appliedToLibrary: true,
        upgradedCurrentDocument: false,
        headerFooterLocked: false,
        splitRoles: [],
        warnings: [],
      },
    }));
    const { rerender } = render(
      <StudioModeBConfirmModal
        open
        initialName="共享样式自动派生模板"
        description=""
        category="custom"
        effectiveProfile={profile}
        roleMap={{
          body: "Normal",
          tableBody: "Normal",
          primaryContentOwners: { "para:Normal": "body" },
        }}
        skeletonBlocks={[]}
        snippets={[]}
        hasStructuralChanges={false}
        isBuiltinSource={false}
        isNewDraft
        canUpgradeCurrentDoc={false}
        savePostAction="save_and_create_od"
        defaultApplyToLibrary
        defaultUpgradeCurrentDoc={false}
        onCommitSave={onCommitSave}
        onRefreshLibrary={async () => {}}
        onSaveSuccess={() => {}}
        onClose={() => {}}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "仅保存模板" }));
    });
    expect(onCommitSave).toHaveBeenCalledTimes(1);
    expect(onCommitSave.mock.calls[0]?.[0].sharedStyleConflictStrategy).toBe("split_derived");

    onCommitSave.mockClear();
    rerender(
      <StudioModeBConfirmModal
        open
        initialName="无一对多默认模板"
        description=""
        category="custom"
        effectiveProfile={profile}
        roleMap={{ h1: "Heading1", body: "Normal" }}
        skeletonBlocks={[]}
        snippets={[]}
        hasStructuralChanges={false}
        isBuiltinSource={false}
        isNewDraft
        canUpgradeCurrentDoc={false}
        savePostAction="save_only"
        defaultApplyToLibrary
        defaultUpgradeCurrentDoc={false}
        onCommitSave={onCommitSave}
        onRefreshLibrary={async () => {}}
        onSaveSuccess={() => {}}
        onClose={() => {}}
      />
    );

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认保存" }));
    });
    expect(onCommitSave).toHaveBeenCalledTimes(1);
    expect(onCommitSave.mock.calls[0]?.[0].sharedStyleConflictStrategy).toBe("reject");
  });
});
