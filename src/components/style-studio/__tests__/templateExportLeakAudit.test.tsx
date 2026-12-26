// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

vi.mock("../../pdf/PdfJsSurface", () => ({
  PdfJsSurface: ({ pdfPath }: { pdfPath: string | null }) => (
    <div data-testid="mock-pdfjs-surface" data-pdf-path={pdfPath ?? ""} />
  ),
}));

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import * as tauriApi from "../../../lib/tauri";
import { useAppStore } from "../../../store/useAppStore";
import type { OpenStudioLibrarySessionRequest, StudioLibrarySessionInfo } from "../../../types/studioCompare";
import type {
  DotxTemplateEntry,
  TemplateLeakAuditReport,
} from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { useStyleStudioDraft } from "../useStyleStudioDraft";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeCustomEntry(id = "tpl-export-1", name = "测试导出母版"): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = id;
  profile.name = name;
  profile.category = "custom";
  return {
    id,
    name,
    description: "导出测试模板",
    category: "custom",
    shellHash: `hash-${id}`,
    templateRevision: `rev-${id}`,
    sourceKind: "onedoc_saved",
    profile,
    roleMap: { body: "Normal" },
    fonts: ["宋体"],
    warnings: [],
  };
}

function makeCleanReport(templateId: string): TemplateLeakAuditReport {
  return {
    templateId,
    fixedZoneTexts: [],
    embeddedImages: [],
    outlineHeadings: [
      { blockId: "h1", level: 1, text: "第一章 模板示例标题" },
    ],
    customProperties: [
      {
        name: "ClientName",
        referencedByField: true,
        willStripOnSave: false,
      },
    ],
    sanitizationNotices: [],
    headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
    docPropsItems: [],
  };
}

function makeRiskyReport(templateId: string): TemplateLeakAuditReport {
  return {
    templateId,
    fixedZoneTexts: [
      { part: "prefix", zone: "prefix", text: "内部秘密封面" },
      { part: "word/header1.xml", zone: "header", text: "某某内部页眉" },
    ],
    embeddedImages: [
      {
        path: "word/media/logo.png",
        format: "png",
        widthPx: 100,
        heightPx: 40,
        sizeBytes: 2048,
        referencedParts: ["word/header1.xml"],
      },
    ],
    outlineHeadings: [],
    customProperties: [],
    sanitizationNotices: [],
    headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
    docPropsItems: [
      { part: "docProps/core.xml", key: "creator", value: "张三" },
      { part: "docProps/app.xml", key: "Company", value: "机密公司" },
    ],
  };
}

function assertNoMiddleDots(el: HTMLElement) {
  expect(el.textContent ?? "").not.toContain("·");
}

describe("E10-T05 silent local save and export-only .odtpl leak audit", () => {
  beforeEach(() => {
    window.innerWidth = 1440;
    resetModalStackForTests();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: false,
      truthPreviewSupported: false,
      circuitBroken: false,
      engines: [],
    });
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(tauriApi, "cancelRender").mockResolvedValue({
      docKey: "",
      cancelledQueued: true,
      cancelledActive: false,
    });
    vi.spyOn(tauriApi, "pickSaveOdtplPath").mockResolvedValue("C:\\export\\out.odtpl");
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    useAppStore.setState(INITIAL_STORE_STATE);
  });

  it("uses the library revision throughout audit and export, without mixing in unsaved edits", async () => {
    const entry = makeCustomEntry();
    const audit = vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeRiskyReport(entry.id));
    const write = vi.spyOn(tauriApi, "exportOdtplTemplate").mockResolvedValue("out.odtpl");
    useAppStore.setState({ dotxTemplates: [entry] });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    const { result } = renderHook(() => useStyleStudioDraft());
    act(() => {
      result.current.setDraft({ ...entry.profile, name: "未保存名称" });
      result.current.setDraftSkeletonBlocks([{ id: "local", type: "heading", level: 1, text: "未保存标题" }]);
    });
    await act(async () => { await result.current.requestExportOdtpl(); });
    const pinned = {
      templateId: entry.id, expectedRevision: entry.templateRevision, profileOverride: entry.profile,
    };
    const audited = audit.mock.calls.find(([req]) => req.netPackage)?.[0];
    expect(audited).toMatchObject({ ...pinned, expectedShellHash: entry.shellHash });
    expect(audited).not.toHaveProperty("draftSkeleton");
    expect(write).not.toHaveBeenCalled();
    act(() => {
      useAppStore.setState({ dotxTemplates: [{ ...entry, templateRevision: "newer" }] });
    });
    await act(async () => { await result.current.handleLeakAuditProceed({ stripMetadata: true }); });
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ ...pinned, stripMetadata: true }));
    expect(tauriApi.pickSaveOdtplPath).toHaveBeenCalledWith(entry.name);
    expect(result.current.draft.name).toBe("未保存名称");
    expect(result.current.isDirtyDraft).toBe(true);
  });

  it("keeps Save As a copy through the numbering choice and leaves the library untouched on cancel", async () => {
    const entry = makeCustomEntry();
    entry.doubleNumbering = {
      hasNativeHeadingNumbering: true, severity: "confirmed", recommendedChoice: "native",
      summary: "原生标题与自动编号冲突", affectedRoles: [],
    };
    const commit = vi.fn();
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeCleanReport(entry.id));
    useAppStore.setState({
      dotxTemplates: [entry], resolvedDoubleNumberingKeys: {}, commitStudioTemplateSave: commit,
    });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    const { result } = renderHook(() => useStyleStudioDraft());
    act(() => result.current.requestSubmitAction("copy_template"));
    expect(result.current.pendingDeliveryGate?.kind).toBe("copy_template");
    await act(async () => { await result.current.resolvePendingDeliveryGate("suppress"); });
    expect(result.current.saveDialog).toBe("copy");
    expect(result.current.effectiveHeadingNumberingMode).toBe("suppress");
    act(() => result.current.setSaveDialog(undefined));
    expect(commit).not.toHaveBeenCalled();
    expect(useAppStore.getState().dotxTemplates[0]).toEqual(entry);
  });

  it("copies only a verified library session and closes the temporary source even on conflict", async () => {
    const entry = makeCustomEntry();
    const library: {
      openStudioDraftSession: (req: OpenStudioLibrarySessionRequest) => Promise<StudioLibrarySessionInfo>;
    } = tauriApi;
    const session = {
      templateId: entry.id, templateRevision: entry.templateRevision!, shellHash: entry.shellHash,
      fieldRevision: 4, sessionId: "copy-session", draftDocKey: "copy-doc",
    };
    const open = vi.spyOn(library, "openStudioDraftSession").mockResolvedValue(session);
    const close = vi.spyOn(tauriApi, "closeStudioDraftSession").mockResolvedValue(true);
    const commit = vi.fn<typeof INITIAL_STORE_STATE.commitStudioTemplateSave>(
      async () => ({ result: null, error: "[TEMPLATE_CAS_CONFLICT]" })
    );
    useAppStore.setState({ dotxTemplates: [entry], commitStudioTemplateSave: commit, showToast: vi.fn() });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeCleanReport(entry.id));
    const { result } = renderHook(() => useStyleStudioDraft());
    await act(async () => { await result.current.handleDuplicateLibraryTemplate(entry); });
    expect(open).toHaveBeenCalledWith({
      templateId: entry.id, expectedRevision: entry.templateRevision, expectedShellHash: entry.shellHash,
    });
    const [request] = commit.mock.calls[0];
    expect(request).toMatchObject({
      sourceNativeTemplateId: entry.id, sourceNativeShellHash: entry.shellHash,
      sessionId: session.sessionId, expectedFieldRevision: session.fieldRevision,
      applyToLibrary: true, upgradeCurrentDocument: false, roleMap: entry.roleMap,
    });
    expect(request).not.toHaveProperty("templateId");
    expect(request).not.toHaveProperty("expectedRevision");
    expect(close).toHaveBeenCalledWith(session.sessionId);
    open.mockResolvedValue({ ...session, templateRevision: "wrong-revision" });
    await act(async () => { await result.current.handleDuplicateLibraryTemplate(entry); });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(2);
    expect(result.current.savingTemplate).toBe(false);
  });

  it("imports multi-body masters without switching drafts and confirms full, pinned portable export", async () => {
    const entry = makeCustomEntry();
    const master = { ...makeCustomEntry("tpl-survey", "调研报告"), sourceKind: "multibody_master" };
    const outputPath = "C:/export/survey.odtpl";
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeCleanReport(entry.id));
    vi.spyOn(tauriApi, "pickImportDotxFile").mockResolvedValue("C:/import/survey.odtpl");
    vi.spyOn(tauriApi, "importDotxTemplate").mockResolvedValue(master);
    vi.spyOn(tauriApi, "listDotxTemplates").mockResolvedValue([entry, master]);
    vi.spyOn(tauriApi, "pickSaveOdtplPath").mockResolvedValue(outputPath);
    const write = vi.spyOn(tauriApi, "exportOdtplTemplate").mockResolvedValue(outputPath);
    useAppStore.setState({ dotxTemplates: [entry], showToast: vi.fn() });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
    fireEvent.click(screen.getByTestId("studio-library-import-btn"));
    const row = await screen.findByTestId("studio-library-row-" + master.id);
    expect(row.textContent).toContain(master.name);
    expect(screen.getByDisplayValue(entry.name)).toBeTruthy();
    expect(screen.getByTestId("studio-library-edit-" + master.id)).toBeTruthy();
    for (const action of ["rename", "duplicate"]) {
      expect(screen.queryByTestId("studio-library-" + action + "-" + master.id)).toBeNull();
    }
    expect(screen.getByTestId("studio-library-delete-" + master.id)).toBeTruthy();
    // Import publishes the row before the manager releases its busy state.
    const exportMaster = async () => {
      const button = await waitFor(() => {
        const current = screen.getByTestId<HTMLButtonElement>("studio-library-export-" + master.id);
        expect(current.disabled).toBe(false);
        return current;
      });
      fireEvent.click(button);
    };
    await exportMaster();
    const confirm = await screen.findByRole("dialog", { name: "导出完整模板" });
    expect(confirm.textContent).toContain("示例原文");
    fireEvent.click(within(confirm).getByRole("button", { name: "取消" }));
    expect(write).not.toHaveBeenCalled();
    await exportMaster();
    fireEvent.click(await screen.findByRole("button", { name: "确认导出" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith({
      templateId: master.id, expectedRevision: master.templateRevision, outputPath,
    }));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("rejects missing export pins, style changes and a revision replaced during the file picker", async () => {
    const master = { ...makeCustomEntry(), sourceKind: "multibody_master" };
    const write = vi.spyOn(tauriApi, "exportOdtplTemplate");
    useAppStore.setState({ dotxTemplates: [master], showToast: vi.fn() });
    const params = { templateId: master.id, defaultName: master.name, expectedRevision: master.templateRevision };
    const { exportStudioOdtplTemplate } = useAppStore.getState();
    for (const invalid of [
      { expectedRevision: undefined }, { profileOverride: master.profile },
      { headingNumberingMode: "native" as const }, { stripMetadata: true },
    ]) {
      expect(await exportStudioOdtplTemplate({ ...params, ...invalid })).toBeNull();
    }
    expect(tauriApi.pickSaveOdtplPath).not.toHaveBeenCalled();
    vi.mocked(tauriApi.pickSaveOdtplPath).mockImplementationOnce(async () => {
      useAppStore.setState({ dotxTemplates: [{ ...master, templateRevision: "changed" }] });
      return "C:/export/test.odtpl";
    });
    expect(await exportStudioOdtplTemplate(params)).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("guards dirty manager actions and cancels deletion when the library changes", async () => {
    const entry = makeCustomEntry();
    const other = makeCustomEntry("tpl-other", "另一个模板");
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeCleanReport(entry.id));
    const remove = vi.fn();
    useAppStore.setState({ dotxTemplates: [entry, other], deleteDotxTemplateItem: remove });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    render(<TemplateStudioOverlay />);
    fireEvent.change(screen.getByDisplayValue(entry.name), { target: { value: "未保存名称" } });
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
    const button = (name: string) => screen.getByTestId("studio-library-" + name) as HTMLButtonElement;
    expect(button("rename-" + entry.id).disabled).toBe(true);
    expect(button("delete-" + entry.id).disabled).toBe(true);
    expect(button("duplicate-" + entry.id).disabled).toBe(false);
    expect(button("export-" + entry.id).disabled).toBe(false);
    fireEvent.click(button("delete-" + other.id));
    expect(button("delete-confirm-" + other.id)).toBeTruthy();
    act(() => {
      useAppStore.setState({ dotxTemplates: [entry, { ...other, templateRevision: "changed" }] });
    });
    expect(screen.queryByTestId("studio-library-delete-confirm-" + other.id)).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("keeps the same editor and draft when deletion lacks a revision or is rejected", async () => {
    const entry = makeCustomEntry();
    const rows = [entry];
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(makeCleanReport(entry.id));
    const remove = vi.spyOn(tauriApi, "deleteDotxTemplate").mockRejectedValue(new Error("stale"));
    useAppStore.setState({ dotxTemplates: rows, showToast: vi.fn() });
    useAppStore.getState().openTemplateStudio({ mode: "edit_library", templateId: entry.id });
    const { result } = renderHook(() => useStyleStudioDraft());
    const before = result.current;
    await act(async () => {
      await result.current.handleDeleteDotxTemplate({ ...entry, templateRevision: undefined });
    });
    expect(remove).not.toHaveBeenCalled();
    await act(async () => { await result.current.handleDeleteDotxTemplate(entry); });
    expect(remove).toHaveBeenCalledWith({
      templateId: entry.id, expectedRevision: entry.templateRevision,
    });
    expect(result.current.isNewDraft).toBe(false);
    expect(result.current.baseTemplate).toBe(before.baseTemplate);
    expect(result.current.draft).toBe(before.draft);
    expect(result.current.switchedTemplateId).toBe(before.switchedTemplateId);
    expect(useAppStore.getState().dotxTemplates).toBe(rows);
    expect(result.current.deletingId).toBeNull();
  });

  it("never opens TemplateLeakAuditModal on local template saves or apply_doc", async () => {
    const entry = makeCustomEntry();
    const auditSpy = vi.spyOn(tauriApi, "auditDotxTemplateLeak");
    const applySpy = vi.fn();

    act(() => {
      useAppStore.setState({
        activeStyleId: entry.id,
        templateSnapshot: cloneStyleProfile(entry.profile),
        effectiveStyle: cloneStyleProfile(entry.profile),
        dotxTemplates: [entry],
        activeNativeTemplate: entry,
        applyStyleToCurrentDoc: applySpy,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "tune_active_doc",
        templateId: entry.id,
      });
    });

    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(auditSpy).toHaveBeenCalledTimes(1));
    auditSpy.mockClear();

    fireEvent.click(screen.getByTestId("studio-apply-doc-btn"));
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();

    fireEvent.click(screen.getByTestId("studio-save-template-changes-btn"));
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();
    expect(await screen.findByRole("dialog", { name: "确认保存范围与目标" })).toBeTruthy();
    expect(auditSpy).not.toHaveBeenCalled();
  });

  it("silently exports .odtpl from TopBar and LibraryManager when net audit finds 0 risks", async () => {
    const entry = makeCustomEntry();
    const auditSpy = vi
      .spyOn(tauriApi, "auditDotxTemplateLeak")
      .mockResolvedValue(makeCleanReport(entry.id));
    const exportSpy = vi
      .spyOn(tauriApi, "exportOdtplTemplate")
      .mockResolvedValue("C:\\export\\out.odtpl");

    act(() => {
      useAppStore.setState({
        activeStyleId: entry.id,
        templateSnapshot: cloneStyleProfile(entry.profile),
        effectiveStyle: cloneStyleProfile(entry.profile),
        dotxTemplates: [entry],
        activeNativeTemplate: entry,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: entry.id,
      });
    });

    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(auditSpy).toHaveBeenCalledTimes(1));
    auditSpy.mockClear();

    // 1. TopBar silent export
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-export-odtpl"));
    await waitFor(() => {
      expect(auditSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: entry.id,
          netPackage: true,
        })
      );
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: entry.id,
          stripMetadata: false,
        })
      );
    });
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();

    // 2. TemplateLibraryManagerModal silent export
    auditSpy.mockClear();
    exportSpy.mockClear();
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
    const mgr = screen.getByTestId("template-library-manager-modal");
    fireEvent.click(within(mgr).getByTestId(`studio-library-export-${entry.id}`));
    await waitFor(() => {
      expect(auditSpy).toHaveBeenCalledTimes(1);
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: entry.id,
          stripMetadata: false,
        })
      );
    });
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();
  });

  it("blocks export on net risks using pre-scanned report without duplicate IPC and forwards stripMetadata", async () => {
    const entry = makeCustomEntry();
    const auditSpy = vi
      .spyOn(tauriApi, "auditDotxTemplateLeak")
      .mockResolvedValue(makeRiskyReport(entry.id));
    const exportSpy = vi
      .spyOn(tauriApi, "exportOdtplTemplate")
      .mockResolvedValue("C:\\export\\out.odtpl");

    act(() => {
      useAppStore.setState({
        activeStyleId: entry.id,
        templateSnapshot: cloneStyleProfile(entry.profile),
        effectiveStyle: cloneStyleProfile(entry.profile),
        dotxTemplates: [entry],
        activeNativeTemplate: entry,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: entry.id,
      });
    });

    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(auditSpy).toHaveBeenCalledTimes(1));
    auditSpy.mockClear();

    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-export-odtpl"));

    const auditModal = await screen.findByTestId("template-leak-audit-modal");
    expect(
      auditSpy.mock.calls.filter(([req]) => req.netPackage === true)
    ).toHaveLength(1);
    expect(auditSpy).toHaveBeenCalledTimes(1);
    expect(exportSpy).not.toHaveBeenCalled();
    assertNoMiddleDots(auditModal);

    expect(within(auditModal).getByText("内部秘密封面")).toBeTruthy();
    expect(within(auditModal).getByText("某某内部页眉")).toBeTruthy();
    expect(within(auditModal).getByText(/word\/media\/logo\.png/)).toBeTruthy();
    expect(within(auditModal).getByText(/creator: 张三/)).toBeTruthy();
    expect(within(auditModal).getByText(/Company: 机密公司/)).toBeTruthy();

    const exportBtn = within(auditModal).getByRole("button", {
      name: "确认并导出 .odtpl",
    }) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(true);

    fireEvent.click(
      within(auditModal).getByLabelText("导出时自动剥离作者、单位等文档属性元数据")
    );
    fireEvent.click(
      within(auditModal).getByLabelText(/我已核对以上固定区文本、页眉页脚、图片与文档属性/)
    );
    expect(exportBtn.disabled).toBe(false);

    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: entry.id,
          stripMetadata: true,
        })
      );
    });
  });

  it("unlocks metadata-only export in LibraryManager once auto-strip metadata toggle is checked", async () => {
    const entry = makeCustomEntry("tpl-meta-only", "仅含元数据母版");
    const metaOnlyReport: TemplateLeakAuditReport = {
      ...makeCleanReport(entry.id),
      docPropsItems: [
        { part: "docProps/core.xml", key: "creator", value: "李四" },
      ],
    };
    const auditSpy = vi
      .spyOn(tauriApi, "auditDotxTemplateLeak")
      .mockResolvedValue(metaOnlyReport);
    const exportSpy = vi
      .spyOn(tauriApi, "exportOdtplTemplate")
      .mockResolvedValue("C:\\export\\out.odtpl");

    act(() => {
      useAppStore.setState({
        activeStyleId: entry.id,
        templateSnapshot: cloneStyleProfile(entry.profile),
        effectiveStyle: cloneStyleProfile(entry.profile),
        dotxTemplates: [entry],
        activeNativeTemplate: entry,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: entry.id,
      });
    });

    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(auditSpy).toHaveBeenCalledTimes(1));
    auditSpy.mockClear();

    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));

    const mgr = screen.getByTestId("template-library-manager-modal");
    fireEvent.click(within(mgr).getByTestId(`studio-library-export-${entry.id}`));

    const auditModal = await screen.findByTestId("template-leak-audit-modal");
    expect(
      auditSpy.mock.calls.filter(([req]) => req.netPackage === true)
    ).toHaveLength(1);
    expect(auditSpy).toHaveBeenCalledTimes(1);

    const exportBtn = within(auditModal).getByRole("button", {
      name: "确认并导出 .odtpl",
    }) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(true);

    // Stripping the sole metadata risk unblocks export directly
    fireEvent.click(
      within(auditModal).getByLabelText("导出时自动剥离作者、单位等文档属性元数据")
    );
    expect(exportBtn.disabled).toBe(false);

    fireEvent.click(exportBtn);
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          templateId: entry.id,
          stripMetadata: true,
        })
      );
    });
  });

  it("isolates headerFooterLock and Word-edit target when exporting a different library entry", async () => {
    const builtin = BUILTIN_STYLE_PRESETS[0];
    const lockedOther = makeCustomEntry("tpl-locked-other", "锁定异表母版");
    const lockedReport: TemplateLeakAuditReport = {
      ...makeRiskyReport(lockedOther.id),
      headerFooterLock: {
        locked: true,
        lockedParts: ["word/header1.xml"],
        reasons: ["包含浮动图形"],
      },
    };
    const editWordSpy = vi.fn(async () => null);
    vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue(lockedReport);

    act(() => {
      useAppStore.setState({
        activeStyleId: builtin.id,
        templateSnapshot: cloneStyleProfile(builtin),
        effectiveStyle: cloneStyleProfile(builtin),
        dotxTemplates: [lockedOther],
        activeNativeTemplate: null,
        startEditDotxInWord: editWordSpy,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: builtin.id,
      });
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));

    const mgr = screen.getByTestId("template-library-manager-modal");
    fireEvent.click(
      within(mgr).getByTestId(`studio-library-export-${lockedOther.id}`)
    );

    const auditModal = await screen.findByTestId("template-leak-audit-modal");
    const editInWordBtn = within(auditModal).getByRole("button", {
      name: "在 Word 中编辑固定区",
    });
    fireEvent.click(editInWordBtn);
    expect(editWordSpy).toHaveBeenCalledWith(lockedOther.id);

    fireEvent.click(within(auditModal).getByRole("button", { name: "取消" }));
    fireEvent.click(
      within(mgr).getByRole("button", { name: "关闭模板库管理" })
    );

    // Active built-in draft gov-gbt9704 must NOT inherit lockedOther's headerFooterLock
    expect(screen.getByTestId("studio-tab-global").getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByTestId("studio-accordion-page-btn"));
    expect(screen.queryByTestId("studio-hf-lock-banner")).toBeNull();
  });
});
