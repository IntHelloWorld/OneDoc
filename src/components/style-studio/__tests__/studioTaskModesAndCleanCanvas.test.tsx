// @vitest-environment happy-dom
import { forwardRef, useImperativeHandle } from "react";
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

const pdfMocks = vi.hoisted(() => ({
  scrollToBlockCalls: [] as Array<{ resetKey: string; blockId: string }>,
}));

vi.mock("../../pdf/PdfJsSurface", async () => {
  const React = await import("react");
  return {
    PdfJsSurface: forwardRef(function MockPdfJsSurface(
      props: {
        pdfPath: string | null;
        resetKey?: string;
        onFirstVisualReady?: () => void;
      },
      ref: React.ForwardedRef<{
        scrollToBlock: (blockId: string) => boolean;
        scrollToPage: () => boolean;
      }>
    ) {
      const resetKey = props.resetKey ?? "default";
      React.useEffect(() => {
        props.onFirstVisualReady?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [resetKey]);

      useImperativeHandle(ref, () => ({
        scrollToBlock: (blockId: string) => {
          pdfMocks.scrollToBlockCalls.push({ resetKey, blockId });
          return true;
        },
        scrollToPage: () => true,
      }));

      return <div data-testid={`mock-pdf-${resetKey}`} />;
    }),
  };
});

import * as tauriApi from "../../../lib/tauri";
import {
  BUILTIN_STYLE_PRESETS,
  cloneStyleProfile,
} from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DocDocument } from "../../../types/document";
import type {
  DotxTemplateEntry,
  StudioTemplateSaveRequest,
  StudioTemplateSaveResult,
} from "../../../types/style";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { StyleRoleMappingForm } from "../../common/StyleRoleMappingForm";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { chooseLegacyStudio } from "./helpers/legacyStudio";
import { formatStudioEngineBadge } from "../TemplateStudioPreviewPane";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeCustomEntry(
  id: string,
  name: string,
  opts: { native?: boolean; sourceKind?: string; withSlots?: boolean } = {}
): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = id;
  profile.name = name;
  profile.category = "custom";
  return {
    id,
    name,
    description: `${name} 描述`,
    category: "custom",
    shellHash: `hash-${id}`,
    templateRevision: `rev-${id}`,
    sourceKind: opts.sourceKind ?? (opts.native ? "dotx" : "onedoc_saved"),
    profile,
    roleMap: { body: "Normal" },
    fonts: ["宋体"],
    warnings: [],
    ...(opts.withSlots
      ? {
          slotMeta: {
            kind: "bodyTag",
            prefixFlow: "independentPage",
            suffixFlow: "inlineFlow",
            hasPrefix: true,
            hasSuffix: false,
            slotSectionIndex: 0,
          },
        }
      : {}),
    snippets: [
      {
        id: "snip-keep",
        title: "保留片段",
        description: "不得被覆盖丢失",
        blocks: [
          { type: "paragraph", id: "sn-p1", runs: [{ text: "保留条款" }] },
        ],
      },
    ],
  };
}

function makeActiveOdDoc(title = "项目实施报告"): DocDocument {
  return {
    id: "od-real-1",
    title,
    styleProfileId: BUILTIN_STYLE_PRESETS[0].id,
    updatedAt: "2026-12-10T00:00:00Z",
    blocks: [
      { type: "title", id: "real-title", text: "真实活跃文档标题" },
      { type: "heading", id: "real-h1", level: 1, text: "一、真实章节" },
      {
        type: "paragraph",
        id: "real-p1",
        runs: [{ text: "这是活跃文档真实正文段落，不可被样张替换。" }],
      },
    ],
  };
}

function assertCleanStudioCopy(container: HTMLElement) {
  const text = container.textContent ?? "";
  expect(text).not.toContain("·");
  expect(text).not.toMatch(/所见即所得|净版输出|快捷键\s*1\/2\/3/);
}

describe("E10-T01 Task-Mode Studio Shell, Switcher & Clean Canvas", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pdfMocks.scrollToBlockCalls.length = 0;
    resetModalStackForTests();
    window.innerWidth = 1440;
    useAppStore.setState(INITIAL_STORE_STATE, true);
  });

  afterEach(() => {
    vi.useRealTimers();
    window.innerWidth = 1024;
    cleanup();
    vi.restoreAllMocks();
    resetModalStackForTests();
    useAppStore.setState(INITIAL_STORE_STATE, true);
  });

  it("renders all 5 entry intents with accurate TopBar CTAs, canvas routing, and zero middle-dots or filler copy", async () => {
    const saved = makeCustomEntry("tpl-saved-1", "企业规范模板", { native: true });
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(false);

    // 1. A new session starts in the direct picker. Explicit zoning remains opt-in.
    act(() => {
      useAppStore.setState({ dotxTemplates: [saved] });
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
      });
    });
    const { container } = render(<TemplateStudioOverlay />);
    expect(screen.getByTestId("studio-direct-pick").textContent).toContain("选择 Word 文档");
    expect(screen.queryByTestId("studio-exemplar-empty-a")).toBeNull();
    chooseLegacyStudio();
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "模板库 / 新建"
    );
    expect(screen.getByTestId("studio-attach-exemplar-btn").textContent).toContain(
      "选择参考范文"
    );
    expect(screen.getByTestId("studio-primary-save-btn").textContent).toContain(
      "保存为新模板"
    );
    expect(screen.getByTestId("studio-exemplar-empty-a")).toBeTruthy();
    expect(screen.getByTestId("studio-empty-exemplar-pick-btn")).toBeTruthy();
    assertCleanStudioCopy(container);
    cleanup();

    // 2. With a file, the two-pane comparison is only mounted on request.
    act(() => {
      useAppStore.getState().openTemplateStudio({
        mode: "create_from_word",
        intent: "from_exemplar",
        sourceDocxPath: "C:\\ref\\exemplar.docx",
      });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.getByTestId<HTMLInputElement>("studio-direct-name").value).toBe("exemplar");
    expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull();
    chooseLegacyStudio();
    expect(screen.getByTestId("studio-attach-exemplar-btn").textContent).toContain(
      "更换参考范文"
    );
    expect(screen.getByTestId("studio-dual-compare-pane")).toBeTruthy();
    assertCleanStudioCopy(document.body);
    cleanup();

    // 3. browse_builtin -> StudioBeforeAfterPane (A 预设基准 | B 模板预览) + '另存为我的模板'
    act(() => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "browse_builtin",
        templateId: BUILTIN_STYLE_PRESETS[0].id,
      });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      `模板库 / ${BUILTIN_STYLE_PRESETS[0].name}`
    );
    expect(screen.getByTestId("studio-primary-save-btn").textContent).toContain(
      "另存为我的模板"
    );
    expect(screen.getByTestId("studio-attach-exemplar-btn").textContent).toContain(
      "挂接参考范文"
    );
    expect(screen.getByTestId("studio-before-after-col-a").textContent).toContain(
      "A 预设基准"
    );
    expect(screen.getByTestId("studio-before-after-col-b").textContent).toContain(
      "B 模板预览"
    );
    assertCleanStudioCopy(document.body);
    cleanup();

    // 4. edit_saved_template -> single preview pane, '挂接参考范文' transitions to attach_exemplar
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(
      async () => {}
    );
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
    });
    vi.spyOn(tauriApi, "alignAttachedExemplar").mockResolvedValueOnce({
      status: "partial", summary: "请核对原有设置", shellHashMatched: false, preservedOverrideCount: 0,
    });
    vi.spyOn(tauriApi, "pickStudioCompareSourceFile").mockResolvedValueOnce(
      "C:\\ref\\attached.docx"
    );
    act(() => {
      useAppStore.setState({ dotxTemplates: [saved] });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: saved.id,
      });
    });
    render(<TemplateStudioOverlay />);
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toContain(
      "模板库 / 企业规范模板"
    );
    expect(screen.getByTestId("studio-primary-save-btn").textContent).toContain(
      "保存模板"
    );
    expect(screen.queryByTestId("studio-before-after-pane")).toBeNull();
    expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull();

    fireEvent.click(screen.getByTestId("studio-attach-exemplar-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("studio-dual-compare-pane")).toBeTruthy();
    });
    expect(screen.getByTestId("studio-attach-exemplar-btn").textContent).toContain(
      "更换参考范文"
    );
  });

  it("renders real activeDoc in tune_active_doc (never specimen), supports [对比修改前], initial anchor scroll, and [转入编辑模板母版]", () => {
    const realDoc = makeActiveOdDoc("年度经营分析");
    const saved = makeCustomEntry("tpl-master-1", "经营分析母版");
    const scrollIntoViewMock = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        activeFileName: "年度经营分析.od",
        activeFilePath: "C:\\ws\\年度经营分析.od",
        document: realDoc,
        selectedBlockIds: ["real-h1"],
        dotxTemplates: [saved],
        templateSnapshot: cloneStyleProfile(saved.profile),
        effectiveStyle: cloneStyleProfile(saved.profile),
      });
      useAppStore.getState().openTemplateStudio({
        mode: "tune_active_doc",
      });
    });

    render(<TemplateStudioOverlay />);
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "当前文档"
    );
    expect(screen.queryByRole("tab", { name: "合成样张" })).toBeNull();
    expect(screen.queryByTestId("studio-vertical-track-rail")).toBeNull();
    expect(screen.queryByTestId("studio-track-collapsed-bar")).toBeNull();
    expect(screen.getByText("真实活跃文档标题")).toBeTruthy();
    expect(
      screen.getByText("这是活跃文档真实正文段落，不可被样张替换。")
    ).toBeTruthy();
    expect(screen.queryByText("企业数字化转型调研报告")).toBeNull();
    expect(scrollIntoViewMock).toHaveBeenCalled();

    // Toggle [对比修改前] -> renders StudioBeforeAfterPane (A 修改前 | B 修改后)
    fireEvent.click(screen.getByTestId("studio-compare-before-btn"));
    expect(screen.getByTestId("studio-before-after-col-a").textContent).toContain(
      "A 修改前"
    );
    expect(screen.getByTestId("studio-before-after-col-b").textContent).toContain(
      "B 修改后"
    );

    // Responsive < 1280px degradation on StudioBeforeAfterPane
    act(() => {
      window.innerWidth = 1100;
      window.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByTestId("studio-before-after-toggle-btn")).toBeTruthy();
    expect(screen.queryByTestId("studio-before-after-col-a")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-before-after-tab-a"));
    expect(screen.getByTestId("studio-before-after-col-a")).toBeTruthy();

    // [转入编辑模板母版] exits tune_active_doc and opens saved master template
    fireEvent.click(screen.getByTestId("studio-switch-to-master-btn"));
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "模板库 / 经营分析母版"
    );
    expect(screen.getByTestId("studio-primary-save-btn").textContent).toContain(
      "保存模板"
    );
  });

  it("protects dirty draft in TemplateSwitcherPopover and supports search, duplicate, rename, delete, export, and reload-diff in TemplateLibraryManagerModal", async () => {
    const customA = makeCustomEntry("tpl-a", "公文模板 A", { native: true });
    const customB = makeCustomEntry("tpl-b", "学术模板 B");
    const commitMock = vi.fn(
      async (
        req: StudioTemplateSaveRequest
      ): Promise<{ result: StudioTemplateSaveResult; error?: undefined }> => ({
        result: {
          entry: makeCustomEntry(req.templateId ?? "tpl-new-copy", req.name),
          appliedToLibrary: true,
          upgradedCurrentDocument: false,
          headerFooterLocked: false,
          splitRoles: [],
          warnings: [],
        },
      })
    );
    const deleteMock = vi.fn(async () => true);
    const exportMock = vi.fn(async () => "C:\\out\\a.odtpl");
    const reloadMock = vi.fn(async () => null);
    const importMock = vi.fn(async () => null);

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        activeFileName: "工作简报.od",
        document: makeActiveOdDoc("工作简报"),
        dotxTemplates: [customA, customB],
        activeEditCopySession: {
          sessionId: "sess-edit-a",
          templateId: "tpl-a",
          templateName: "公文模板 A",
          baseShellHash: "hash-tpl-a",
          editCopyPath: "C:\\tmp\\a.docx",
          initialFileSha256: "abc",
          initialMtimeMs: 1,
        },
        commitStudioTemplateSave: commitMock,
        deleteDotxTemplateItem: deleteMock,
        exportStudioOdtplTemplate: exportMock,
        reloadDotxEditCopySession: reloadMock,
        importDotxTemplateDialog: importMock,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: "tpl-a",
      });
    });

    render(<TemplateStudioOverlay />);

    // Modify draft -> dirty guard activates
    fireEvent.change(screen.getByDisplayValue("公文模板 A"), {
      target: { value: "公文模板 A-草稿修改" },
    });
    expect(screen.getByTestId("studio-dirty-badge")).toBeTruthy();

    // Open Switcher -> filter -> dirty guard blocks accidental switch, then confirms
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.change(screen.getByTestId("studio-switcher-search-input"), {
      target: { value: "学术" },
    });
    expect(screen.queryByTestId("studio-switcher-item-tpl-a")).toBeNull();
    fireEvent.click(screen.getByTestId("studio-switcher-item-tpl-b"));
    expect(screen.getByTestId("studio-switcher-dirty-guard").textContent).toContain(
      "当前草稿有未保存修改，切换将放弃未保存更改"
    );
    fireEvent.click(screen.getByTestId("studio-switcher-dirty-cancel"));
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toContain(
      "公文模板 A-草稿修改"
    );

    fireEvent.click(screen.getByTestId("studio-switcher-item-tpl-b"));
    fireEvent.click(screen.getByTestId("studio-switcher-dirty-confirm"));
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "模板库 / 学术模板 B"
    );

    // Open TemplateLibraryManagerModal
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
    const modal = screen.getByTestId("template-library-manager-modal");
    assertCleanStudioCopy(modal);

    // Reload diff button shown for activeEditCopySession template
    fireEvent.click(within(modal).getByTestId("studio-library-reload-diff-tpl-a"));
    await waitFor(() => expect(reloadMock).toHaveBeenCalledTimes(1));

    // Import & Export
    fireEvent.click(within(modal).getByTestId("studio-library-import-btn"));
    await waitFor(() => expect(importMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        (within(modal).getByTestId("studio-library-export-tpl-a") as HTMLButtonElement)
          .disabled
      ).toBe(false)
    );
    fireEvent.click(within(modal).getByTestId("studio-library-export-tpl-a"));
    await waitFor(() => {
      expect(exportMock).toHaveBeenCalledWith(
        expect.objectContaining({ templateId: "tpl-a" })
      );
    });

    // Duplicate
    fireEvent.click(within(modal).getByTestId("studio-library-duplicate-tpl-b"));
    await waitFor(() => expect(commitMock).toHaveBeenCalledTimes(1));

    // Inline Rename on active tpl-b syncs TopBar object pill
    fireEvent.click(within(modal).getByTestId("studio-library-rename-tpl-b"));
    fireEvent.change(within(modal).getByTestId("studio-library-rename-input-tpl-b"), {
      target: { value: "学术模板 B-新版" },
    });
    fireEvent.click(within(modal).getByTestId("studio-library-rename-save-tpl-b"));
    await waitFor(() => {
      expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
        "模板库 / 学术模板 B-新版"
      );
    });

    // Inline Delete confirm
    fireEvent.click(within(modal).getByTestId("studio-library-delete-tpl-a"));
    fireEvent.click(within(modal).getByTestId("studio-library-delete-confirm-tpl-a"));
    await waitFor(() => expect(deleteMock).toHaveBeenCalledWith({
      templateId: "tpl-a", expectedRevision: customA.templateRevision,
    }));
  });

  it("embeds collapsed StudioOutlineSkeletonSection in PageAndHeaderTab (hidden in tune_active_doc) and preserves snippets on save", async () => {
    const savedWithSnippets = makeCustomEntry("tpl-snip-keep", "含常用条款模板");
    const commitMock = vi.fn(
      async (
        req: StudioTemplateSaveRequest
      ): Promise<{ result: StudioTemplateSaveResult; error?: undefined }> => ({
        result: {
          entry: makeCustomEntry("tpl-snip-keep", req.name),
          appliedToLibrary: true,
          upgradedCurrentDocument: false,
          headerFooterLocked: false,
          splitRoles: [],
          warnings: [],
        },
      })
    );
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(false);

    act(() => {
      useAppStore.setState({
        activeFileKind: "od",
        document: makeActiveOdDoc(),
        dotxTemplates: [savedWithSnippets],
        commitStudioTemplateSave: commitMock,
      });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: "tpl-snip-keep",
        initialTab: "global",
      });
    });

    render(<TemplateStudioOverlay />);
    fireEvent.click(screen.getByTestId("studio-accordion-page-btn"));
    // Collapsed by default, forbids snippet editor UI
    expect(screen.getByTestId("studio-outline-skeleton-section")).toBeTruthy();
    expect(screen.queryByTestId("studio-outline-add-h1")).toBeNull();
    expect(screen.queryByText(/常用内容片段/)).toBeNull();

    fireEvent.click(screen.getByTestId("studio-outline-skeleton-toggle"));
    fireEvent.click(screen.getByTestId("studio-outline-extract-btn"));
    expect(screen.getByTestId("studio-outline-extract-warning").textContent).toContain(
      "自动过滤正文与图片等非标题区块"
    );

    // Saving silently routes to Mode B Confirm without opening leak audit modal and preserves snippets
    fireEvent.click(screen.getByTestId("studio-primary-save-btn"));
    expect(screen.queryByTestId("template-leak-audit-modal")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "仅保存模板" }));
    await waitFor(() => expect(commitMock).toHaveBeenCalledTimes(1));
    expect(commitMock.mock.calls[0]?.[0]?.snippets).toHaveLength(1);
    expect(commitMock.mock.calls[0]?.[0]?.snippets?.[0]?.id).toBe("snip-keep");
  });

  it("pins tuning previews and story locks to the open document when an installed template has drifted", async () => {
    const installed = makeCustomEntry("same-id", "Installed", { native: true });
    const embedded = { ...installed, shellHash: "embedded", templateRevision: "revision-a" };
    const path = "C:\\ws\\embedded.od";
    const engine = { kind: "word" as const, displayName: "Word", isTruthGrade: true, isDefaultDocxHost: true };
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(() => {});
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true, engines: [engine], activeEngine: engine, truthPreviewSupported: true, circuitBroken: false,
    });
    const audit = vi.spyOn(tauriApi, "auditDotxTemplateLeak").mockResolvedValue({
      fixedZoneTexts: [], embeddedImages: [], outlineHeadings: [], customProperties: [], sanitizationNotices: [],
      headerFooterLock: { locked: true, lockedParts: ["header1.xml"], reasons: ["drawing"] },
    });
    const renderPdf = vi.spyOn(tauriApi, "renderDocxPdf").mockResolvedValue({
      ok: true, pdfPath: "a.pdf", cached: true, engine: "word", pages: 1, durationMs: 1,
    });
    useAppStore.setState({
      activeFileKind: "od", activeFileName: "embedded.od", activeFilePath: path, activeStyleId: embedded.id,
      dotxTemplates: [installed], activeNativeTemplate: embedded, document: makeActiveOdDoc("Local"),
      templateSnapshot: embedded.profile, effectiveStyle: embedded.profile,
    });
    useAppStore.getState().openTemplateStudio({ mode: "tune_active_doc" });
    render(<TemplateStudioOverlay />);
    await waitFor(() => expect(renderPdf).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("studio-compare-before-btn"));
    await waitFor(() => expect(renderPdf).toHaveBeenCalledTimes(3));
    for (const [request] of renderPdf.mock.calls) {
      expect(request).toMatchObject({ odPath: path, nativeTemplateId: embedded.id, nativeShellHash: "embedded" });
    }
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ sourceOdPath: path, expectedShellHash: "embedded" }));
  });

  it("keeps both native before/after results until explicit refresh and updates just the edited column", async () => {
    vi.useFakeTimers();
    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(
      async () => {}
    );
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: true,
      engines: [
        {
          kind: "word",
          displayName: "Microsoft Word",
          version: "16.0",
          isTruthGrade: true,
          isDefaultDocxHost: true,
        },
      ],
      activeEngine: {
        kind: "word",
        displayName: "Microsoft Word",
        version: "16.0",
        isTruthGrade: true,
        isDefaultDocxHost: true,
      },
      truthPreviewSupported: true,
      circuitBroken: false,
    });
    let seq = 0;
    const renderDocxSpy = vi
      .spyOn(tauriApi, "renderDocxPdf")
      .mockImplementation(async (req) => {
        seq += 1;
        return {
          ok: true,
          pdfPath: `C:\\tmp\\${req.docKey}-${seq}.pdf`,
          cached: false,
          engine: "word",
          pages: 2,
          durationMs: 25,
        };
      });

    act(() => {
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "browse_builtin",
        templateId: BUILTIN_STYLE_PRESETS[0].id,
      });
    });

    render(<TemplateStudioOverlay />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    const initialBeforeCalls = renderDocxSpy.mock.calls.filter(
      (c) => c[0]?.docKey === "studio-preview-before"
    ).length;
    const initialAfterCalls = renderDocxSpy.mock.calls.filter(
      (c) => c[0]?.docKey === "studio-preview"
    ).length;
    expect(initialBeforeCalls).toBe(1);
    expect(initialAfterCalls).toBe(1);

    const fontSizeInput = screen.getByTestId("studio-quick-body-size");
    fireEvent.change(fontSizeInput, { target: { value: "15" } });

    await act(async () => {
      vi.advanceTimersByTime(1000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(renderDocxSpy).toHaveBeenCalledTimes(2);
    expect(screen.getByText("待更新")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByTestId("studio-refresh-preview"));
      await Promise.resolve();
    });
    const afterEdits = renderDocxSpy.mock.calls.filter(
      (c) => c[0]?.docKey === "studio-preview"
    );
    const beforeEdits = renderDocxSpy.mock.calls.filter(
      (c) => c[0]?.docKey === "studio-preview-before"
    );
    expect(afterEdits).toHaveLength(2);
    expect(beforeEdits).toHaveLength(1);
    expect(afterEdits.at(-1)?.[0]?.style?.typography.body.sizePt).toBe(15);
    expect(beforeEdits.at(-1)?.[0]?.style?.typography.body.sizePt).toBe(
      BUILTIN_STYLE_PRESETS[0].typography.body.sizePt
    );
    vi.useRealTimers();
  });

  it("applies isNativeShellTemplateEntry strictly to external_dotx/dotx/slot templates and clears stale compareSourcePath across template switches", async () => {
    const pureSaved = makeCustomEntry("tpl-pure-saved", "纯OneDoc模板", {
      sourceKind: "onedoc_saved",
    });
    const externalDotx = makeCustomEntry("tpl-ext-dotx", "外部母版.dotx", {
      sourceKind: "external_dotx",
      withSlots: true,
    });
    externalDotx.shellHash = "";

    vi.spyOn(tauriApi, "isTauriRuntime").mockReturnValue(true);
    vi.spyOn(tauriApi, "subscribeRenderProgress").mockResolvedValue(
      async () => {}
    );
    vi.spyOn(tauriApi, "getRenderEngines").mockResolvedValue({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
    });
    vi.spyOn(tauriApi, "alignAttachedExemplar").mockResolvedValueOnce({
      status: "partial", summary: "请核对原有设置", shellHashMatched: false, preservedOverrideCount: 0,
    });
    vi.spyOn(tauriApi, "pickStudioCompareSourceFile").mockResolvedValueOnce(
      "C:\\ref\\visual-a.docx"
    );

    act(() => {
      useAppStore.setState({ dotxTemplates: [pureSaved, externalDotx] });
      useAppStore.getState().openTemplateStudio({
        mode: "edit_library",
        intent: "edit_saved_template",
        templateId: pureSaved.id,
      });
    });

    render(<TemplateStudioOverlay />);
    // Pure saved template with non-empty shellHash MUST NOT show native lock icon
    expect(screen.queryByLabelText("Word 原生母版壳体")).toBeNull();

    // Switcher & Library Manager show lock ONLY for external_dotx (1 item), NOT onedoc_saved
    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    expect(
      within(
        screen.getByTestId("studio-switcher-item-tpl-pure-saved")
      ).queryByLabelText("Word 原生母版壳体")
    ).toBeNull();
    expect(
      within(
        screen.getByTestId("studio-switcher-item-tpl-ext-dotx")
      ).getByLabelText("Word 原生母版壳体")
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("studio-open-library-manager-btn"));
    const modal = screen.getByTestId("template-library-manager-modal");
    expect(
      within(modal)
        .getByTestId("studio-library-row-tpl-pure-saved")
        .querySelector('[aria-label="Word 原生母版壳体"]')
    ).toBeNull();
    expect(
      within(modal)
        .getByTestId("studio-library-row-tpl-ext-dotx")
        .querySelector('[aria-label="Word 原生母版壳体"]')
    ).toBeTruthy();
    fireEvent.click(within(modal).getByLabelText("关闭模板库管理"));

    // Attach visual compare docx on tpl-pure-saved, then switch to tpl-ext-dotx -> compareSourcePath MUST reset
    fireEvent.click(screen.getByTestId("studio-attach-exemplar-btn"));
    await waitFor(() => {
      expect(screen.getByTestId("studio-dual-compare-pane")).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId("studio-template-switcher-btn"));
    fireEvent.click(screen.getByTestId("studio-switcher-item-tpl-ext-dotx"));
    expect(screen.queryByTestId("studio-dual-compare-pane")).toBeNull();
    expect(screen.getByTestId("studio-object-identity-pill").textContent).toBe(
      "模板库 / 外部母版.dotx"
    );
  });

  it("formats Studio engine badge labels without middle-dot separators", () => {
    const badges = [
      formatStudioEngineBadge({ engineTier: "html_approx" }),
      formatStudioEngineBadge({
        engineTier: "word_truth",
        engine: "word",
        engineVersion: "16.0",
        cached: true,
      }),
      formatStudioEngineBadge({
        engineTier: "word_truth",
        engine: "word",
        engineVersion: "16.0",
        durationMs: 1200,
      }),
      formatStudioEngineBadge({
        engineTier: "word_truth",
        engine: "wps",
      }),
    ];

    expect(badges).toEqual([
      "HTML 近似预览",
      "Word 16（缓存命中）",
      "Word 16（1.2s）",
      "WPS",
    ]);
    for (const label of badges) {
      expect(label).not.toContain("·");
    }
  });

  it("renders StyleRoleMappingForm cluster metadata without middle-dot separators", () => {
    const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
    const { container } = render(
      <StyleRoleMappingForm
        analysis={{
          profile,
          summary: ["主题字体：标题中文 黑体，正文中文 宋体，西文 Times New Roman"],
          warnings: [],
          clusters: [
            {
              clusterId: "c1",
              suggestedRole: "h1",
              confidence: 0.92,
              paragraphCount: 4,
              sampleTexts: ["第一章 绪论"],
              spec: profile.typography.h1,
            },
          ],
        }}
        roleSelections={{}}
        onChangeRole={() => {}}
        onResetSuggestions={() => {}}
      />
    );

    assertCleanStudioCopy(container);
    expect(container.textContent).toContain(`${profile.typography.h1.sizePt}pt`);
  });
});
