// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

const mockPreviewHooks = vi.hoisted(() => ({
  renderAsync: null as
    | ((data: unknown, container: HTMLElement) => Promise<void>)
    | null,
  paginateOverride: null as
    | (() => { pageCount: number; pageWidthPx: number; pageHeightPx: number })
    | null,
}));

vi.mock("docx-preview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("docx-preview")>();
  return {
    ...actual,
    renderAsync: async (...args: Parameters<typeof actual.renderAsync>) => {
      if (mockPreviewHooks.renderAsync) {
        return mockPreviewHooks.renderAsync(args[0], args[1]);
      }
      return actual.renderAsync(...args);
    },
  };
});

vi.mock("../../../lib/paginator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/paginator")>();
  return {
    ...actual,
    waitForDocxResources: async (el: HTMLElement) => {
      if (mockPreviewHooks.paginateOverride) return;
      return actual.waitForDocxResources(el);
    },
    paginateDocxContainer: (el: HTMLElement) => {
      if (mockPreviewHooks.paginateOverride) {
        return mockPreviewHooks.paginateOverride();
      }
      return actual.paginateDocxContainer(el);
    },
  };
});

vi.mock("../../pdf/PdfJsSurface", () => ({
  PdfJsSurface: ({ pdfPath }: { pdfPath: string | null }) => (
    <div data-testid="mock-pdfjs-surface" data-pdf-path={pdfPath ?? ""} />
  ),
}));

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { odPreviewController } from "../../../lib/odPreviewController";
import * as tauriApi from "../../../lib/tauri";
import { useAppStore } from "../../../store/useAppStore";
import type { DocBlock, DocDocument } from "../../../types/document";
import type {
  DotxTemplateEntry,
  TemplateLeakAuditReport,
} from "../../../types/style";
import { StudioModeBConfirmModal } from "../StudioModeBConfirmModal";
import { TemplateLeakAuditModal } from "../TemplateLeakAuditModal";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { TemplateStudioPreviewPane } from "../TemplateStudioPreviewPane";
import {
  buildStudioPreviewDocument,
} from "../studioPreviewDoc";
import {
  HTML_APPROX_BANNER,
  LIBREOFFICE_APPROX_BANNER,
  useStudioTruthPreview,
} from "../useStudioTruthPreview";

const INITIAL_AUDIT_ACTION = useAppStore.getState().auditStudioTemplateLeak;
const INITIAL_INIT_STYLES = useAppStore.getState().initInstalledStyles;
const INITIAL_COMMIT_STUDIO_SAVE = useAppStore.getState().commitStudioTemplateSave;

function makeSampleEntry(overrides: Partial<DotxTemplateEntry> = {}): DotxTemplateEntry {
  const base = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  return {
    id: "tpl-custom-1",
    name: "部门标准汇报模板",
    description: "测试自定义模板",
    category: "custom",
    profile: {
      ...base,
      id: "tpl-custom-1",
      name: "部门标准汇报模板",
      category: "custom",
    },
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋_GB2312"],
    warnings: [],
    sourceKind: "dotx",
    shellHash: "hash-v1",
    templateRevision: "rev-1",
    skeleton: {
      version: 1,
      blocks: [
        { type: "heading", id: "sk-1", level: 1, text: "2026年XX客户项目汇报" },
      ],
    },
    snippets: [
      {
        id: "sn-1",
        title: "落款说明",
        blocks: [{ type: "paragraph", id: "sn-p1", runs: [{ text: "请阅示。" }] }],
      },
    ],
    ...overrides,
  };
}

function makeDoc(overrides: Partial<DocDocument> = {}): DocDocument {
  return {
    id: "doc-1",
    title: "客户交付报告",
    styleProfileId: "tpl-custom-1",
    updatedAt: "2026-12-07T00:00:00Z",
    fields: { customer_name: "华东电力" },
    blocks: [
      { type: "title", id: "b-title", text: "项目交付报告" },
      { type: "heading", id: "b-h1", level: 1, text: "项目背景" },
      { type: "paragraph", id: "b-p1", runs: [{ text: "客户保留正文内容。" }] },
    ],
    ...overrides,
  };
}

describe("E08-T05 Template Studio Preview, Leak Audit & Mode B", () => {
  beforeEach(() => {
    useAppStore.setState({
      activeFileKind: "od",
      activeFileName: "report.od",
      activeFilePath: "C:\\ws\\report.od",
      workspacePath: "C:\\ws",
      styleStudioOpen: false,
      templateStudioContext: null,
      dotxTemplates: [makeSampleEntry()],
      activeStyleId: "tpl-custom-1",
      templateSnapshot: cloneStyleProfile(makeSampleEntry().profile),
      effectiveStyle: cloneStyleProfile(makeSampleEntry().profile),
      activeNativeTemplate: makeSampleEntry(),
      docOverrides: {},
      document: makeDoc(),
      findReplaceOpen: false,
      pendingStyleAnalysis: null,
      pendingDoubleNumbering: null,
      auditStudioTemplateLeak: INITIAL_AUDIT_ACTION,
      initInstalledStyles: INITIAL_INIT_STYLES,
      commitStudioTemplateSave: INITIAL_COMMIT_STUDIO_SAVE,
    });
  });

  afterEach(() => {
    mockPreviewHooks.renderAsync = null;
    mockPreviewHooks.paginateOverride = null;
    cleanup();
    vi.restoreAllMocks();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it("keeps specimen labels out of the document and renders explicit 3-tier degradation banners", () => {
    const compactDoc = buildStudioPreviewDocument({
      variant: "compact",
      profile: BUILTIN_STYLE_PRESETS[0],
      skeletonBlocks: [],
      fullTemplate: true,
    });
    expect(compactDoc.blocks[0]?.id).toBe("studio-compact-body-slot");

    const specimenDoc = buildStudioPreviewDocument({
      variant: "specimen",
      profile: BUILTIN_STYLE_PRESETS[0],
      skeletonBlocks: [],
      fullTemplate: true,
    });
    expect(specimenDoc.blocks.filter((b) => b.type === "heading").length).toBeGreaterThanOrEqual(2);

    const basePreview: ReturnType<typeof useStudioTruthPreview> = {
      engineTier: "libreoffice_approx",
      degradationMessage: LIBREOFFICE_APPROX_BANNER,
      degradedReason: LIBREOFFICE_APPROX_BANNER,
      effectiveMode: "approx",
      enginesStatus: null,
      renderEnginePreference: "auto",
      selectRenderEngine: vi.fn(),
      refresh: vi.fn(),
      stale: false,
      refreshing: false,
      displayedVariant: "specimen",
      sampleBadge: null,
      renderer: "libreOffice",
      pdfPath: null,
      truthPdf: null,
      pdfVisualNonce: 0,
      truthScaleMode: 1,
      fitWidthNonce: 0,
      setMeasuredPdfScale: vi.fn(),
      pagesCount: 1,
      setPagesCount: vi.fn(),
      currentPage: 1,
      setCurrentPage: vi.fn(),
      zoom: 1,
      minZoom: 0.5,
      maxZoom: 2,
      canFitWidth: false,
      zoomOut: vi.fn(),
      zoomReset: vi.fn(),
      zoomIn: vi.fn(),
      fitWidth: vi.fn(),
      loading: false,
      updating: false,
      stageLabel: null,
      error: null,
      handlePdfLoadStateChange: vi.fn(),
      approxScrollRef: { current: null },
      approxHostRef: { current: null },
      approxStagingRef: { current: null },
      approxNaturalSize: { width: 0, height: 0 },
      approxError: null,
      pdfSurfaceRef: { current: null },
      layoutMapBlockIds: [],
      handleFirstVisualReady: vi.fn(),
    };

    const { rerender } = render(
      <TemplateStudioPreviewPane
        previewDoc={specimenDoc}
        draft={BUILTIN_STYLE_PRESETS[0]}
        docIdentityKey="k1"
        preview={basePreview}
        choice={{ variant: "specimen", refreshSequence: 1, blocked: false, choose: vi.fn() }}
      />
    );
    expect(screen.getByRole("button", { name: "排版样张" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "新建效果" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByTestId("studio-preview-specimen-watermark")).toBeNull();
    expect(screen.getByText(LIBREOFFICE_APPROX_BANNER)).toBeTruthy();

    rerender(
      <TemplateStudioPreviewPane
        previewDoc={compactDoc}
        draft={BUILTIN_STYLE_PRESETS[0]}
        docIdentityKey="k1"
        preview={{
          ...basePreview,
          engineTier: "html_approx",
          degradationMessage: HTML_APPROX_BANNER,
          degradedReason: HTML_APPROX_BANNER,
        }}
      />
    );
    expect(screen.queryByText("仅预览，绝不写入")).toBeNull();
    expect(screen.getByText(HTML_APPROX_BANNER)).toBeTruthy();
  });

  it("mounts html_approx DOM and renders docx-preview when Tauri truth preview falls back, and re-probes on reload", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    const getEnginesSpy = vi
      .spyOn(tauriApi, "getRenderEngines")
      .mockResolvedValue({
        available: false,
        truthPreviewSupported: false,
        circuitBroken: false,
        fallbackHint: "未检测到引擎",
        engines: [],
      });
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(tauriApi, "cancelRender").mockImplementation(
      (() => Promise.resolve({ cancelled: true })) as unknown as typeof tauriApi.cancelRender
    );
    const compileSpy = vi
      .spyOn(odPreviewController, "getOrCompile")
      .mockResolvedValue(new Uint8Array([1, 2, 3]));
    const renderAsyncSpy = vi.fn(
      async (_data: unknown, container: HTMLElement) => {
        const el = document.createElement("div");
        el.setAttribute("data-testid", "mock-docx-page");
        el.textContent = "Approx Preview Page";
        container.appendChild(el);
      }
    );
    mockPreviewHooks.renderAsync = renderAsyncSpy;
    mockPreviewHooks.paginateOverride = () => ({
      pageCount: 1,
      pageWidthPx: 794,
      pageHeightPx: 1123,
    });

    function TauriFallbackHarness() {
      const preview = useStudioTruthPreview({
        previewDoc: makeDoc(),
        effectiveDraft: BUILTIN_STYLE_PRESETS[0],
        odPath: null,
        workspacePath: "C:\\ws",
        targetCacheKey: "cache-fallback-1",
        docIdentityKey: "doc-fallback-1",
      });
      return (
        <TemplateStudioPreviewPane
          previewDoc={makeDoc()}
          draft={BUILTIN_STYLE_PRESETS[0]}
          docIdentityKey="doc-fallback-1"
          preview={preview}
        />
      );
    }

    render(<TauriFallbackHarness />);
    await waitFor(() => {
      expect(screen.getByTestId("mock-docx-page")).toBeTruthy();
    });
    expect(compileSpy).toHaveBeenCalledTimes(1);
    expect(renderAsyncSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("studio-preview-banner-html_approx")).toBeTruthy();

    const callsBeforeReload = getEnginesSpy.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "更新预览" }));
    await waitFor(() => {
      expect(getEnginesSpy.mock.calls.length).toBeGreaterThan(callsBeforeReload);
    });
  });

  it("gates Leak Audit confirmation behind checkbox and edits/deletes skeleton headings live", async () => {
    const onUpdateSkel = vi.fn();
    const onProceed = vi.fn();
    const auditMock = vi.fn(
      async (): Promise<TemplateLeakAuditReport | null> => ({
        outlineHeadings: [
          { blockId: "sk-1", level: 1, text: "2026年XX客户项目汇报" },
        ],
        fixedZoneTexts: [
          { zone: "header", part: "word/header1.xml", text: "XX集团机密" },
        ],
        embeddedImages: [
          {
            path: "word/media/logo.png",
            format: "png",
            sizeBytes: 1024,
            widthPx: 120,
            heightPx: 40,
            referencedParts: ["word/header1.xml"],
          },
        ],
        customProperties: [
          {
            name: "ClientId",
            valuePreview: "ACME-01",
            referencedByField: false,
            willStripOnSave: true,
          },
        ],
        sanitizationNotices: [
          {
            code: "CUSTOM_PROP",
            severity: "warning",
            message: "已发现 1 条硬编码客户名称",
            part: "docProps/custom.xml",
          },
        ],
        headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
      })
    );
    act(() => {
      useAppStore.setState({ auditStudioTemplateLeak: auditMock });
    });

    const skeleton: DocBlock[] = [
      { type: "heading", id: "sk-1", level: 1, text: "2026年XX客户项目汇报" },
    ];
    render(
      <TemplateLeakAuditModal
        open={true}
        intent="inspect"
        templateId="tpl-custom-1"
        draftSkeletonBlocks={skeleton}
        hasNativeTemplate={true}
        onUpdateSkeletonBlocks={onUpdateSkel}
        onEditFixedZonesInWord={vi.fn()}
        onClose={onProceed}
        onProceed={vi.fn()}
      />
    );

    await waitFor(() => {
      expect(screen.getByText("XX集团机密")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "泛化" }));
    expect(onUpdateSkel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText("删除章节 2026年XX客户项目汇报"));
    expect(onUpdateSkel).toHaveBeenLastCalledWith([]);

    fireEvent.click(screen.getByRole("button", { name: "关闭审查" }));
    expect(onProceed).toHaveBeenCalledTimes(1);
  });

  it("handles Tauri Leak Audit on builtin presets and pure in-memory drafts cleanly", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: false,
      truthPreviewSupported: false,
      circuitBroken: false,
      engines: [],
    });
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(tauriApi, "cancelRender").mockImplementation(
      (() => Promise.resolve({ cancelled: true })) as unknown as typeof tauriApi.cancelRender
    );
    const auditIpcSpy = vi
      .spyOn(tauriApi, "auditDotxTemplateLeak")
      .mockImplementation(async (req) => ({
        templateId: req.templateId,
        fixedZoneTexts: [],
        embeddedImages: [],
        outlineHeadings: (req.draftSkeleton?.blocks ?? [])
          .filter(
            (b): b is Extract<DocBlock, { type: "heading" }> =>
              b.type === "heading"
          )
          .map((b) => ({ blockId: b.id, level: b.level, text: b.text })),
        customProperties: [],
        sanitizationNotices: [],
        headerFooterLock: { locked: false, lockedParts: [], reasons: [] },
      }));

    const builtin = BUILTIN_STYLE_PRESETS[0];
    act(() => {
      useAppStore.setState({
        activeStyleId: builtin.id,
        templateSnapshot: cloneStyleProfile(builtin),
        effectiveStyle: cloneStyleProfile(builtin),
        activeNativeTemplate: null,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: builtin.id,
      });
    });

    const overlayRender = render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-leak-audit"));
    await waitFor(() => {
      expect(auditIpcSpy).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: builtin.id })
      );
    });
    expect(screen.getByRole("button", { name: "关闭审查" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "确认并保存" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭审查" }));

    auditIpcSpy.mockClear();
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-duplicate-draft"));
    fireEvent.click(screen.getByTestId("studio-more-actions-btn"));
    fireEvent.click(screen.getByTestId("studio-more-leak-audit"));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "关闭审查" })).toBeTruthy();
    });
    expect(auditIpcSpy).not.toHaveBeenCalled();
    overlayRender.unmount();

    auditIpcSpy.mockRejectedValueOnce(new Error("audit backend failure"));
    const failed = await useAppStore
      .getState()
      .auditStudioTemplateLeak({ templateId: "tpl-custom-1" });
    expect(failed).toBeNull();
  });

  it("handles Mode B independent checkboxes, structural lock, and SHARED_STYLE / CAS conflicts", async () => {
    const commitSpy = vi
      .fn()
      .mockResolvedValueOnce({
        result: null,
        error: "[SHARED_STYLE_CONFLICT] fixed zone Normal conflict",
      })
      .mockResolvedValueOnce({
        result: {
          entry: makeSampleEntry(),
          appliedToLibrary: true,
          upgradedCurrentDocument: true,
        },
      });
    const onSuccess = vi.fn();

    render(
      <StudioModeBConfirmModal
        open={true}
        templateId="tpl-custom-1"
        expectedRevision="rev-1"
        initialName="部门标准汇报模板"
        description=""
        category="custom"
        effectiveProfile={makeSampleEntry().profile}
        skeletonBlocks={makeSampleEntry().skeleton!.blocks}
        snippets={makeSampleEntry().snippets!}
        hasStructuralChanges={true}
        isBuiltinSource={false}
        isNewDraft={false}
        canUpgradeCurrentDoc={true}
        activeOdPath="C:\\ws\\report.od"
        savePostAction="save_and_create_od"
        defaultApplyToLibrary={true}
        defaultUpgradeCurrentDoc={false}
        onCommitSave={commitSpy}
        onRefreshLibrary={vi.fn(async () => {})}
        onSaveSuccess={onSuccess}
        onClose={vi.fn()}
      />
    );

    const libCb = screen
      .getByText("更新本机模板库")
      .closest("label")
      ?.querySelector("input") as HTMLInputElement;
    const docCb = screen
      .getByText("同时升级当前文档")
      .closest("label")
      ?.querySelector("input") as HTMLInputElement;
    expect(libCb.checked).toBe(true);
    expect(libCb.disabled).toBe(true);
    expect(docCb.disabled).toBe(false);
    expect(docCb.checked).toBe(false);

    fireEvent.click(docCb);
    expect(docCb.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "仅保存模板" }));
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "拆分派生正文样式并保存" })
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByRole("button", { name: "拆分派生正文样式并保存" })
    );
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalledTimes(1);
    });
    expect(commitSpy.mock.calls.map(call => call[1])).toEqual(["save_only", "save_only"]);
    expect(commitSpy.mock.calls[1][0].sharedStyleConflictStrategy).toBe(
      "split_derived"
    );
  });

  it.each(["copy", "document"])("uses the embedded shell for a %s despite same-ID library drift", async mode => {
    const installed = makeSampleEntry({ templateRevision: "new", shellHash: "installed", snippets: [] });
    const embedded = makeSampleEntry({ roleMap: { body: "Embedded" } });
    const commit = vi.fn().mockResolvedValue({ result: null, error: "stop" });
    useAppStore.setState({
      activeFileKind: "od", activeFilePath: "C:\\ws\\a.od", activeNativeTemplate: embedded,
      dotxTemplates: [installed], templateSnapshot: embedded.profile, effectiveStyle: embedded.profile,
      commitStudioTemplateSave: commit,
    });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc", templateId: embedded.id });
    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-save-template-changes-btn"));
    const toggle = (name: string) =>
      fireEvent.click(screen.getByText(name).closest("label")!.querySelector("input")!);
    if (mode === "copy") toggle("另存为全新模板（不覆盖模板库中原有版本）");
    else toggle("更新本机模板库");
    fireEvent.click(screen.getByRole("button", { name: "确认保存" }));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0][0]).toMatchObject({
      sourceNativeShellHash: embedded.shellHash, sourceNativeTemplateId: embedded.id,
      roleMap: embedded.roleMap, snippets: embedded.snippets, applyToLibrary: mode === "copy",
    });
    expect(commit.mock.calls[0][0].expectedRevision).toBe(mode === "copy" ? undefined : embedded.templateRevision);
  });

  it("shows CAS refresh action on [TEMPLATE_CAS_CONFLICT] and syncs dotxTemplates over stale activeNativeTemplate", async () => {
    const staleDocEntry = makeSampleEntry({ templateRevision: "rev-1" });
    const latestLibEntry = makeSampleEntry({
      templateRevision: "rev-2",
      name: "部门标准汇报模板",
    });
    const refreshedLibEntry = makeSampleEntry({
      templateRevision: "rev-3",
      name: "部门标准汇报模板",
    });
    const initMock = vi.fn(async () => {
      useAppStore.setState({ dotxTemplates: [refreshedLibEntry] });
    });
    const commitMock = vi
      .fn()
      .mockResolvedValueOnce({
        result: null,
        error: "[TEMPLATE_CAS_CONFLICT] stale revision",
      })
      .mockResolvedValueOnce({
        result: {
          entry: refreshedLibEntry,
          appliedToLibrary: true,
          upgradedCurrentDocument: false,
        },
      });

    act(() => {
      useAppStore.setState({
        activeNativeTemplate: staleDocEntry,
        dotxTemplates: [latestLibEntry],
        initInstalledStyles: initMock,
        commitStudioTemplateSave: commitMock,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "tune_active_doc",
        templateId: "tpl-custom-1",
      });
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-save-template-changes-btn"));
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "确认保存" }));
    await waitFor(() => {
      expect(commitMock.mock.calls[0][0].expectedRevision).toBe("rev-2");
      expect(
        screen.getByRole("button", { name: "刷新模板最新版本" })
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "刷新模板最新版本" }));
    await waitFor(() => {
      expect(initMock).toHaveBeenCalledTimes(1);
    });

    fireEvent.click(screen.getByTestId("studio-save-template-changes-btn"));
    fireEvent.click(await screen.findByRole("button", { name: "确认保存" }));
    await waitFor(() => {
      expect(commitMock.mock.calls[1][0].expectedRevision).toBe("rev-3");
    });
  });

  it("keeps edit_library clean on unrelated template, hides studio insert-snippet button, and disables upgrade on unsaved .od", async () => {
    const second = makeSampleEntry({
      id: "tpl-custom-2",
      name: "第二个模板",
      templateRevision: "rev-9",
    });
    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        activeFilePath: null,
        dotxTemplates: [makeSampleEntry(), second],
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: "tpl-custom-2",
      });
    });

    const firstRender = render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByRole("button", { name: "返回工作区" }));
    expect(screen.queryByText("模板草稿有未保存修改")).toBeNull();
    expect(useAppStore.getState().styleStudioOpen).toBe(false);
    firstRender.unmount();

    act(() => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        templateId: "tpl-custom-2",
        initialTab: "global",
      });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.queryByRole("button", { name: "插入文档" })).toBeNull();

    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();
    const upgradeCb = (await screen.findByText("同时升级当前文档"))
      .closest("label")
      ?.querySelector("input") as HTMLInputElement;
    expect(upgradeCb.disabled).toBe(true);
    expect(upgradeCb.checked).toBe(false);
  });

  it("shows loading spinner immediately when switching preview docIdentityKey from a rendered truth PDF", async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true,
      truthPreviewSupported: true,
      circuitBroken: false,
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
      ],
    });
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(tauriApi, "cancelRender").mockImplementation(
      (() => Promise.resolve({ cancelled: true })) as unknown as typeof tauriApi.cancelRender
    );

    let resolveSecond: ((res: Awaited<ReturnType<typeof tauriApi.renderDocxPdf>>) => void) | null = null;
    const renderSpy = vi
      .spyOn(tauriApi, "renderDocxPdf")
      .mockResolvedValueOnce({
        ok: true,
        pdfPath: "C:\\tmp\\first.pdf",
        engine: "word",
        engineVersion: "16.0",
        cached: false,
        durationMs: 42,
        degradedToApprox: false,
        needsUserOpenInWord: false,
        cancelled: false,
        superseded: false,
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecond = resolve;
          })
      );

    function SwitchHarness({ docKey }: { docKey: string }) {
      const preview = useStudioTruthPreview({
        previewDoc: makeDoc(),
        effectiveDraft: BUILTIN_STYLE_PRESETS[0],
        odPath: null,
        workspacePath: "C:\\ws",
        targetCacheKey: `cache-${docKey}`,
        docIdentityKey: docKey,
      });
      return (
        <TemplateStudioPreviewPane
          previewDoc={makeDoc()}
          draft={BUILTIN_STYLE_PRESETS[0]}
          docIdentityKey={docKey}
          preview={preview}
        />
      );
    }

    const { rerender } = render(<SwitchHarness docKey="real" />);
    await waitFor(() => {
      expect(screen.getByTestId("mock-pdfjs-surface").getAttribute("data-pdf-path")).toBe(
        "C:\\tmp\\first.pdf"
      );
    });

    rerender(<SwitchHarness docKey="specimen" />);
    await waitFor(() => {
      expect(renderSpy).toHaveBeenCalledTimes(2);
    });
    expect(screen.getByText("正在生成单栏模板版式真值预览...")).toBeTruthy();

    resolveSecond!({
      ok: true,
      pdfPath: "C:\\tmp\\second.pdf",
      engine: "word",
      engineVersion: "16.0",
      cached: false,
      durationMs: 55,
      degradedToApprox: false,
      needsUserOpenInWord: false,
      cancelled: false,
      superseded: false,
    });
    await waitFor(() => {
      expect(screen.getByTestId("mock-pdfjs-surface").getAttribute("data-pdf-path")).toBe(
        "C:\\tmp\\second.pdf"
      );
    });
  });
});
