// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";

vi.mock("../../../lib/tauri/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/tauri/runtime")>();
  return {
    ...actual,
    isTauriRuntime: () => true,
  };
});

import { BUILTIN_STYLE_PRESETS, cloneStyleProfile } from "../../../presets/stylePresets";
import { useAppStore } from "../../../store/useAppStore";
import type { DotxTemplateEntry, TemplateReloadDiff } from "../../../types/style";
import { CanvasBanners } from "../../canvas/CanvasBanners";
import { FixedZonePreviewBand } from "../../canvas/FixedZonePreviewBand";
import { InsertToolbar } from "../../preview/SectionChrome";
import { FileTreeSidebar } from "../../sidebar/FileTreeSidebar";
import { resetModalStackForTests } from "../../common/ModalDialog";
import { SaveAsTemplateModal } from "../SaveAsTemplateModal";
import { PageAndHeaderTab } from "../PageAndHeaderTab";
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
});
