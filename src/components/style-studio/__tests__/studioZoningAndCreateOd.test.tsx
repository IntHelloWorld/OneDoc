// @vitest-environment happy-dom
import { studioChildren, studioLayout } from "./helpers/studioChildren";
import { forwardRef, useImperativeHandle, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const testState = vi.hoisted(() => ({
  isTauri: true,
  scrollToBlockCalls: [] as Array<{ resetKey: string; blockId: string }>,
  layoutMapByKey: new Map<string, unknown>(),
  sendAgentPromptCalled: 0,
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onLayoutMapChange?: (m: unknown) => void;
        onActiveScrollContainerChange?: (el: HTMLDivElement | null) => void;
      },
      ref: React.ForwardedRef<{
        getScrollContainer: () => HTMLDivElement | null;
        scrollToBlock: (blockId: string) => boolean;
        scrollToPage: () => boolean;
        scrollToPageRatio: () => boolean;
        getViewportPagePosition: () => { page: number; yRatio: number } | null;
        measureAnchors: () => { anchors: []; maxScrollY: number };
      }>
    ) {
      const containerRef = useRef<HTMLDivElement | null>(null);
      const resetKey = props.resetKey ?? "default";
      React.useEffect(() => {
        if (!props.pdfPath) return;
        const lm = testState.layoutMapByKey.get(resetKey);
        if (lm && props.onLayoutMapChange) props.onLayoutMapChange(lm);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.pdfPath, resetKey]);
      React.useEffect(() => {
        props.onActiveScrollContainerChange?.(containerRef.current);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      useImperativeHandle(ref, () => ({
        getScrollContainer: () => containerRef.current,
        scrollToBlock: (blockId: string) => {
          testState.scrollToBlockCalls.push({ resetKey, blockId });
          return true;
        },
        scrollToPage: () => true,
        scrollToPageRatio: () => true,
        getViewportPagePosition: () => ({ page: 1, yRatio: 0.2 }),
        measureAnchors: () => ({ anchors: [], maxScrollY: 0 }),
      }));
      return <div ref={containerRef} data-testid={`mock-pdf-${resetKey}`} data-pdf-path={props.pdfPath ?? ""} />;
    }),
  };
});

const tauriMocks = vi.hoisted(() => ({
  inspectDocxBodyStructure: vi.fn(),
  inspectFixedZoneTextView: vi.fn(),
  alignAttachedExemplar: vi.fn(),
  openStudioDraftSession: vi.fn(),
  renderStudioDraftPdf: vi.fn(),
  closeStudioDraftSession: vi.fn(async () => true),
  auditDotxTemplateLeak: vi.fn(),
  saveStudioTemplate: vi.fn(),
  writeOdFile: vi.fn(),
  scanWorkspace: vi.fn(async () => []),
  watchWorkspace: vi.fn(async () => 1),
  unwatchWorkspace: vi.fn(async () => true),
  getWatchStatus: vi.fn(async () => ({ watchId: 1, active: true, degraded: false })),
  pickWorkspaceFolder: vi.fn(),
  pickStudioCompareSourceFile: vi.fn(async () => null as string | null),
  saveRecoveryDraft: vi.fn(async () => true),
  deleteRecoveryDraft: vi.fn(async () => true),
  listRecoveryDrafts: vi.fn(async () => []),
  checkInstalledFonts: vi.fn(async () => []),
  compileOdPreviewBase64: vi.fn(async () => ({ pdfBase64: "", warnings: [] })),
  renderDocxPdf: vi.fn(async () => ({ ok: true, pdfPath: "/tmp/truth.pdf", engine: "word", cached: true, durationMs: 5, pages: 1, isTruthGrade: true, warnings: [] })),
  subscribeRenderProgress: vi.fn(async () => () => {}),
  getRenderEngines: vi.fn(async () => ({
    available: true,
    engines: [{ kind: "word" as const, displayName: "Microsoft Word", version: "16.0", isTruthGrade: true, isDefaultDocxHost: true }],
    truthPreviewSupported: true,
    circuitBroken: false,
  })),
  cancelRenderJob: vi.fn(async () => ({ docKey: "od:studio-draft", cancelledQueued: false, cancelledActive: false })),
}));

vi.mock("../../../lib/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri")>();
  return {
    ...actual,
    isTauriRuntime: () => testState.isTauri,
    inspectDocxBodyStructure: tauriMocks.inspectDocxBodyStructure,
    inspectFixedZoneTextView: tauriMocks.inspectFixedZoneTextView,
    inspectStudioSourceFormat: vi.fn((await import("./helpers/studioChildren")).inspectSourceFixture),
    alignAttachedExemplar: tauriMocks.alignAttachedExemplar,
    openStudioDraftSession: tauriMocks.openStudioDraftSession,
    renderStudioDraftPdf: tauriMocks.renderStudioDraftPdf,
    closeStudioDraftSession: tauriMocks.closeStudioDraftSession,
    auditDotxTemplateLeak: tauriMocks.auditDotxTemplateLeak,
    saveStudioTemplate: tauriMocks.saveStudioTemplate,
    writeOdFile: tauriMocks.writeOdFile,
    scanWorkspace: tauriMocks.scanWorkspace,
    watchWorkspace: tauriMocks.watchWorkspace,
    unwatchWorkspace: tauriMocks.unwatchWorkspace,
    getWatchStatus: tauriMocks.getWatchStatus,
    pickWorkspaceFolder: tauriMocks.pickWorkspaceFolder,
    pickStudioCompareSourceFile: tauriMocks.pickStudioCompareSourceFile,
    saveRecoveryDraft: tauriMocks.saveRecoveryDraft,
    deleteRecoveryDraft: tauriMocks.deleteRecoveryDraft,
    listRecoveryDrafts: tauriMocks.listRecoveryDrafts,
    checkInstalledFonts: tauriMocks.checkInstalledFonts,
    compileOdPreviewBase64: tauriMocks.compileOdPreviewBase64,
    renderDocxPdf: tauriMocks.renderDocxPdf,
    subscribeRenderProgress: tauriMocks.subscribeRenderProgress,
    getRenderEngines: tauriMocks.getRenderEngines,
    cancelRenderJob: tauriMocks.cancelRenderJob,
    sendAgentPrompt: vi.fn(async () => {
      testState.sendAgentPromptCalled += 1;
    }),
  };
});

import {
  makeAuditReport, makeOdSaveResult, makeSavedEntry, makeSessionInfo, makeStructureReport,
} from "./helpers/studioZoningFixtures";
import { useAppStore } from "../../../store/useAppStore";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { UnsavedChangesModal } from "../../UnsavedChangesModal";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";

const INITIAL_STORE_STATE = useAppStore.getState();

describe("Studio manual zoning, TOC, anchor jumps and save-to-new-.od flow", () => {
  beforeEach(() => {
    resetModalStackForTests();
    testState.isTauri = true;
    testState.scrollToBlockCalls = [];
    testState.layoutMapByKey.clear();
    testState.sendAgentPromptCalled = 0;
    vi.clearAllMocks();

    testState.layoutMapByKey.set("src:studio-1", studioLayout([["odp2", 1, 0.25], ["odp3", 1, 0.6]]));
    testState.layoutMapByKey.set("od:studio-draft-1", studioLayout([["h1", 1, 0.55]]));

    tauriMocks.inspectDocxBodyStructure.mockResolvedValue(makeStructureReport());
    tauriMocks.inspectFixedZoneTextView.mockImplementation(async req => ({
      targetKind: "studio_session", sessionId: req.sessionId, fieldRevision: req.expectedFieldRevision,
      fields: [], diagnostics: [], paragraphs: [], canEdit: true,
    }));
    tauriMocks.openStudioDraftSession.mockImplementation(async req => req.templateId ? {
      sessionId: "saved-zoning", draftDocKey: "lib-preview", fieldRevision: 0,
      templateId: req.templateId, templateRevision: req.expectedRevision, shellHash: req.expectedShellHash,
    } : { ...makeSessionInfo(), sourceFilePath: req.sourceFilePath });
    tauriMocks.renderStudioDraftPdf.mockImplementation(async (req) => ({
      fieldRevision: req.expectedFieldRevision, sessionId: req.sessionId, revision: req.revision, docKey: "od:studio-draft-1",
      ok: true, cached: false, durationMs: 9,
      pdfPath: `C:\\ws\\draft-rev-${req.revision}.pdf`, engine: "word", isTruthGrade: true, pages: 2, warnings: [],
      slotMeta: req.zoneSelection?.mode === "styleOnly"
        ? { kind: "styleOnly", hasPrefix: false, hasSuffix: false, slotSectionIndex: 0 }
        : { kind: "userSelectedRange", hasPrefix: true, hasSuffix: false, slotSectionIndex: 0 },
    }));
    tauriMocks.auditDotxTemplateLeak.mockResolvedValue(makeAuditReport());
    tauriMocks.saveStudioTemplate.mockImplementation(async (req) => ({
      entry: makeSavedEntry("tpl-zoning-1", req.name || "政务标准模板"),
      appliedToLibrary: req.applyToLibrary, upgradedCurrentDocument: Boolean(req.upgradeCurrentDocument),
      headerFooterLocked: true, splitRoles: [], warnings: [],
    }));
    tauriMocks.writeOdFile.mockImplementation(async (path, doc, tpl) => makeOdSaveResult(path, doc, tpl));
    tauriMocks.pickWorkspaceFolder.mockResolvedValue(null);

    useAppStore.setState({
      ...INITIAL_STORE_STATE,
      workspacePath: "C:\\ws", dotxTemplates: [], isDirty: false, odCorruptError: null,
      agentPanelOpen: false, pendingCreateFromTemplate: null, styleStudioOpen: false, toast: null,
    });
  });

  afterEach(() => {
    window.innerWidth = 1024;
    cleanup();
    resetModalStackForTests();
    useAppStore.setState(INITIAL_STORE_STATE);
  });

  async function assignBody(retainsSavedShell = false) {
    fireEvent.click(screen.getByTestId("studio-tab-segment"));
    const start = await screen.findByLabelText("正文插槽起点边界");
    expect((start as HTMLSelectElement).value).toBe("");
    const save = screen.getByTestId("studio-primary-save-btn") as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    if (!retainsSavedShell) expect(screen.getByText("保留全文")).toBeTruthy();
    fireEvent.change(start, { target: { value: "2" } });
    expect(save.disabled).toBe(!retainsSavedShell);
    if (!retainsSavedShell) expect(save.title).toContain("完成或取消正文范围");
    fireEvent.change(screen.getByLabelText("正文插槽终点边界"), { target: { value: "5" } });
    await waitFor(() => expect(save.disabled).toBe(false));
  }

  async function triggerTopBarSaveAndPassAudit(buttonLabel: string) {
    fireEvent.click(screen.getByRole("button", { name: buttonLabel }));
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();
    return await screen.findByRole("dialog", { name: "确认保存范围与目标" });
  }

  it("loads document structure, keeps preview manual across StyleOnly changes, enforces boundaries, expands StaleToc, jumps only A via an exact anchor, and forwards zoneSelection to audit", async () => {
    window.innerWidth = 1366;
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\source.docx",
    });

    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();

    expect(screen.getByTestId("studio-track-collapsed-bar")).toBeTruthy();
    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    const rail = await screen.findByTestId("studio-vertical-track-rail");
    await screen.findByTestId("studio-range-picker");
    expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalledExactlyOnceWith(makeSessionInfo().sourceRenderPath);
    expect(tauriMocks.renderDocxPdf).toHaveBeenCalledWith(expect.objectContaining({ docxPath: makeSessionInfo().sourceRenderPath }));
    expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledTimes(1);
    expect(tauriMocks.openStudioDraftSession.mock.calls[0][0].zoneSelection).toBeUndefined();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
    expect((screen.getByTestId("studio-refresh-preview") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("studio-preview-specimen") as HTMLButtonElement).disabled).toBe(true);
    await assignBody();
    expect(tauriMocks.renderStudioDraftPdf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    await screen.findByTestId("mock-pdf-src:studio-1");
    await screen.findByTestId("mock-pdf-od:studio-draft-1");

    const request = tauriMocks.renderStudioDraftPdf.mock.calls[0][0];
    expect(request.doc.blocks).toEqual([{ type: "paragraph", id: "studio-compact-body-slot", runs: [{ text: "" }] }]);
    expect(request.engine).toBe("word");
    expect(request).not.toHaveProperty("previewScope");
    expect(tauriMocks.renderStudioDraftPdf).toHaveBeenCalledTimes(1);

    // Fields summary + disabled boundaries notice
    expect(
      within(rail).getByTestId("studio-zone-fields-summary").textContent
    ).toContain("client");
    expect(
      within(rail).getByTestId("studio-zone-fields-summary").textContent
    ).toContain("dept");
    expect(
      within(rail).getByTestId("studio-disabled-boundaries-summary").textContent
    ).toContain("Inside table");

    // E03 LayoutMap anchor jump on StaleToc and clip click
    fireEvent.click(within(rail).getByRole("button", { name: "定位原文目录" }));
    fireEvent.click(
      within(within(rail).getByTestId("studio-track-clip-g-body")).getByTitle(
        /点击定位片段/
      )
    );
    expect(testState.scrollToBlockCalls).toEqual([
      { resetKey: "src:studio-1", blockId: "odp2" },
      { resetKey: "src:studio-1", blockId: "odp3" },
    ]);

    // An explicit TOC exclusion jumps left only and shows the notice outside B.
    const toc = within(rail).getByTestId("studio-track-clip-g-toc");
    fireEvent.click(within(toc).getByTitle(/点击定位片段/));
    fireEvent.change(within(toc).getByTestId("studio-clip-zone-select-g-toc"), { target: { value: "excluded" } });
    testState.scrollToBlockCalls.length = 0;
    fireEvent.click(
      within(within(rail).getByTestId("studio-track-clip-g-toc")).getByTitle(
        /点击定位片段/
      )
    );
    expect(testState.scrollToBlockCalls).toEqual([
      { resetKey: "src:studio-1", blockId: "odp2" },
    ]);
    const tocExcludedNotice = screen.getByTestId("studio-b-excluded-segment-notice");
    expect(tocExcludedNotice.textContent).toBe("「目录（原第 1 页）」已剔除，不会进入模板");
    expect(
      within(screen.getByTestId("studio-b-pdf-container")).queryByTestId(
        "studio-b-excluded-segment-notice"
      )
    ).toBeNull();

    // Disallowed cut boundary keeps previous range and shows reason
    const startSelect = screen.getByLabelText("正文插槽起点边界");
    fireEvent.change(startSelect, { target: { value: "4" } });
    const notice = await within(rail).findByTestId("studio-boundary-notice");
    expect(notice.textContent).toContain("Inside table");

    // StaleToc one-click inclusion expands selectedRange -> [1, 5) and refreshes right PDF without reopening session
    const renderCallsBeforeToc = tauriMocks.renderStudioDraftPdf.mock.calls.length;
    fireEvent.click(within(rail).getByTestId("studio-include-toc-btn"));
    expect(screen.getByTestId("studio-track-clip-g-toc").getAttribute("data-zone-state")).toBe("excluded");
    fireEvent.click(screen.getByTestId("studio-clip-restore-g-toc"));
    fireEvent.click(within(rail).getByTestId("studio-include-toc-btn"));
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    expect(
      await within(rail).findByTestId("studio-toc-included-badge")
    ).toBeTruthy();

    await waitFor(() => {
      expect(tauriMocks.renderStudioDraftPdf.mock.calls.length).toBeGreaterThan(
        renderCallsBeforeToc
      );
    });
    const lastTocCall =
      tauriMocks.renderStudioDraftPdf.mock.calls.at(-1)?.[0];
    expect(lastTocCall?.zoneSelection).toEqual({
      mode: "userTopLevelRange",
      startChildIdx: 1,
      endChildIdxExclusive: 5,
    });
    expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledTimes(1);

    // A manual style-only refresh reuses the session and left PDF.
    const leftPdfBefore = screen
      .getByTestId("mock-pdf-src:studio-1")
      .getAttribute("data-pdf-path");
    const renderCallsBeforeStyleOnly =
      tauriMocks.renderStudioDraftPdf.mock.calls.length;

    fireEvent.click(within(rail).getByTestId("studio-style-only-toggle"));
    fireEvent.click(screen.getByTestId("studio-refresh-preview"));
    await waitFor(() => {
      expect(tauriMocks.renderStudioDraftPdf.mock.calls.length).toBeGreaterThan(
        renderCallsBeforeStyleOnly
      );
    });
    expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledTimes(1);
    expect(
      tauriMocks.renderStudioDraftPdf.mock.calls.at(-1)?.[0]?.zoneSelection
    ).toEqual({ mode: "styleOnly" });
    expect(
      screen
        .getByTestId("mock-pdf-src:studio-1")
        .getAttribute("data-pdf-path")
    ).toBe(leftPdfBefore);

    // Leak audit receives latest sourceFilePath + zoneSelection via More overflow menu
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-leak-audit"));
    await waitFor(() => {
      expect(tauriMocks.auditDotxTemplateLeak).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "studio-sess-1", expectedFieldRevision: 0,
          zoneSelection: { mode: "styleOnly" },
        })
      );
    });
  });

  it("renders mode-specific CTAs and '仅保存模板' saves template without creating .od or opening AI panel", async () => {
    // 1. tune_active_doc keeps task-mode CTAs (never shows save_and_create_od)
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    render(<TemplateStudioOverlay />);
    expect(screen.getByTestId("studio-save-template-changes-btn")).toBeTruthy();
    expect(screen.getByTestId("studio-apply-doc-btn")).toBeTruthy();
    expect(screen.getByTestId("studio-compare-before-btn")).toBeTruthy();
    expect(screen.getByTestId("studio-switch-to-master-btn")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "保存模板并新建文档" })
    ).toBeNull();
    cleanup();

    // 2. edit_library shows unified primary CTA and attach exemplar CTA
    const libEntry = makeSavedEntry("tpl-lib-1", "库内已有模板");
    useAppStore.setState({ dotxTemplates: [libEntry] });
    useAppStore.getState().openTemplateStudio({
      mode: "edit_library",
      templateId: "tpl-lib-1",
    });
    render(<TemplateStudioOverlay />);
    expect(screen.getByRole("button", { name: "保存模板" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "挂接参考范文" })).toBeTruthy();
    cleanup();

    // 3. create_from_word -> primary '保存为新模板' -> '仅保存模板' -> saves template only
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\source.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    await waitFor(() => expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalled());

    await assignBody();
    const modal = await triggerTopBarSaveAndPassAudit("保存为新模板");
    fireEvent.click(within(modal).getByRole("button", { name: "仅保存模板" }));

    await waitFor(() => {
      expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1);
    });
    const savedReq = tauriMocks.saveStudioTemplate.mock.calls[0]?.[0];
    expect(savedReq).not.toHaveProperty("sourceFilePath");
    expect(savedReq).toMatchObject({ sessionId: "studio-sess-1", expectedFieldRevision: 0 });
    expect(savedReq.zoneSelection).toEqual({
      mode: "userTopLevelRange",
      startChildIdx: 2,
      endChildIdxExclusive: 5,
    });
    expect(useAppStore.getState().dotxTemplates).toHaveLength(2);
    expect(tauriMocks.writeOdFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().agentPanelOpen).toBe(false);
  });

  it("primary CTA '保存模板并新建文档' auto-increments on [ALREADY_EXISTS], omits hardcoded 引言 fallback, passes nativeTemplateRevision, and opens AI panel only after activation", async () => {
    let writeAttempts = 0;
    tauriMocks.writeOdFile.mockImplementation(async (path, doc, tpl) => {
      writeAttempts += 1;
      if (writeAttempts === 1) {
        throw new Error("[ALREADY_EXISTS] 文件已存在");
      }
      return makeOdSaveResult(path, doc, tpl);
    });

    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\source.docx",
    });
    render(
      <>
        <TemplateStudioOverlay />
        <UnsavedChangesModal />
      </>
    );
    chooseLegacyStudio();
    await waitFor(() => expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalled());

    await assignBody();
    const modal = await triggerTopBarSaveAndPassAudit("保存为新模板");
    fireEvent.click(
      within(modal).getByRole("button", { name: "保存模板并新建文档" })
    );

    await waitFor(() => {
      expect(useAppStore.getState().styleStudioOpen).toBe(false);
    });
    expect(tauriMocks.writeOdFile).toHaveBeenCalledTimes(2);
    const secondWriteArgs = tauriMocks.writeOdFile.mock.calls[1];
    expect(secondWriteArgs[0]).toMatch(/\(2\)\.od$/);
    const createdDoc = secondWriteArgs[1];
    expect(createdDoc.blocks).toEqual([{ type: "paragraph", id: "p1", runs: [{ text: "" }] }]);
    expect(JSON.stringify(createdDoc.blocks)).not.toContain("引言");
    expect(secondWriteArgs[7]).toEqual(
      expect.objectContaining({
        createNew: true,
        nativeTemplateId: "tpl-zoning-1",
        nativeShellHash: "hash-zoning-v1",
        nativeTemplateRevision: "rev-zoning-1",
      })
    );
    expect(useAppStore.getState().activeFileName).toMatch(/\(2\)\.od$/);
    expect(useAppStore.getState().agentPanelOpen).toBe(true);
    expect(testState.sendAgentPromptCalled).toBe(0);
  });

  it("guards dirty/corrupt active doc with UnsavedChangesModal: cancel or save-failure preserves saved template without creating .od or opening AI panel; discard proceeds", async () => {
    useAppStore.setState({
      activeFilePath: "C:\\ws\\old-dirty.od",
      activeFileName: "old-dirty.od",
      activeFileKind: "od",
      isDirty: true,
      editRevision: 5,
    });
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\source.docx",
    });

    render(
      <>
        <TemplateStudioOverlay />
        <UnsavedChangesModal />
      </>
    );
    chooseLegacyStudio();
    await waitFor(() => expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalled());

    // 1. Trigger primary flow -> dirty guard modal opens, AI panel stays closed
    await assignBody();
    const modeBModal = await triggerTopBarSaveAndPassAudit("保存为新模板");
    fireEvent.click(
      within(modeBModal).getByRole("button", { name: "保存模板并新建文档" })
    );

    const unsavedModal = await screen.findByRole("dialog", {
      name: "当前文档有未保存修改",
    });
    expect(useAppStore.getState().dotxTemplates).toHaveLength(1);
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().agentPanelOpen).toBe(false);

    // 2. Cancel keeps saved template, keeps Studio open and old doc active
    fireEvent.click(within(unsavedModal).getByRole("button", { name: "取消" }));
    await waitFor(() => {
      expect(useAppStore.getState().pendingCreateFromTemplate).toBeNull();
    });
    expect(useAppStore.getState().activeFilePath).toBe("C:\\ws\\old-dirty.od");
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().agentPanelOpen).toBe(false);

    // 3. Re-trigger while dirty with failing save -> abort safely without opening AI panel
    act(() => {
      useAppStore.setState({ isDirty: true, odCorruptError: null });
    });
    tauriMocks.writeOdFile.mockRejectedValueOnce(new Error("disk write denied"));
    const savedEntry = useAppStore.getState().dotxTemplates[0];
    await act(async () => {
      await useAppStore
        .getState()
        .createOdFromSavedTemplate(savedEntry, { openAgentPanel: true });
    });
    const saveFailModal = await screen.findByRole("dialog", {
      name: "当前文档有未保存修改",
    });
    fireEvent.click(within(saveFailModal).getByRole("button", { name: "保存并新建" }));
    await waitFor(() => {
      expect(useAppStore.getState().pendingCreateFromTemplate).toBeNull();
    });
    expect(useAppStore.getState().activeFilePath).toBe("C:\\ws\\old-dirty.od");
    expect(useAppStore.getState().agentPanelOpen).toBe(false);
    expect(useAppStore.getState().dotxTemplates).toHaveLength(1);

    // 4. Re-trigger with odCorruptError and click '放弃修改' -> activates new .od, closes Studio, opens AI panel
    act(() => {
      useAppStore.setState({ odCorruptError: "corrupt od", isDirty: false });
    });
    await act(async () => {
      await useAppStore
        .getState()
        .createOdFromSavedTemplate(savedEntry, { openAgentPanel: true });
    });
    const discardModal = await screen.findByRole("dialog", {
      name: "当前文档存在异常或未保存修改",
    });
    fireEvent.click(within(discardModal).getByRole("button", { name: "放弃修改" }));
    await waitFor(() => {
      expect(useAppStore.getState().styleStudioOpen).toBe(false);
    });
    expect(useAppStore.getState().activeFilePath).toMatch(/^C:\\ws\\.*\.od$/);
    expect(useAppStore.getState().agentPanelOpen).toBe(true);
  });

  it("prompts workspace picker when workspacePath is null in Tauri: cancel preserves saved template without AI panel; picked folder loads workspace & creates .od", async () => {
    const savedEntry = makeSavedEntry("tpl-nows", "无工作区测试模板");
    useAppStore.setState({
      workspacePath: null,
      dotxTemplates: [savedEntry],
      isDirty: false,
      odCorruptError: null,
      styleStudioOpen: true,
      agentPanelOpen: false,
    });

    // 1. User cancels folder picker -> graceful abort, saved template retained
    tauriMocks.pickWorkspaceFolder.mockResolvedValueOnce(null);
    const firstResult = await useAppStore
      .getState()
      .createOdFromSavedTemplate(savedEntry, { openAgentPanel: true });
    expect(firstResult).toBe(false);
    expect(tauriMocks.pickWorkspaceFolder).toHaveBeenCalledTimes(1);
    expect(tauriMocks.writeOdFile).not.toHaveBeenCalled();
    expect(useAppStore.getState().styleStudioOpen).toBe(true);
    expect(useAppStore.getState().agentPanelOpen).toBe(false);
    expect(useAppStore.getState().toast?.text).toContain("模板已保留在模板库中");

    // 2. User picks folder -> workspace loads, .od created & AI panel opens
    tauriMocks.pickWorkspaceFolder.mockResolvedValueOnce("C:\\picked-ws");
    const secondResult = await useAppStore
      .getState()
      .createOdFromSavedTemplate(savedEntry, { openAgentPanel: true });
    expect(secondResult).toBe(true);
    expect(useAppStore.getState().workspacePath).toBe("C:\\picked-ws");
    expect(useAppStore.getState().activeFilePath).toBe(
      "C:\\picked-ws\\无工作区测试模板.od"
    );
    expect(useAppStore.getState().styleStudioOpen).toBe(false);
    expect(useAppStore.getState().agentPanelOpen).toBe(true);
  });

  it("loads the installed inventory on the global tab without opening a Word source", async () => {
    const entry = makeSavedEntry();
    entry.fields = [{ key: "date", label: "Date", locations: ["suffixBody"], required: true, sourceKind: "placeholder" }];
    tauriMocks.inspectFixedZoneTextView.mockResolvedValue({
      targetKind: "studio_session", sessionId: "saved-zoning", fieldRevision: 0,
      fields: entry.fields, diagnostics: [], paragraphs: [], canEdit: true,
    });
    useAppStore.setState({ dotxTemplates: [entry] });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id, initialTab: "global" });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(screen.getByTestId("studio-tab-fields").textContent).toContain("1"));
    expect(tauriMocks.inspectDocxBodyStructure).not.toHaveBeenCalled();
  });

  it("copies an installed shell with its roles and session independently of an unrelated active document", async () => {
    const entry = makeSavedEntry("tpl-copy-source", "Original");
    useAppStore.setState({ dotxTemplates: [entry], activeFilePath: "C:\\ws\\unrelated.od", activeFileKind: "od" });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledWith({
      templateId: entry.id, expectedShellHash: entry.shellHash, expectedRevision: entry.templateRevision,
    }));
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-duplicate-draft"));
    const dialog = await screen.findByTestId("studio-mode-b-confirm-modal");
    expect(within(dialog).getByDisplayValue("Original（副本）")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认保存" }));
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1));
    const [request] = tauriMocks.saveStudioTemplate.mock.calls[0];
    expect(request).toMatchObject({
      sessionId: "saved-zoning", expectedFieldRevision: 0, sourceNativeTemplateId: entry.id,
      sourceNativeShellHash: entry.shellHash, roleMap: entry.roleMap, upgradeCurrentDocument: false,
    });
    for (const key of ["templateId", "expectedRevision", "activeOdPath", "sourceFilePath"]) {
      expect(request).not.toHaveProperty(key);
    }
  });

  it("detaches after saving, then accepts only explicit reattachment and reviewed shell changes", async () => {
    window.innerWidth = 1366;
    // 1. edit_library without sourceDocxPath attaches exemplar -> expands A|B + Route A zoning + alignment banner -> save sends sourceFilePath + zoneSelection
    const libEntry = makeSavedEntry("tpl-lib-only", "库内模板");
    useAppStore.setState({ dotxTemplates: [libEntry] });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: "tpl-lib-only" });
    tauriMocks.pickStudioCompareSourceFile.mockResolvedValueOnce("C:\\ref\\visual-compare.docx");
    tauriMocks.alignAttachedExemplar.mockResolvedValue({
      status: "partial",
      summary: "已保留既有手调与字段，请核对差异项",
      shellHashMatched: false,
      preservedOverrideCount: 1,
      preservedOverridePointers: ["/typography/h1/sizePt"],
      preservedFieldKeys: ["doc_no"],
      unmatchedFieldKeys: [],
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-attach-exemplar-btn"));
    await waitFor(() =>
      expect(tauriMocks.alignAttachedExemplar).toHaveBeenCalledWith(
        expect.objectContaining({
          sourceFilePath: "C:\\ref\\visual-compare.docx",
          templateId: "tpl-lib-only",
        })
      )
    );
    await waitFor(() =>
      expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalledExactlyOnceWith(makeSessionInfo().sourceRenderPath)
    );
    await waitFor(() =>
      expect(tauriMocks.openStudioDraftSession).toHaveBeenCalledWith(
        expect.objectContaining({ sourceFilePath: "C:\\ref\\visual-compare.docx" })
      )
    );
    expect(screen.getByTestId("studio-attach-alignment-banner").textContent).toContain(
      "已保留既有手调与字段，请核对差异项"
    );

    expect(tauriMocks.alignAttachedExemplar.mock.calls[0][0]).not.toHaveProperty("zoneSelection");
    await assignBody(true);
    expect(tauriMocks.alignAttachedExemplar).toHaveBeenCalledTimes(2);
    expect(tauriMocks.alignAttachedExemplar.mock.calls[1][0].zoneSelection).toEqual({
      mode: "userTopLevelRange", startChildIdx: 2, endChildIdxExclusive: 5,
    });
    const modeB = await triggerTopBarSaveAndPassAudit("保存模板");
    expect(within(modeB).getByText(/预览尚未更新/)).toBeTruthy();
    expect((within(modeB).getByRole("button", { name: "仅保存模板" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(modeB).getByTestId("studio-replace-confirm"));
    fireEvent.click(within(modeB).getByRole("button", { name: "仅保存模板" }));
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1));
    expect(tauriMocks.saveStudioTemplate.mock.calls[0][0]).not.toHaveProperty("sourceFilePath");
    expect(tauriMocks.saveStudioTemplate.mock.calls[0][0]).toMatchObject({
      sessionId: "studio-sess-1", expectedFieldRevision: 0,
    });
    expect(tauriMocks.saveStudioTemplate.mock.calls[0]?.[0]?.zoneSelection).toEqual({
      mode: "userTopLevelRange",
      startChildIdx: 2,
      endChildIdxExclusive: 5,
    });

    await waitFor(() => expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull());
    expect(screen.getByTestId("studio-attach-exemplar-btn")).toBeTruthy();
    cleanup();
    vi.clearAllMocks();

    // 2. tune_active_doc opens before/after diff cleanly with zero zoning & hidden rail
    useAppStore.setState({ activeFilePath: "C:\\ws\\active.od", activeFileKind: "od" });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-compare-before-btn"));
    expect(screen.getByTestId("studio-before-after-pane")).toBeTruthy();
    expect(tauriMocks.inspectDocxBodyStructure).not.toHaveBeenCalled();
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    expect(screen.queryByTestId("studio-track-collapsed-bar")).toBeNull();
    cleanup();

    // 3. create_from_word -> '仅保存模板' -> re-zone to StyleOnly -> '保存模板并新建文档' sends templateId + expectedRevision + sessionId + updated zoneSelection
    vi.clearAllMocks();
    useAppStore.setState({ dotxTemplates: [], activeFilePath: null });
    useAppStore.getState().openTemplateStudio({ mode: "create_from_word", sourceDocxPath: "C:\\ws\\source.docx" });
    render(<><TemplateStudioOverlay /><UnsavedChangesModal /></>);
    chooseLegacyStudio();
    await waitFor(() => expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("studio-rail-expand-btn"));
    await screen.findByTestId("studio-vertical-track-rail");
    await assignBody();
    const m1 = await triggerTopBarSaveAndPassAudit("保存为新模板");
    fireEvent.click(within(m1).getByRole("button", { name: "仅保存模板" }));
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull());
    expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalledTimes(1);
    tauriMocks.pickStudioCompareSourceFile.mockResolvedValueOnce("C:\\ws\\source.docx");
    fireEvent.click(await screen.findByTestId("studio-attach-exemplar-btn"));
    await waitFor(() => expect(tauriMocks.inspectDocxBodyStructure).toHaveBeenCalledTimes(2));
    fireEvent.change(await screen.findByTestId("studio-topbar-style-only-btn"), { target: { value: "style" } });
    const m2 = await triggerTopBarSaveAndPassAudit("保存模板");
    fireEvent.click(within(m2).getByTestId("studio-replace-confirm"));
    fireEvent.click(within(m2).getByRole("button", { name: "保存模板并新建文档" }));
    await waitFor(() => expect(tauriMocks.saveStudioTemplate).toHaveBeenCalledTimes(2));
    expect(tauriMocks.saveStudioTemplate.mock.calls[1]?.[0]).toEqual(expect.objectContaining({
      templateId: "tpl-zoning-1",
      expectedRevision: "rev-zoning-1",
      sessionId: "studio-sess-1", expectedFieldRevision: 0,
      zoneSelection: { mode: "styleOnly" },
    }));
  });

  it("collapses large disabled cut boundary lists with 等共 N 处 and expands on toggle", async () => {
    window.innerWidth = 1680;
    const cutBoundaries = Array.from({ length: 120 }, (_, i) => ({
      cutIdx: i,
      allowed: false,
      disabledReason: "Inside _Toc",
    }));
    tauriMocks.inspectDocxBodyStructure.mockResolvedValueOnce({
      ...makeStructureReport(),
      totalTopLevelChildren: 119, children: studioChildren(Array(119).fill("内容")), groups: [],
      cutBoundaries,
    });
    useAppStore.getState().openTemplateStudio({
      mode: "create_from_word",
      sourceDocxPath: "C:\\ws\\big-toc.docx",
    });
    render(<TemplateStudioOverlay />);
    chooseLegacyStudio();
    const summary = await screen.findByTestId("studio-disabled-boundaries-summary");
    expect(summary.textContent).toContain("等共 120 处");
    expect(summary.textContent).not.toContain("#119(");
    fireEvent.click(screen.getByTestId("studio-disabled-boundaries-toggle"));
    expect(summary.textContent).toContain("#119(Inside _Toc)");
  });
});
