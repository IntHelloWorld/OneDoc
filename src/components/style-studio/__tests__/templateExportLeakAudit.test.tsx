// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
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
import type {
  DotxTemplateEntry,
  TemplateLeakAuditReport,
} from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";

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
