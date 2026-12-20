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

const studioMocks = vi.hoisted(() => ({
  inspectFixedZoneTextView: vi.fn(),
}));

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: () => true,
  };
});

vi.mock("../../../lib/tauri/studioApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/studioApi")>();
  return {
    ...actual,
    inspectFixedZoneTextView: studioMocks.inspectFixedZoneTextView,
    openStudioDraftSession: async (req: {templateId: string; expectedShellHash: string}) => ({
      templateId: req.templateId, templateRevision: "rev-1", shellHash: req.expectedShellHash,
      sessionId: "library", draftDocKey: "lib", fieldRevision: 0,
    }),
    closeStudioDraftSession: async () => true,
  };
});

vi.mock("../../../lib/tauri/renderApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/renderApi")>();
  return {
    ...actual,
    subscribeRenderProgress: vi.fn(async () => () => {}),
    getRenderEngines: vi.fn(async () => ({
      available: false,
      engines: [],
      truthPreviewSupported: false,
      circuitBroken: false,
    })),
    cancelRenderJob: vi.fn(async () => ({
      docKey: "studio-preview",
      cancelledQueued: false,
      cancelledActive: false,
    })),
  };
});

vi.mock("../../pdf/PdfJsSurface", () => ({
  PdfJsSurface: () => <div data-testid="mock-pdf-surface" />,
}));

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DotxTemplateEntry, TemplateReloadDiff } from "../../../types/style";
import { CanvasBanners } from "../../canvas/CanvasBanners";
import { FixedZonePreviewBand } from "../../canvas/FixedZonePreviewBand";
import { InsertToolbar } from "../../preview/SectionChrome";
import { FileTreeSidebar } from "../../sidebar/FileTreeSidebar";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { FixedZoneReloadDiffModal } from "../FixedZoneReloadDiffModal";
import { SaveAsTemplateModal } from "../SaveAsTemplateModal";
import { PageAndHeaderTab } from "../PageAndHeaderTab";
import { TemplateStudioOverlay } from "../TemplateStudioOverlay";
import { TemplateUpgradeDiffModal } from "../TemplateUpgradeDiffModal";

const INITIAL_STORE_STATE = useAppStore.getState();

function makeTemplateEntry(withContent = true): DotxTemplateEntry {
  const profile = cloneStyleProfile(BUILTIN_STYLE_PRESETS[0]);
  profile.id = "tpl-ui-gov";
  profile.name = "政务发文母版";
  profile.category = "gov";
  return {
    id: profile.id,
    name: "政务发文母版",
    description: "带红头固定区",
    category: "gov",
    shellHash: "hash-ui-v1",
    sourceKind: "external_dotx",
    profile,
    roleMap: { body: "Normal", h1: "Heading1" },
    fonts: ["仿宋"],
    warnings: [],
    slotMeta: {
      kind: "bodyTag",
      prefixFlow: "independentPage",
      suffixFlow: "inlineFlow",
      hasPrefix: true,
      hasSuffix: true,
      slotSectionIndex: 0,
    },
    fields: [
      {
        key: "doc_no",
        label: "发文字号",
        sourceKind: "customToken",
        locations: ["prefixBody"],
        required: true,
      },
    ],
    ...(withContent
      ? {
          skeleton: {
            version: 1,
            blocks: [{ type: "title", id: "sk-1", text: "通知标题" }],
          },
          snippets: [
            {
              id: "snip-1",
              title: "落款说明条款",
              description: "标准落款提示",
              blocks: [
                {
                  type: "paragraph",
                  id: "p-s1",
                  runs: [{ text: "请按期反馈落实情况。" }],
                },
              ],
            },
          ],
        }
      : {}),
  };
}

function assertNoLeakedInternalTerms(root: HTMLElement) {
  const text = root.textContent ?? "";
  expect(text).not.toMatch(/\b(prefix|suffix|skeleton|snippets?)\b|骨架/i);
}

describe("E04-T05 Template Reuse Loop UI & terminology constraints", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetModalStackForTests();
    useAppStore.setState(INITIAL_STORE_STATE, true);
  });

  afterEach(() => {
    cleanup();
    resetModalStackForTests();
  });

  it("renders TemplateUpgradeDiffModal cleanly without leaking internal schema terms", async () => {
    const entryV1 = makeTemplateEntry();
    const entryV2 = makeTemplateEntry();
    entryV2.shellHash = "hash-ui-v2";
    entryV2.profile.typography.body.sizePt = 13;

    const diff: TemplateReloadDiff = {
      sessionId: "sess-ui-1",
      candidateToken: "tok-ui-1",
      templateId: entryV1.id,
      baseShellHash: "hash-ui-v1",
      candidateShellHash: "hash-ui-v2",
      prefixChanged: true,
      suffixChanged: false,
      slotKindBefore: "bodyTag",
      slotKindAfter: "bodyTag",
      prefixFlowBefore: "independentPage",
      prefixFlowAfter: "independentPage",
      styleChanged: true,
      styleDiffSummary: ["正文字号变更"],
      fieldDiff: {
        added: [
          {
            key: "issuer",
            label: "签发机关",
            sourceKind: "customToken",
            locations: ["prefixBody"],
            required: false,
          },
        ],
        removed: [],
        modified: [],
        affectedFilledKeys: [],
      },
      skeletonChanged: true,
      snippetsChanged: true,
      warnings: [],
      candidateEntry: entryV2,
    };

    const confirmSpy = vi.fn(async () => null);
    const cancelSpy = vi.fn(async () => {});
    act(() => {
      useAppStore.setState({
        templateSnapshot: cloneStyleProfile(entryV1.profile),
        docOverrides: { "/typography/body/sizePt": 11 },
        pendingTemplateReloadDiff: diff,
        confirmDotxUpgradeDiff: confirmSpy,
        cancelPendingTemplateReload: cancelSpy,
      });
    });

    render(<TemplateUpgradeDiffModal />);
    const dialog = screen.getByTestId("template-upgrade-diff-modal");
    assertNoLeakedInternalTerms(dialog);
    expect(dialog.textContent).toContain("Word 原生固定区");
    expect(dialog.textContent).toContain("OneDoc 可编辑正文");
    expect(dialog.textContent).toContain("文档字段");
    expect(dialog.textContent).toContain("新建时的初始内容");
    expect(dialog.textContent).toContain("常用内容");
    expect(dialog.textContent).toContain("签发机关");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "确认升级模板" }));
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取消升级" }));
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it("renders SaveAsTemplateModal with privacy-safe defaults and strips customer prose/images before export", () => {
    const entry = makeTemplateEntry();
    const saveSpy = vi.fn(async () => null);
    act(() => {
      useAppStore.setState({
        saveAsTemplateModalOpen: true,
        activeNativeTemplate: entry,
        templateSnapshot: cloneStyleProfile(entry.profile),
        effectiveStyle: cloneStyleProfile(entry.profile),
        activeFileKind: "od",
        activeFilePath: "C:\\ws\\secret.od",
        saveCurrentDocAsDotxTemplate: saveSpy,
        document: {
          id: "doc-priv",
          title: "客户保密方案",
          styleProfileId: entry.id,
          updatedAt: "2026-12-06T12:00:00.000Z",
          blocks: [
            { type: "title", id: "t1", text: "项目建设方案" },
            { type: "heading", id: "h1", level: 1, text: "一、项目背景" },
            {
              type: "paragraph",
              id: "p1",
              runs: [{ text: "机密报价 999 万元，切勿外泄。" }],
            },
            { type: "image", id: "img1", src: "assets/logo.png", alt: "客户Logo" },
          ],
          fields: { doc_no: "CONFIDENTIAL-2026" },
        },
      });
    });

    render(<SaveAsTemplateModal />);
    const modal = screen.getByTestId("save-as-template-modal");
    assertNoLeakedInternalTerms(modal);
    expect(modal.textContent).toContain("已剥离 1 项已填字段值");
    expect(modal.textContent).toContain("自动跳过 1 个图片区块");
    // Default outline mode hides paragraph prose
    expect(modal.textContent).not.toContain("机密报价");

    fireEvent.click(screen.getByRole("button", { name: /保存为模板/ }));
    expect(saveSpy).toHaveBeenCalledTimes(1);
    const req = (saveSpy.mock.calls as unknown[][])[0][0] as import("../../../types/style").SaveAsTemplateRequest;
    expect(screen.queryByText("测试主标题")).toBeNull();
    expect(req.includeSkeletonBlocks?.map((b) => b.type)).toEqual(["heading"]);
    expect(req.includeSnippets).toHaveLength(1);
  });

  it("requires a fresh selection when a library master changes before New", async () => {
    const master = { ...makeTemplateEntry(false), sourceKind: "direct_master", templateRevision: "master-1" };
    const writing = { ...master, sourceKind: "direct_writing", templateRevision: "writing-1" };
    const create = vi.fn(async () => true);
    useAppStore.setState({
      workspacePath: "C:/ws", dotxTemplates: [master], activeNativeTemplate: writing, createNewDocumentFile: create,
    });
    render(<FileTreeSidebar />);
    fireEvent.click(screen.getByTitle("新建文档"));
    const select = screen.getByLabelText("选择新建模板");
    expect(select.textContent).toContain("默认内置样式");
    expect(select.textContent).toContain("含可编辑全文");
    fireEvent.change(select, { target: { value: master.id } });
    const input = screen.getByPlaceholderText("输入文档名称...");
    fireEvent.change(input, { target: { value: "Letter" } });
    const newer = { ...master, templateRevision: "master-2" };
    act(() => useAppStore.setState({ dotxTemplates: [newer] }));
    expect(select.textContent).toContain("模板已变更");
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: newer.id } });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    expect(create).toHaveBeenCalledWith("Letter", "od", { templateId: newer.id, nativeEntry: newer });
    await waitFor(() => expect(screen.queryByLabelText("选择新建模板")).toBeNull());
  });

  it("renders PageAndHeaderTab StudioOutlineSkeletonSection, FileTreeSidebar template picker, FixedZonePreviewBand, CanvasBanners, and InsertToolbar snippets", () => {
    const entry = makeTemplateEntry();
    const startEditSpy = vi.fn(async () => null);
    const reloadSpy = vi.fn(async () => null);
    const cancelSpy = vi.fn(async () => {});
    const createSpy = vi.fn(async () => true);
    const insertSnippetSpy = vi.fn();
    const changeSkeletonSpy = vi.fn();

    act(() => {
      useAppStore.setState({
        workspacePath: "C:\\ws",
        dotxTemplates: [entry],
        activeNativeTemplate: entry,
        activeEditCopySession: {
          sessionId: "sess-open-1",
          templateId: entry.id,
          templateName: entry.name,
          baseShellHash: entry.shellHash,
          editCopyPath: "C:\\AppData\\template-edits\\sess-open-1.docx",
          initialFileSha256: "deadbeef0001",
          initialMtimeMs: 1700000000000,
        },
        createNewDocumentFile: createSpy,
        startEditDotxInWord: startEditSpy,
        reloadDotxEditCopySession: reloadSpy,
        cancelActiveEditCopySession: cancelSpy,
      });
    });

    const { container } = render(
      <div>
        <PageAndHeaderTab
          draft={entry.profile}
          onChangeDraft={vi.fn()}
          showOutlineSkeleton={true}
          skeletonBlocks={entry.skeleton?.blocks ?? []}
          onChangeSkeletonBlocks={changeSkeletonSpy}
        />
        <FileTreeSidebar />
        <FixedZonePreviewBand
          position="prefix"
          nativeTemplate={entry}
          truthState={null}
          isDesktopRuntime={true}
          hasActiveEditCopySession={true}
          onOpenDocxPreview={() => {}}
          onEditFixedZones={() => void startEditSpy()}
          onReloadEditCopy={() => void reloadSpy()}
        />
        <CanvasBanners
          odCorruptError={null}
          viewMode="preview"
          onSwitchToSource={() => {}}
          pendingOdRecoveryDraft={null}
          onDiscardRecoveryDraft={() => {}}
          onRestoreRecoveryDraft={() => {}}
          templateUpgradeBanner={null}
          onDismissTemplateUpgrade={() => {}}
          onSyncUpgradedTemplate={() => {}}
          showUninstalledTemplateBanner={false}
          templateSnapshot={entry.profile}
          installingEmbedded={false}
          onInstallEmbeddedTemplate={() => {}}
          onDismissEmbeddedBanner={() => {}}
          activeEditCopySession={useAppStore.getState().activeEditCopySession}
          onReloadEditCopy={() => void reloadSpy()}
          onCancelEditCopy={() => void cancelSpy()}
        />
        <InsertToolbar
          manualImageOpen={false}
          manualImageSrc=""
          snippets={entry.snippets}
          onInsertParagraph={() => {}}
          onInsertImage={() => {}}
          onInsertToc={() => {}}
          onInsertSectionBreak={() => {}}
          onInsertSnippet={insertSnippetSpy}
          onManualImageSrcChange={() => {}}
          onConfirmManualImage={() => {}}
          onCloseManualImage={() => {}}
        />
      </div>
    );

    assertNoLeakedInternalTerms(container);
    fireEvent.click(screen.getByTestId("studio-outline-skeleton-toggle"));
    expect(screen.getByTestId("studio-outline-validation-warning").textContent).toContain(
      "仅支持标题区块"
    );
    fireEvent.click(screen.getByTestId("studio-outline-add-h1"));
    expect(changeSkeletonSpy).toHaveBeenCalledTimes(1);

    // 1. InsertToolbar snippet popover
    fireEvent.click(screen.getByRole("button", { name: "插入常用内容" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /落款说明条款/ }));
    expect(insertSnippetSpy).toHaveBeenCalledTimes(1);

    // 2. FileTreeSidebar create-from-template selector
    fireEvent.click(screen.getByTitle("新建文档"));
    const tplSelect = screen.getByLabelText("选择新建模板") as HTMLSelectElement;
    fireEvent.change(tplSelect, { target: { value: entry.id } });
    fireEvent.change(screen.getByPlaceholderText("输入文档名称..."), {
      target: { value: "新建公文.od" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    expect(createSpy).toHaveBeenCalledWith("新建公文.od", "od", {
      templateId: entry.id,
    });

    // 3. CanvasBanners & FixedZonePreviewBand reload action
    const reloadButtons = screen.getAllByRole("button", { name: /重新读取/ });
    expect(reloadButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(reloadButtons[0]);
    expect(reloadSpy).toHaveBeenCalledTimes(1);
  });

  it("renders FixedZoneReloadDiffModal with 3 field categories, one-click locate, clean UI copy, and zero-side-effect cancel/confirm", async () => {
    const entryV1 = makeTemplateEntry();
    const entryV2 = makeTemplateEntry();
    entryV2.shellHash = "hash-ui-v2";

    const diff: TemplateReloadDiff = {
      sessionId: "sess-ui-3cat",
      candidateToken: "tok-ui-3cat",
      templateId: entryV1.id,
      baseShellHash: entryV1.shellHash,
      candidateShellHash: entryV2.shellHash,
      prefixChanged: true,
      suffixChanged: false,
      styleChanged: false,
      styleDiffSummary: [],
      fieldDiff: {
        added: [
          {
            key: "extra_note",
            label: "补充说明",
            sourceKind: "customToken",
            locations: ["prefixBody"],
            required: false,
          },
        ],
        removed: [],
        modified: [],
        affectedFilledKeys: ["signer"],
      },
      fixedZoneFieldDiff: {
        matched: [
          {
            key: "doc_no",
            label: "发文字号",
            status: "matched",
            part: "prefix",
            zone: "prefix",
            paraIndex: 0,
            beforeContext: "红头文件",
            afterContext: "",
            clueSummary: "位于前置固定区第 1 段，位置与上下文一致",
            affectedFilled: false,
          },
        ],
        needsRelocation: [
          {
            key: "org",
            label: "主办单位",
            status: "needsRelocation",
            part: "prefix",
            zone: "prefix",
            paraIndex: 2,
            beforeContext: "承办单位：",
            afterContext: "专班",
            clueSummary: "位于前置固定区第 3 段，周边文本上下文发生变化",
            hint: "点击定位核对",
            affectedFilled: false,
          },
        ],
        invalidated: [
          {
            key: "signer",
            label: "签发人",
            status: "invalidated",
            part: "suffix",
            zone: "suffix",
            paraIndex: 0,
            beforeContext: "签发：",
            afterContext: "",
            clueSummary: "原位于后置固定区第 1 段的 {{signer}} 占位符已被移除",
            hint: "请在固定区补标或确认移除",
            affectedFilled: true,
          },
        ],
        addedKeys: ["extra_note"],
        summary: "共检测 3 个原有固定区字段：1 个仍匹配，1 个需重定位，1 个已失效",
      },
      skeletonChanged: false,
      snippetsChanged: false,
      warnings: [],
      candidateEntry: entryV2,
    };

    const locateSpy = vi.fn();
    const confirmSpy = vi.fn(async () => {});
    const cancelSpy = vi.fn(async () => {});

    const { rerender } = render(
      <FixedZoneReloadDiffModal
        open={true}
        diff={diff}
        locatedKey={null}
        onLocateItem={locateSpy}
        onConfirmReload={confirmSpy}
        onCancelReload={cancelSpy}
      />
    );

    const modal = screen.getByTestId("fixed-zone-reload-diff-modal");
    assertNoLeakedInternalTerms(modal);
    expect(modal.textContent).not.toContain("·");
    expect(screen.getByTestId("fixed-zone-group-matched").textContent).toContain("{{doc_no}}");
    expect(screen.getByTestId("fixed-zone-group-relocated").textContent).toContain("{{org}}");
    expect(screen.getByTestId("fixed-zone-group-invalidated").textContent).toContain("{{signer}}");
    expect(screen.getByTestId("fixed-zone-added-keys").textContent).toContain("{{extra_note}}");

    fireEvent.click(screen.getByTestId("fixed-zone-locate-org"));
    expect(locateSpy).toHaveBeenCalledWith(expect.objectContaining({ key: "org", paraIndex: 2 }));

    rerender(
      <FixedZoneReloadDiffModal
        open={true}
        diff={diff}
        locatedKey="org"
        onLocateItem={locateSpy}
        onConfirmReload={confirmSpy}
        onCancelReload={cancelSpy}
      />
    );
    expect(screen.getByTestId("fixed-zone-located-badge-org")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByTestId("fixed-zone-reload-cancel-btn"));
    });
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByTestId("fixed-zone-reload-confirm-btn"));
    });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
  });

  it("gates TemplateUpgradeDiffModal when Studio is open, minimizes FixedZoneReloadDiffModal non-destructively on locate from global tab, scrolls post-render, reopens via banner, and supports confirm/cancel", async () => {
    const entry = makeTemplateEntry();
    const reloadSpy = vi.fn(async () => null);
    const confirmSpy = vi.fn(async () => entry);
    const cancelSpy = vi.fn(async () => {});
    const initStylesSpy = vi.fn(async () => {});

    entry.templateRevision = "rev-1";
    studioMocks.inspectFixedZoneTextView.mockResolvedValue({
      targetKind: "studio_session", sessionId: "library", fieldRevision: 0,
      templateId: entry.id,
      templateName: entry.name,
      templateRevision: "rev-1",
      shellHash: entry.shellHash,
      canEdit: true,
      paragraphs: [
        {
          part: "prefix",
          zone: "prefix",
          paraIndex: 0,
          text: "新文号位置：{{doc_no}} 专办",
          inTableCell: false,
          lockedSpans: [],
          existingTokens: [
            {
              charStart: 6,
              charEnd: 16,
              rawToken: "{{doc_no}}",
              fieldKey: "doc_no",
            },
          ],
        },
      ],
      fields: entry.fields ?? [],
      diagnostics: [],
    });

    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const layout = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.id === "studio-inspector-content") return new DOMRect(0, 100, 300, 500);
        if (this.dataset.locatedPara === "true") {
          const offset = this.closest<HTMLElement>('[role="tabpanel"]')!.scrollTop;
          return new DOMRect(0, 820 - offset, 280, 64);
        }
        return originalRect.call(this);
      },
    );

    const diff: TemplateReloadDiff = {
      sessionId: "sess-studio-1",
      candidateToken: "tok-studio-1",
      templateId: entry.id,
      baseShellHash: entry.shellHash,
      candidateShellHash: "hash-ui-v2",
      prefixChanged: true,
      suffixChanged: false,
      styleChanged: false,
      styleDiffSummary: [],
      fieldDiff: { added: [], removed: [], modified: [], affectedFilledKeys: [] },
      fixedZoneFieldDiff: {
        matched: [],
        needsRelocation: [
          {
            key: "doc_no",
            label: "发文字号",
            status: "needsRelocation",
            part: "prefix",
            zone: "prefix",
            paraIndex: 0,
            beforeContext: "新文号位置：",
            afterContext: "专办",
            clueSummary: "位置偏移至前置固定区第 1 段",
            affectedFilled: false,
          },
        ],
        invalidated: [],
        addedKeys: [],
        summary: "1 个字段需重定位",
      },
      skeletonChanged: false,
      snippetsChanged: false,
      warnings: [],
      candidateEntry: entry,
    };

    try {
      act(() => {
        useAppStore.setState({
          dotxTemplates: [entry],
          activeEditCopySession: {
            sessionId: "sess-studio-1",
            templateId: entry.id,
            templateName: entry.name,
            baseShellHash: entry.shellHash,
            editCopyPath: "C:\\AppData\\template-edits\\sess-studio-1.docx",
            initialFileSha256: "abc123",
            initialMtimeMs: 1700000000000,
          },
          pendingTemplateReloadDiff: diff,
          reloadDotxEditCopySession: reloadSpy,
          confirmDotxUpgradeDiff: confirmSpy,
          cancelPendingTemplateReload: cancelSpy,
          initInstalledStyles: initStylesSpy,
        });
        useAppStore.getState().openTemplateStudio({
          mode: "edit_library",
          intent: "edit_saved_template",
          templateId: entry.id,
        });
      });

      render(
        <>
          <TemplateStudioOverlay />
          <TemplateUpgradeDiffModal />
        </>
      );

      // Start on global tab so locate must switch inspector to segment & scroll post-render
      fireEvent.click(screen.getByTestId("studio-tab-global"));
      expect(screen.queryByTestId("template-upgrade-diff-modal")).toBeNull();
      const reloadModal = screen.getByTestId("fixed-zone-reload-diff-modal");
      assertNoLeakedInternalTerms(reloadModal);
      expect(screen.getByTestId("studio-edit-copy-bar")).toBeTruthy();

      // 1. Click 定位核对 -> modal minimizes non-destructively, inspector switches to segment, pill highlighted & scrolled
      await act(async () => {
        fireEvent.click(screen.getByTestId("fixed-zone-locate-doc_no"));
      });
      expect(cancelSpy).not.toHaveBeenCalled();
      expect(screen.queryByTestId("fixed-zone-reload-diff-modal")).toBeNull();
      expect(screen.getByTestId("studio-locate-banner").textContent).toContain("{{doc_no}}");
      await waitFor(() => {
        expect(screen.getByTestId("fz-located-pill-doc_no")).toBeTruthy();
        // The selector scrolls only the inspector, leaving the PDF and window in place.
        expect(screen.getByRole("tabpanel").scrollTop).toBe(712);
        expect(window.scrollY).toBe(0);
      });

      // 2. Banner offers 打开重载校验弹窗 -> reopens modal cleanly with located badge preserved
      const reopenBtn = screen.getByTestId("studio-reopen-reload-diff-btn");
      expect(reopenBtn.textContent).toContain("打开重载校验弹窗");
      fireEvent.click(reopenBtn);
      expect(screen.getByTestId("fixed-zone-reload-diff-modal")).toBeTruthy();
      expect(screen.getByTestId("fixed-zone-located-badge-doc_no")).toBeTruthy();

      // 3. Confirm reload invokes confirmSpy cleanly
      await act(async () => {
        fireEvent.click(screen.getByTestId("fixed-zone-reload-confirm-btn"));
      });
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // 4. Cancel keeps zero-side-effect rollback
      await act(async () => {
        fireEvent.click(screen.getByTestId("fixed-zone-reload-cancel-btn"));
      });
      expect(cancelSpy).toHaveBeenCalledTimes(1);
    } finally {
      layout.mockRestore();
    }
  });
});
